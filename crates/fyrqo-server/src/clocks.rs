//! The processor time of the threads that compute for long (`lookout::compute`), while they do: the reserve must not take it
//! for that of the short requests beside them (RFC 0026).

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

/// The time on one thread's own clock, and which clock that is.
#[cfg(all(target_os = "linux", target_pointer_width = "64"))]
mod thread {
    use crate::capacity::clock_seconds;
    use std::ffi::{c_int, c_ulong};
    use std::time::Duration;

    unsafe extern "C" {
        fn pthread_self() -> c_ulong;
        fn pthread_getcpuclockid(thread: c_ulong, clock: *mut c_int) -> c_int;
    }

    pub fn this() -> Option<c_int> {
        let mut clock = 0;
        // SAFETY: this thread lives, and the call fills in the number it is given room for.
        let read = unsafe { pthread_getcpuclockid(pthread_self(), &raw mut clock) } == 0;
        read.then_some(clock)
    }

    /// How long this thread has waited for a processor. `None` where the system does not count that.
    pub fn waited() -> Option<Duration> {
        let line = std::fs::read_to_string("/proc/thread-self/schedstat").ok()?;
        Some(Duration::from_nanos(line.split_whitespace().nth(1)?.parse().ok()?))
    }

    /// `None` when the thread has ended.
    pub fn seconds(clock: c_int) -> Option<f64> {
        clock_seconds(clock)
    }
}

#[cfg(not(all(target_os = "linux", target_pointer_width = "64")))]
mod thread {
    pub fn this() -> Option<i32> {
        None
    }
    pub fn seconds(_: i32) -> Option<f64> {
        None
    }
    pub fn waited() -> Option<std::time::Duration> {
        None
    }
}

#[derive(Default)]
struct Times {
    /// The threads at work, and what each had used when it began.
    at_work: Vec<(i32, f64)>,
    /// Seconds of those that are done.
    done: f64,
}

/// What this thread has computed since it began. `None` where the system does not say it.
#[cfg(test)]
pub(crate) fn used() -> Option<Duration> {
    thread::seconds(thread::this()?).map(Duration::from_secs_f64)
}

/// The threads that compute for long.
#[derive(Default)]
pub(crate) struct Clocks(Mutex<Times>);

impl Clocks {
    fn times(&self) -> MutexGuard<'_, Times> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Runs `call` on this thread, and counts what it uses. Gives that, and the time it waited for a processor: the rest
    /// it slept. `None` where the system does not say it.
    pub fn count(&self, call: impl FnOnce()) -> Option<(Duration, Duration)> {
        // Its own time is read last before the call and first after it: the rest here is no work of the caller.
        let waited = thread::waited();
        let Some((clock, begun)) = thread::this().and_then(|clock| Some((clock, thread::seconds(clock)?))) else {
            call();
            return None;
        };
        self.times().at_work.push((clock, begun));
        let ends = Ends(self, clock);
        call();
        let ended = thread::seconds(clock);
        drop(ends);
        let used = Duration::from_secs_f64((ended? - begun).max(0.0));
        let waited = thread::waited().zip(waited).map_or(Duration::ZERO, |(now, before)| now.saturating_sub(before));
        Some((used, waited))
    }

    /// The seconds that all of them have used until now.
    pub fn seconds(&self) -> f64 {
        let times = self.times();
        let now = |(clock, begun): &(i32, f64)| thread::seconds(*clock).map_or(0.0, |now| now - begun);
        times.done + times.at_work.iter().map(now).sum::<f64>()
    }
}

/// Also when `call` panics.
struct Ends<'a>(&'a Clocks, i32);

impl Drop for Ends<'_> {
    fn drop(&mut self) {
        let mut times = self.0.times();
        if let Some(at) = times.at_work.iter().position(|(clock, _)| *clock == self.1) {
            let (clock, begun) = times.at_work.swap_remove(at);
            times.done += thread::seconds(clock).map_or(0.0, |now| now - begun);
        }
    }
}

#[cfg(all(test, target_os = "linux", target_pointer_width = "64"))]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn a_thread_that_computes_counts_while_it_does_and_one_that_waits_does_not() {
        let clocks = Clocks::default();
        let spin = || {
            let start = Instant::now();
            while start.elapsed() < Duration::from_millis(60) {
                std::hint::spin_loop();
            }
        };
        std::thread::scope(|s| {
            s.spawn(|| clocks.count(spin));
            s.spawn(|| clocks.count(|| std::thread::sleep(Duration::from_millis(60))));
            std::thread::sleep(Duration::from_millis(40));
            assert!(clocks.seconds() > 0.0);
        });
        let all = clocks.seconds();
        assert!(all > 0.005 && all < 0.09, "{all}");
        assert!(clocks.times().at_work.is_empty());
        let failed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| clocks.count(|| panic!("no"))));
        assert!(failed.is_err() && clocks.times().at_work.is_empty());
    }
}
