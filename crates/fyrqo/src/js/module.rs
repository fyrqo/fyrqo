//! The top level of a JavaScript module in compiled code. JavaScript runs it once, when the module is loaded, so a
//! constant is one value for as long as the process lives: `Date.now()` in it is the time of the start, and an object
//! in it is the same object wherever it is read.

use super::{Value, thrown};
use crate::answers;
use std::cell::Cell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock, PoisonError, RwLock};

/// A constant of a module: a value, or a `Map` or a `Set` that nothing changes.
#[derive(Default)]
pub struct Constant<T = Value>(OnceLock<T>);

// Wasm is single-threaded.
#[cfg(target_arch = "wasm32")]
unsafe impl<T> Sync for Constant<T> {}

impl<T> Constant<T> {
    pub const fn new() -> Constant<T> {
        Constant(OnceLock::new())
    }

    /// A constant that is written out (`['a', 'b']`): made when it is first read, which no code can tell from a start.
    #[inline]
    pub fn data(&self, make: fn() -> T) -> &T {
        self.0.get_or_init(make)
    }

    /// The value the module's top level gave it.
    ///
    /// # Errors
    /// A `ReferenceError` before that, which a circle of imports can ask for.
    #[inline]
    pub fn read(&self, name: &str) -> crate::Result<&T> {
        match self.0.get() {
            Some(value) => Ok(value),
            None => Err(thrown("ReferenceError", format!("Cannot access '{name}' before initialization"))),
        }
    }

    /// `const name = value`.
    pub fn set(&self, value: T) {
        // The top level runs again after a panic: the first value stays, as it may be in use.
        let _ = self.0.set(value);
    }
}

/// A constant with text in the page's language (`fyrqo/i18n`): one value for each language.
#[derive(Default)]
pub struct Localized(RwLock<Vec<(String, Value)>>);

// Wasm is single-threaded.
#[cfg(target_arch = "wasm32")]
unsafe impl Sync for Localized {}

impl Localized {
    pub const fn new() -> Localized {
        Localized(RwLock::new(Vec::new()))
    }

    /// The value for `locale`, made when it is first read in it.
    ///
    /// # Errors
    /// What `make` throws.
    pub fn get(&self, locale: Option<&str>, make: impl FnOnce() -> crate::Result<Value>) -> crate::Result<Value> {
        let locale = locale.unwrap_or_default();
        let made = |all: &[(String, Value)]| all.iter().find(|(l, _)| l == locale).map(|(_, v)| v.clone());
        if let Some(value) = made(&self.0.read().unwrap_or_else(PoisonError::into_inner)) {
            return Ok(value);
        }
        // Outside the lock: it may read other constants. Of two requests at once, the first one's value stays.
        let value = make()?;
        let mut all = self.0.write().unwrap_or_else(PoisonError::into_inner);
        if let Some(first) = made(&all) {
            return Ok(first);
        }
        all.push((locale.to_string(), value.clone()));
        Ok(value)
    }
}

/// Whether the top level of a module has run.
#[derive(Default)]
pub struct Module {
    ran: AtomicBool,
    runs: AtomicBool,
    /// What it threw. Every later use of the module throws the same.
    failed: OnceLock<Value>,
}

// Wasm is single-threaded.
#[cfg(target_arch = "wasm32")]
unsafe impl Sync for Module {}

/// One thread at a time runs top levels: a module runs those it imports, also in a circle.
static TURN: Mutex<()> = Mutex::new(());

thread_local! {
    /// This thread has the turn.
    static LOADING: Cell<bool> = const { Cell::new(false) };
}

/// Runs its function when it goes, also when a panic takes it.
struct Finally<F: Fn()>(F);

impl<F: Fn()> Drop for Finally<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}

impl Module {
    pub const fn new() -> Module {
        Module { ran: AtomicBool::new(false), runs: AtomicBool::new(false), failed: OnceLock::new() }
    }

    /// Runs the top level, unless it has run. `run`: that of each module it imports, then its own constants in order.
    ///
    /// # Errors
    /// What it throws, now or when it ran.
    #[inline]
    pub fn load(&self, run: fn() -> crate::Result<()>) -> crate::Result<()> {
        if self.ran.load(Ordering::Acquire) { Ok(()) } else { self.first(run) }
    }

    #[cold]
    fn first(&self, run: fn() -> crate::Result<()>) -> crate::Result<()> {
        if LOADING.get() {
            return self.run(run);
        }
        let _turn = TURN.lock().unwrap_or_else(PoisonError::into_inner);
        LOADING.set(true);
        let _over = Finally(|| LOADING.set(false));
        self.run(run)
    }

