//! How deep the code of an app may go. A function that calls itself without an end fails in JavaScript with a
//! `RangeError`, for the request that ran it. A Rust thread that runs out of stack ends the whole process, so compiled
//! functions that call others ask here first.

use crate::js::Fault;
use std::cell::Cell;

/// What stays free below the deepest function of the app, for code that does not ask: the runtime, a database driver,
/// a crate of the app. A small stack keeps a quarter.
const RESERVE: usize = 256 * 1024;

/// How far code goes on a thread whose stack is not known, from where it first asked.
const UNKNOWN: usize = 512 * 1024;

thread_local! {
    /// The address the stack of this thread may not grow down to; before the first question, the highest there is.
    static LIMIT: Cell<usize> = const { Cell::new(usize::MAX) };
}

/// About where the stack pointer is.
#[inline(always)]
pub(crate) fn here() -> usize {
    let mark = std::mem::MaybeUninit::<u8>::uninit();
    mark.as_ptr().addr()
}

/// The first line of a compiled function that calls others.
///
/// # Errors
/// A `RangeError` when this thread has little stack left.
#[inline]
pub fn check() -> Result<(), Fault> {
    if room() { Ok(()) } else { Err(exceeded()) }
}

/// Whether this thread has stack left for a function that may call itself.
#[inline]
pub(crate) fn room() -> bool {
    here() > LIMIT.get() || room_at_first()
}

/// The address that the stack of this thread may not grow down to, for code that asks itself.
pub(crate) fn lowest() -> usize {
    room();
    LIMIT.get()
}

/// Asks the system for the limit, once for each thread.
#[cold]
#[inline(never)]
fn room_at_first() -> bool {
    let here = here();
    if LIMIT.get() != usize::MAX {
        return false;
    }
    LIMIT.set(limit(os::stack(), here));
    here > LIMIT.get()
}

/// The error of code that went too deep.
#[cold]
pub(crate) fn exceeded() -> Fault {
    Fault::new("RangeError", "Maximum call stack size exceeded")
}

