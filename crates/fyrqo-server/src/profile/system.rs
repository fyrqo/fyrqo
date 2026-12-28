//! The samples that stop a thread inside the system's libraries: `malloc`, `memcpy`, a call of the kernel. pprof drops
//! them, as it can't walk the stack from there safely, and every other share of the profile looks larger for it. Here
//! only the address is kept, which is safe at any point of the program, and the profile shows the function without its
//! callers.

use findshlibs::{Segment, SharedLibrary, TargetSharedLibrary};
use pprof::{Frames, Symbol};
use std::collections::BTreeMap;
use std::ffi::{c_int, c_void};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicIsize, AtomicUsize, Ordering};
use std::time::SystemTime;

/// Parts of the names of the libraries in which no stack is walked.
pub const LIBRARIES: [&str; 4] = ["libc", "libgcc", "pthread", "vdso"];

/// Where one of these is in memory.
struct Place {
    from: usize,
    to: usize,
    library: String,
}

/// Found before the first signal: the handler may not ask for it.
static PLACES: OnceLock<Vec<Place>> = OnceLock::new();

/// pprof's handler, which takes all other samples.
static PPROF: AtomicUsize = AtomicUsize::new(0);

/// An address and how many samples stopped there.
struct Seen {
    at: AtomicUsize,
    times: AtomicIsize,
}

/// A handler can't ask for memory, so there is a place for each address it may come by. A profile of a busy server has
/// some hundred. The memory is not touched before a profile is asked for.
static SEEN: [Seen; 1 << 14] = [const { Seen { at: AtomicUsize::new(0), times: AtomicIsize::new(0) } }; 1 << 14];

/// Samples for which there was no place.
static OTHERS: AtomicIsize = AtomicIsize::new(0);

type Handler = extern "C" fn(c_int, *mut libc::siginfo_t, *mut c_void);

/// Counts from here on, in front of pprof's handler, which the profiler has just set and takes away itself. Without a
/// handler of pprof's nothing changes.
pub fn count() {
    PLACES.get_or_init(places);
    for seen in &SEEN {
        seen.at.store(0, Ordering::Relaxed);
        seen.times.store(0, Ordering::Relaxed);
    }
    OTHERS.store(0, Ordering::Relaxed);
    // SAFETY: `sigaction` reads and writes the structs it is given, for which all zeros is a value. The handler it
    // sets has the signature that `SA_SIGINFO` asks for, and only does what is allowed in one.
    unsafe {
        let mut action: libc::sigaction = std::mem::zeroed();
        let known = libc::sigaction(libc::SIGPROF, std::ptr::null(), &raw mut action) == 0;
        if !known || matches!(action.sa_sigaction, libc::SIG_DFL | libc::SIG_IGN) {
            return;
        }
        // Before the handler is set, which reads it.
        PPROF.store(action.sa_sigaction, Ordering::Release);
        action.sa_sigaction = on_sample as Handler as usize;
        libc::sigaction(libc::SIGPROF, &raw const action, std::ptr::null_mut());
    }
}

/// It reads and writes atomics alone: any other thing could wait for the thread that it stopped.
extern "C" fn on_sample(signal: c_int, info: *mut libc::siginfo_t, context: *mut c_void) {
    let at = stopped_at(context);
    if at != 0 && place(at).is_some() {
        return add(at);
    }
    let pprof = PPROF.load(Ordering::Acquire);
    if pprof != 0 {
        // SAFETY: `count` stored the address of a handler that was set with `SA_SIGINFO`.
        let pprof = unsafe { std::mem::transmute::<usize, Handler>(pprof) };
        pprof(signal, info, context);
    }
}

fn place(at: usize) -> Option<&'static Place> {
    PLACES.get()?.iter().find(|place| (place.from..place.to).contains(&at))
}

fn add(at: usize) {
    // The addresses of a library lie close together: a factor spreads them.
    let first = at.wrapping_mul(0x9E37_79B9_7F4A_7C15_u64 as usize) >> (usize::BITS - 14);
    for next in 0..64 {
        let Some(seen) = SEEN.get((first + next) % SEEN.len()) else { break };
        let there = seen.at.compare_exchange(0, at, Ordering::Relaxed, Ordering::Relaxed).unwrap_or_else(|there| there);
        if there == 0 || there == at {
            seen.times.fetch_add(1, Ordering::Relaxed);
            return;
        }
    }
    OTHERS.fetch_add(1, Ordering::Relaxed);
}

