//! Keeps the CPU reserve with quick requests. A limit on those that run can't: of requests that take some microseconds,
//! two at once are too few for the processors and three too many, and with a limit each one waits, for a lock and for a
//! worker that wakes up. So all of them run, and when the process has used more than its part of the time, new ones wait
//! until it has made up for that, about a millisecond. What runs goes on meanwhile, and no thread sleeps.
//!
//! Requests that compute for long go on while others wait, and use more all the same. For them a limit is right:
//! [`Step::Long`].

use std::time::Duration;

/// Between two looks at the time that the process has used.
pub(super) const LOOK: Duration = Duration::from_millis(1);
/// How long the process may use more than its part, whoever waits, before its requests count as long.
pub(super) const PATIENCE: Duration = Duration::from_millis(50);

/// The part of the processors that is the server's, of a target, when other programs use `others`. It keeps half of
/// what it could have without them, however much they use: they would take what it leaves, and the site would be gone
/// while the machine is as full as before.
pub(super) fn beside(others: f64, target: f64) -> f64 {
    (target - others).max(target / 2.0)
}

/// What the process has used beyond its part.
pub(super) struct Pace {
    /// Seconds of CPU time that it has in a second, how many of them the reserve leaves, and how many are its own.
    all: f64,
    target: f64,
    rate: f64,
    /// Seconds of CPU time beyond that. Below 0: what it has left over, of the last moment only.
    debt: f64,
}

/// What comes next.
#[derive(Debug, PartialEq)]
pub(super) enum Step {
    /// New requests start.
    Open,
    /// They wait until the next look.
    Shut,
    /// To wait does not help: those that run are too long, or something else in the process computes.
    Long,
}

impl Pace {
    /// Of `all` processors the process may use this part.
    pub fn new(all: f64, target: f64) -> Pace {
        Pace { all, target, rate: all * target, debt: 0.0 }
    }

    /// Other programs use this part of the processors.
    pub fn others(&mut self, others: f64) {
        self.rate = self.all * beside(others, self.target);
    }

    /// `used` seconds of CPU time in the last `wall`.
    pub fn look(&mut self, used: f64, wall: Duration) -> Step {
        self.debt = (self.debt + used - self.rate * wall.as_secs_f64()).max(-self.rate * LOOK.as_secs_f64());
        if self.debt > (self.all - self.rate) * PATIENCE.as_secs_f64() {
            self.debt = 0.0;
            return Step::Long;
        }
        if self.debt > 0.0 { Step::Shut } else { Step::Open }
    }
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

    /// Runs requests that compute for `each` seconds on 4 processors for a second, as many as may start, beside other
    /// programs: which part of the time they used, the most looks in a row that new ones waited, and whether they were
    /// too long.
    fn second(each: f64, others: f64) -> (f64, u32, bool) {
        let mut pace = Pace::new(4.0, 0.9);
        pace.others(others);
        let (mut open, mut used, mut before) = (true, 0.0, 0.0);
        let (mut shut, mut longest) = (0, 0);
        // When each worker is done with what it does.
        let mut free = [0.0_f64; 4];
        let wall = LOOK.as_secs_f64();
        for look in 1..=1000 {
            let now = f64::from(look) * wall;
            for worker in &mut free {
                *worker = worker.max(now - wall);
                while open && *worker < now {
                    *worker += each;
                    used += each;
                }
            }
            // What the workers have begun and not done yet is not used yet.
            let ahead: f64 = free.iter().map(|at| (at - now).max(0.0)).sum();
            let did = used - ahead - before;
            before += did;
            match pace.look(did, LOOK) {
                Step::Long => return (before / 4.0 / now, longest, true),
                step => open = step == Step::Open,
            }
            shut = if open { 0 } else { shut + 1 };
            longest = longest.max(shut);
        }
        (before / 4.0, longest, false)
    }

    #[test]
    fn quick_requests_come_to_the_target_with_short_waits() {
        for each in [35e-6, 200e-6, 1e-3] {
            let (share, longest, long) = second(each, 0.0);
            assert!((0.88..=0.905).contains(&share), "{each}: {share}");
            assert!(longest <= 2 && !long, "{each}: {longest}");
        }
    }

    #[test]
    fn what_other_programs_use_leaves_less_down_to_half() {
        assert!((0.62..=0.66).contains(&second(35e-6, 0.25).0));
        assert!((0.43..=0.46).contains(&second(35e-6, 1.0).0));
    }

    #[test]
    fn requests_that_no_wait_makes_up_for_are_long() {
        assert!(second(0.5, 0.0).2);
        // Something in the process has all processors, and starts nothing.
        let mut pace = Pace::new(4.0, 0.9);
        let looks = (1..100).find(|_| pace.look(0.004, LOOK) == Step::Long);
        assert_eq!(looks, Some(51), "past 50 ms");
        assert_eq!(pace.look(0.0036, LOOK), Step::Open, "it begins again");
    }

    #[test]
    fn below_the_target_nobody_waits() {
        let mut pace = Pace::new(4.0, 0.9);
        assert!((0..1000).all(|_| pace.look(0.003, LOOK) == Step::Open));
        // What was left over counts for a moment, not for ever.
        assert_eq!(pace.look(0.008, LOOK), Step::Shut);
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