    fn run(&self, run: fn() -> crate::Result<()>) -> crate::Result<()> {
        if self.ran.load(Ordering::Acquire) {
            return Ok(());
        }
        if let Some(error) = self.failed.get() {
            return Err(answers::thrown(error));
        }
        // A circle of imports: it is on its way, further up on this thread.
        if self.runs.swap(true, Ordering::Relaxed) {
            return Ok(());
        }
        let _over = Finally(|| self.runs.store(false, Ordering::Relaxed));
        if let Err(error) = run() {
            let error = self.failed.get_or_init(|| answers::caught(error));
            return Err(answers::thrown(error));
        }
        self.ran.store(true, Ordering::Release);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn a_constant_is_one_value() {
        static PLANS: Constant = Constant::new();
        let make = || Value::array(vec![Value::object([("name", Value::str("free"))])]);
        let find = || PLANS.data(make).items()[0].clone();
        assert_eq!(PLANS.data(make).index_of(&find()).to_number(), 0.0);
    }

    #[test]
    fn a_top_level_runs_once_whoever_asks() {
        static RUNS: AtomicUsize = AtomicUsize::new(0);
        static MODULE: Module = Module::new();
        static STARTED: Constant = Constant::new();
        fn load() -> crate::Result<()> {
            MODULE.load(|| {
                std::thread::sleep(std::time::Duration::from_millis(20));
                STARTED.set(Value::from(RUNS.fetch_add(1, Ordering::Relaxed) as f64));
                Ok(())
            })
        }
        let start = Barrier::new(4);
        std::thread::scope(|s| {
            for _ in 0..4 {
                s.spawn(|| {
                    start.wait();
                    load().unwrap();
                    assert_eq!(STARTED.read("STARTED").unwrap().to_number(), 0.0);
                });
            }
        });
        assert_eq!(RUNS.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn modules_that_import_each_other_load_as_in_javascript() {
        static A: Module = Module::new();
        static B: Module = Module::new();
        static ONE: Constant = Constant::new();
        static SEEN: Constant = Constant::new();
        fn load_a() -> crate::Result<()> {
            A.load(|| {
                load_b()?;
                ONE.set(Value::from(1));
                Ok(())
            })
        }
        fn load_b() -> crate::Result<()> {
            B.load(|| {
                load_a()?;
                // `b` runs first, while `a` waits for it: what `a` declares is not there yet.
                SEEN.set(Value::str(ONE.read("ONE").unwrap_err().to_string()));
                Ok(())
            })
        }
        load_a().unwrap();
        assert_eq!(ONE.read("ONE").unwrap().to_number(), 1.0);
        let seen = SEEN.read("SEEN").unwrap().to_js_string();
        assert_eq!(seen, "ReferenceError: Cannot access 'ONE' before initialization");
    }

    #[test]
    fn a_top_level_that_throws_throws_each_time() {
        static RUNS: AtomicUsize = AtomicUsize::new(0);
        static MODULE: Module = Module::new();
        for _ in 0..2 {
            let error = MODULE.load(|| {
                RUNS.fetch_add(1, Ordering::Relaxed);
                Err(thrown("TypeError", "no plans"))
            });
            assert_eq!(error.unwrap_err().to_string(), "TypeError: no plans");
        }
        assert_eq!(RUNS.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn a_panic_leaves_the_module_to_the_next_request() {
        static PANICS: AtomicBool = AtomicBool::new(true);
        static MODULE: Module = Module::new();
        fn load() -> crate::Result<()> {
            MODULE.load(|| {
                assert!(!PANICS.swap(false, Ordering::Relaxed), "the first run");
                Ok(())
            })
        }
        assert!(std::panic::catch_unwind(load).is_err());
        assert!(!LOADING.get());
        load().unwrap();
        assert!(MODULE.ran.load(Ordering::Relaxed));
    }

    #[test]
    fn a_translated_constant_is_one_value_in_each_language() {
        static LINKS: Localized = Localized::new();
        let read = |locale: &str| {
            let make = || Ok(Value::array(vec![Value::object([("label", Value::str(format!("About ({locale})")))])]));
            LINKS.get(Some(locale), make).unwrap()
        };
        let (en, de) = (read("en"), read("de"));
        assert!(super::super::strict_eq(&en, &read("en")));
        assert!(!super::super::strict_eq(&en, &de));
        assert_eq!(de.items()[0].get("label").to_js_string(), "About (de)");
        assert!(LINKS.get(None, || Err(crate::other("no"))).is_err());
        assert!(LINKS.get(None, || Ok(Value::Null)).is_ok());
    }
}