/// The address of the instruction that the signal came at, or 0 where this isn't known: pprof decides alone there.
fn stopped_at(context: *mut c_void) -> usize {
    let context = context.cast::<libc::ucontext_t>();
    if context.is_null() {
        return 0;
    }
    // SAFETY: the system gives a handler with `SA_SIGINFO` a context of this type, which lives as long as it runs.
    #[cfg(target_os = "linux")]
    unsafe {
        #[cfg(target_arch = "x86_64")]
        return (*context).uc_mcontext.gregs[libc::REG_RIP as usize] as usize;
        #[cfg(target_arch = "aarch64")]
        return (*context).uc_mcontext.pc as usize;
        #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
        return 0;
    }
    // SAFETY: as above; the registers are behind a pointer there.
    #[cfg(target_os = "macos")]
    unsafe {
        let registers = (*context).uc_mcontext;
        if registers.is_null() {
            return 0;
        }
        #[cfg(target_arch = "x86_64")]
        return (*registers).__ss.__rip as usize;
        #[cfg(target_arch = "aarch64")]
        return (*registers).__ss.__pc as usize;
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    0
}

/// The parts of the memory in which pprof takes no sample, by the same rule.
fn places() -> Vec<Place> {
    let mut places = Vec::new();
    TargetSharedLibrary::each(|library| {
        let name = library.name().to_string_lossy();
        if LIBRARIES.iter().any(|part| name.contains(part)) {
            for segment in library.segments() {
                let from = segment.actual_virtual_memory_address(library).0;
                places.push(Place { from, to: from + segment.len(), library: name.to_string() });
            }
        }
    });
    places
}

/// What was counted since `count`, by function, as pprof keeps its own samples.
pub fn counted() -> Vec<(Frames, isize)> {
    let mut functions = BTreeMap::new();
    for seen in &SEEN {
        let times = seen.times.load(Ordering::Relaxed);
        if times > 0 {
            *functions.entry(function(seen.at.load(Ordering::Relaxed))).or_insert(0) += times;
        }
    }
    let others = OTHERS.load(Ordering::Relaxed);
    if others > 0 {
        functions.insert(("[system libraries]".to_string(), String::new()), others);
    }
    let frames = |(name, library): (String, String)| Frames {
        frames: vec![vec![Symbol {
            name: Some(name.into_bytes()),
            addr: None,
            lineno: None,
            filename: Some(library.into()),
        }]],
        thread_name: "all threads".to_string(),
        thread_id: 0,
        sample_timestamp: SystemTime::UNIX_EPOCH,
    };
    functions.into_iter().map(|(function, times)| (frames(function), times)).collect()
}

/// The function at an address and its library. A library without a name for it stands for itself: `[libc.so.6]`.
fn function(at: usize) -> (String, String) {
    let library = place(at).map_or("", |place| &place.library);
    let mut name = None;
    // One further: it is taken for the address a call returns to, and the instruction before it is looked for.
    backtrace::resolve((at + 1) as *mut c_void, |symbol| {
        name = name.take().or_else(|| symbol.name().map(|name| name.to_string()));
    });
    let short = || format!("[{}]", library.rsplit('/').next().unwrap_or_default());
    (name.unwrap_or_else(short), library.to_string())
}

/// Takes the way into the handler off a stack of pprof's. It does so itself for the one frame it knows of.
pub fn without_signal(stack: &mut Frames) {
    const RETURNS: [&[u8]; 4] = [b"__restore_rt", b"__kernel_rt_sigreturn", b"_sigtramp", b"__sigtramp"];
    let returns = |frame: &Vec<Symbol>| frame.iter().any(|s| RETURNS.contains(&s.raw_name()));
    if let Some(last) = stack.frames.iter().rposition(returns) {
        stack.frames.drain(..=last);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stack(names: &[&str]) -> Frames {
        let symbol =
            |name: &&str| Symbol { name: Some(name.as_bytes().to_vec()), addr: None, lineno: None, filename: None };
        Frames {
            frames: names.iter().map(|name| vec![symbol(name)]).collect(),
            thread_name: String::new(),
            thread_id: 1,
            sample_timestamp: SystemTime::UNIX_EPOCH,
        }
    }

    #[test]
    fn a_stack_starts_where_the_signal_came() {
        for (of, rest) in [
            (vec!["trace", "__restore_rt", "app", "main"], vec!["app", "main"]),
            (vec!["app", "main"], vec!["app", "main"]),
        ] {
            let mut frames = stack(&of);
            without_signal(&mut frames);
            assert!(frames == stack(&rest));
        }
    }

    #[test]
    fn every_sample_is_counted_by_its_function() {
        PLACES.get_or_init(places);
        // No address of a library, more of them than there are places, and one twice.
        for at in (1..=SEEN.len() + 9).chain([1]) {
            add(at);
        }
        let all: Vec<_> = counted();
        assert_eq!(all.iter().map(|(_, times)| usize::try_from(*times).unwrap()).sum::<usize>(), SEEN.len() + 10);
        assert!(all.iter().any(|(frames, _)| frames.frames[0][0].name() == "[system libraries]"));
        #[cfg(all(target_os = "linux", target_env = "gnu"))]
        {
            let (name, library) = function(libc::getpid as *const () as usize);
            assert!(name.contains("getpid") && library.contains("libc.so"), "{name} {library}");
        }
    }
}
