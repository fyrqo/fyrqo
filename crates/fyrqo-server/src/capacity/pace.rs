//! Naps that keep the CPU reserve with quick requests. A limit on those that run can't: of requests that take some
//! microseconds, two at once are too few for the processors and three too many, and with a limit each one waits, for a
//! lock and for a worker that wakes up. So all of them run, and when the process uses more than its part of the time, a
//! worker that is about to start a request sleeps first: a fifth of a millisecond, now one worker and now another. The
//! others go on meanwhile, and nobody has to be woken.
//!
//! A nap is short, and requests that compute for long are not made up for by it. For them a limit is right:
//! [`Step::Long`].

use std::time::Duration;

/// Between two looks at the time that the process has used.
pub(super) const LOOK: Duration = Duration::from_millis(1);
/// How long the process may use more than its part, whoever naps, before its requests count as long.
pub(super) const PATIENCE: Duration = Duration::from_millis(50);
/// A nap costs its thread a wake-up, so a shorter one is not worth it.
const NAP: Duration = Duration::from_micros(200);
/// The longest one, before a request that computes for milliseconds itself.
const LONGEST: Duration = Duration::from_millis(1);

/// What the process has used beyond its part.
pub(super) struct Pace {
    /// Seconds of CPU time that it has in a second, and how many of them it may use.
    all: f64,
    rate: f64,
    /// Seconds of CPU time beyond that. Below 0: what it has left over, of the last moment only.
    debt: f64,
}

/// What comes next.
#[derive(Debug, PartialEq)]
pub(super) enum Step {
    /// The workers nap for so many seconds until the next look, all together.
    Naps(f64),
    /// Naps do not help: those that run are too long, or something else in the process computes.
    Long,
}

impl Pace {
    /// Of `all` processors the process may use this part.
    pub fn new(all: f64, target: f64) -> Pace {
        Pace { all, rate: all * target, debt: 0.0 }
    }

    /// `used` seconds of CPU time in the last `wall`.
    pub fn look(&mut self, used: f64, wall: Duration) -> Step {
        let (free, look) = (self.all - self.rate, LOOK.as_secs_f64());
        self.debt = (self.debt + used - self.rate * wall.as_secs_f64()).max(-self.rate * look);
        if self.debt > free * PATIENCE.as_secs_f64() {
            self.debt = 0.0;
            return Step::Long;
        }
        // With as much to do as before, the debt is gone at the next look.
        Step::Naps((self.debt + free * look).max(0.0))
    }
}

/// How long the next worker naps, of the nanoseconds that `workers` have to.
pub(super) fn nap(due: u64, workers: usize) -> u64 {
    let nanos = |time: Duration| u64::try_from(time.as_nanos()).unwrap_or(u64::MAX);
    // Few requests start where they are long: then each has to make up for more.
    let share = due / (2 * workers.max(1) as u64);
    share.clamp(nanos(NAP), nanos(LONGEST)).min(due)
}

/// The CPU time that all threads of this process have used, in seconds, to the microsecond: the numbers in `/proc` are
/// whole hundredths, far longer than a look.
#[cfg(all(target_os = "linux", target_pointer_width = "64"))]
pub(super) fn exact_cpu_seconds() -> Option<f64> {
    use std::ffi::c_int;

    /// `struct timespec`.
    #[repr(C)]
    struct Time {
        seconds: i64,
        nanoseconds: i64,
    }

    /// `CLOCK_PROCESS_CPUTIME_ID`.
    const PROCESS: c_int = 2;

    unsafe extern "C" {
        fn clock_gettime(clock: c_int, time: *mut Time) -> c_int;
    }

    let mut time = Time { seconds: 0, nanoseconds: 0 };
    // SAFETY: the call fills in the two numbers it is given room for.
    let read = unsafe { clock_gettime(PROCESS, &raw mut time) } == 0;
    read.then_some(time.seconds as f64 + time.nanoseconds as f64 / 1e9)
}

#[cfg(not(all(target_os = "linux", target_pointer_width = "64")))]
pub(super) fn exact_cpu_seconds() -> Option<f64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORKERS: usize = 4;

    /// Runs requests that compute for `each` seconds on 4 processors for a second, as many as get their turn: which part
    /// of the time they used, the longest nap, and whether they were too long.
    fn second(each: f64) -> (f64, u64, bool) {
        let mut pace = Pace::new(4.0, 0.9);
        let (mut due, mut used, mut longest) = (0, 0.0, 0);
        // When each worker is done with what it does.
        let mut free = [0.0_f64; WORKERS];
        let looks = 1000;
        let wall = LOOK.as_secs_f64();
        let mut before = 0.0;
        for look in 1..=looks {
            let now = f64::from(look) * wall;
            while let Some(worker) = free.iter_mut().min_by(|a, b| a.total_cmp(b)).filter(|at| **at < now) {
                let slept = if due > 0 { nap(due, WORKERS) } else { 0 };
                due -= slept;
                longest = longest.max(slept);
                *worker += slept as f64 / 1e9 + each;
                used += each;
            }
            // What the workers have begun and not done yet is not used yet.
            let ahead: f64 = free.iter().map(|at| (at - now).clamp(0.0, each)).sum();
            let did = used - ahead - before;
            before += did;
            match pace.look(did, LOOK) {
                Step::Naps(seconds) => due = (seconds * 1e9) as u64,
                Step::Long => return (before / 4.0 / now, longest, true),
            }
        }
        (before / 4.0, longest, false)
    }

    #[test]
    fn quick_requests_come_to_the_target_with_short_naps() {
        for each in [35e-6, 200e-6, 1e-3] {
            let (share, longest, long) = second(each);
            assert!((0.88..=0.905).contains(&share), "{each}: {share}");
            assert!(longest <= 300_000 && !long, "{each}: {longest}");
        }
    }

    /// The microseconds of the naps.
    fn naps(step: &Step) -> Option<u64> {
        if let Step::Naps(seconds) = step { Some((seconds * 1e6).round() as u64) } else { None }
    }

    #[test]
    fn requests_that_no_nap_makes_up_for_are_long() {
        assert!(second(0.050).2);
        // Something in the process has all processors, and starts nothing.
        let mut pace = Pace::new(4.0, 0.9);
        let looks = (1..100).find(|_| pace.look(0.004, LOOK) == Step::Long);
        assert_eq!(looks, Some(51), "past 50 ms");
        assert_eq!(naps(&pace.look(0.0036, LOOK)), Some(400), "it begins again");
    }

    #[test]
    fn below_the_target_nobody_naps() {
        let mut pace = Pace::new(4.0, 0.9);
        for _ in 0..1000 {
            assert_eq!(naps(&pace.look(0.003, LOOK)), Some(0));
        }
        // What was left over counts for a moment, not for ever.
        assert_eq!(naps(&pace.look(0.008, LOOK)), Some(1200));
    }

    #[test]
    fn a_nap_is_long_enough_to_be_worth_it_and_no_longer_than_what_is_due() {
        assert_eq!(
            [0, 50_000, 900_000, 4_000_000, 90_000_000].map(|due| nap(due, 4)),
            [0, 50_000, 200_000, 500_000, 1_000_000]
        );
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn the_time_used_is_exact() {
        let before = exact_cpu_seconds().unwrap();
        let start = std::time::Instant::now();
        while start.elapsed() < Duration::from_millis(3) {
            std::hint::spin_loop();
        }
        assert!(exact_cpu_seconds().unwrap() > before);
    }
}