/// The limit of a thread, asked at the address `here`. `stack`: its lowest address and its size. A host may run code
/// on a stack it made itself (a fiber), which the system does not tell of: `here` is outside the thread's then.
fn limit(stack: Option<(usize, usize)>, here: usize) -> usize {
    match stack {
        Some((lowest, size)) if here.checked_sub(lowest).is_some_and(|free| free < size) => {
            lowest + RESERVE.min(size / 4)
        }
        _ => here.saturating_sub(UNKNOWN),
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
mod os {
    use std::ffi::{c_int, c_ulong, c_void};
    use std::mem::MaybeUninit;

    /// `pthread_attr_t`, of 56 or 64 bytes on the platforms there are.
    #[repr(C, align(16))]
    struct Attributes([u8; 256]);

    unsafe extern "C" {
        fn pthread_self() -> c_ulong;
        fn pthread_getattr_np(thread: c_ulong, attributes: *mut Attributes) -> c_int;
        fn pthread_attr_getstack(attributes: *const Attributes, lowest: *mut *mut c_void, size: *mut usize) -> c_int;
        fn pthread_attr_destroy(attributes: *mut Attributes) -> c_int;
    }

    pub fn stack() -> Option<(usize, usize)> {
        // musl tells how much of the main thread's stack is in use, not how far it may grow.
        if cfg!(target_env = "musl") && std::thread::current().name() == Some("main") {
            return None;
        }
        let mut attributes = MaybeUninit::<Attributes>::uninit();
        let (mut lowest, mut size) = (std::ptr::null_mut(), 0);
        // SAFETY: the calls fill in attributes they are given room for, which are read and freed only when they did.
        let known = unsafe {
            pthread_getattr_np(pthread_self(), attributes.as_mut_ptr()) == 0 && {
                let known = pthread_attr_getstack(attributes.as_ptr(), &raw mut lowest, &raw mut size) == 0;
                pthread_attr_destroy(attributes.as_mut_ptr());
                known
            }
        };
        known.then(|| (lowest.addr(), size))
    }
}

#[cfg(target_vendor = "apple")]
mod os {
    use std::ffi::c_void;

    unsafe extern "C" {
        fn pthread_self() -> *mut c_void;
        fn pthread_get_stackaddr_np(thread: *mut c_void) -> *mut c_void;
        fn pthread_get_stacksize_np(thread: *mut c_void) -> usize;
    }

    pub fn stack() -> Option<(usize, usize)> {
        // SAFETY: they read what the system keeps of the running thread. The address is the high end.
        let (highest, size) =
            unsafe { (pthread_get_stackaddr_np(pthread_self()).addr(), pthread_get_stacksize_np(pthread_self())) };
        Some((highest.checked_sub(size)?, size))
    }
}

#[cfg(windows)]
mod os {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentThreadStackLimits(lowest: *mut usize, highest: *mut usize);
    }

    pub fn stack() -> Option<(usize, usize)> {
        let (mut lowest, mut highest) = (0, 0);
        // SAFETY: it writes the two numbers.
        unsafe { GetCurrentThreadStackLimits(&raw mut lowest, &raw mut highest) };
        Some((lowest, highest.checked_sub(lowest)?))
    }
}

#[cfg(target_arch = "wasm32")]
mod os {
    /// The linker puts this stack first in memory, 1 MiB of it. The engine keeps the calls themselves on a stack of its
    /// own, whose limit is not known here: V8 has just under 1 MiB, and needs one to three bytes there for each byte
    /// here. So code gets the upper part of this one only, 288 KiB.
    pub fn stack() -> Option<(usize, usize)> {
        let kib = 1024;
        Some((640 * kib, 384 * kib))
    }
}

#[cfg(not(any(target_os = "linux", target_os = "android", target_vendor = "apple", windows, target_arch = "wasm32")))]
mod os {
    pub fn stack() -> Option<(usize, usize)> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Value;

    /// A function as the compiler writes it.
    fn sum(n: &Value) -> crate::Result<Value> {
        check()?;
        if n.to_number() <= 0.0 {
            return Ok(Value::from(0));
        }
        Ok(crate::js::add(&Value::from(1), &sum(&crate::js::sub(n, &Value::from(1)))?))
    }

    fn on_a_thread<T: Send + 'static>(stack: usize, run: impl FnOnce() -> T + Send + 'static) -> T {
        std::thread::Builder::new().stack_size(stack).spawn(run).unwrap().join().unwrap()
    }

    #[test]
    fn a_function_that_never_ends_is_an_error_on_every_size_of_stack() {
        for stack in [128, 512, 2048, 8192] {
            on_a_thread(stack * 1024, move || {
                for _ in 0..3 {
                    let error = sum(&Value::from(f64::INFINITY)).unwrap_err();
                    assert_eq!(error.to_string(), "RangeError: Maximum call stack size exceeded");
                    // The thread goes on.
                    assert_eq!(sum(&Value::from(20)).unwrap().to_number(), 20.0);
                }
            });
        }
    }

    #[test]
    fn so_is_an_async_function_that_awaits_itself_and_the_thread_goes_on() {
        fn walk(n: u32) -> crate::BoxFuture<'static, crate::Result<Value>> {
            Box::pin(async move {
                check()?;
                if n == 0 { Ok(Value::from(0)) } else { Ok(crate::js::add(&walk(n - 1).await?, &Value::from(1))) }
            })
        }
        on_a_thread(1024 * 1024, || {
            use futures_util::FutureExt;
            let error = walk(u32::MAX).now_or_never().unwrap().unwrap_err();
            assert_eq!(error.to_string(), "RangeError: Maximum call stack size exceeded");
            assert_eq!(walk(50).now_or_never().unwrap().unwrap().to_number(), 50.0);
        });
    }

    #[test]
    fn the_stack_of_a_thread_is_known() {
        let size = 3 * 1024 * 1024;
        let (stack, here) = on_a_thread(size, || (os::stack(), here()));
        if let Some((lowest, known)) = stack {
            // Or more: the system hands on the stack of a thread that has ended.
            assert!(known >= size, "{known} of {size}");
            assert!((lowest..lowest + known).contains(&here));
        }
    }

    #[test]
    fn some_of_every_stack_stays_free() {
        let mib = 1024 * 1024;
        assert_eq!(limit(Some((mib, 8 * mib)), 5 * mib), mib + RESERVE);
        assert_eq!(limit(Some((mib, 128 * 1024)), mib + 9), mib + 32 * 1024);
        // Not known, or not this thread's: a guess.
        assert_eq!(limit(None, 5 * mib), 5 * mib - UNKNOWN);
        assert_eq!(limit(Some((6 * mib, mib)), 5 * mib), 5 * mib - UNKNOWN);
        assert_eq!(limit(Some((mib, 2 * mib)), 5 * mib), 5 * mib - UNKNOWN);
        assert_eq!(limit(None, 9), 0);
    }

    #[test]
    fn a_catch_gets_the_error_by_its_name() {
        let caught = on_a_thread(256 * 1024, || {
            let caught = crate::answers::caught(sum(&Value::from(f64::INFINITY)).unwrap_err());
            (caught.get("name").to_js_string(), caught.get("message").to_js_string())
        });
        assert_eq!(caught, ("RangeError".to_string(), "Maximum call stack size exceeded".to_string()));
    }
}
