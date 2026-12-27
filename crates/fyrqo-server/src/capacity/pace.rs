//! Rests that keep the CPU reserve with quick requests. A limit on those that run can't: of requests that take some
//! microseconds, two at once are too few for the processors and three too many, and with a limit each one waits, for a
//! lock and for a worker that wakes up. So all of them run, and when the process has used more than its part of the time,
//! nobody starts for a moment, as long as it takes to make up for it. That is half a millisecond in about five.
//!
//! A rest ends what is quick. Requests that compute for long go on in it, and then a limit is right: [`Step::Long`].

use std::time::{Duration, Instant};
use tokio::runtime::{Handle, RuntimeFlavor};

/// Between two looks at the time that the process has used.
const LOOK: Duration = Duration::from_millis(5);
/// The shortest rest that begins: who waits for its end costs a wake-up.
const SHORTEST: Duration = Duration::from_micros(500);
/// The shortest time between two looks in a rest.
const AGAIN: Duration = Duration::from_micros(150);
/// How long those that run may go on in a rest before they count as long.
pub(super) const PATIENCE: Duration = Duration::from_millis(50);

/// What the process has used beyond its part, and since when it rests for that.
pub(super) struct Pace {
    /// Seconds of CPU time that it may use in a second.
    rate: f64,
    /// Seconds of CPU time beyond that. Below 0: what it has left over, of the last moment only.
    debt: f64,
    /// While it rests: when that has to be over.
    until: Option<Instant>,
}

/// What comes next, and when to look again.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Step {
    Run(Duration),
    Rest(Duration),
    /// A rest does not help: those that run are too long, or something else in the process computes.
    Long,
}

impl Pace {
    pub fn new(rate: f64) -> Pace {
        Pace { rate, debt: 0.0, until: None }
    }

    /// `used` seconds of CPU time in the `wall` up to `now`.
    pub fn look(&mut self, used: f64, wall: Duration, now: Instant) -> Step {
        let spare = self.rate * LOOK.as_secs_f64();
        self.debt = (self.debt + used - self.rate * wall.as_secs_f64()).max(-spare);
        // The time without any work that makes up for it.
        let rest = Duration::try_from_secs_f64(self.debt.max(0.0) / self.rate).unwrap_or(Duration::MAX);
        match self.until {
            None if rest < SHORTEST => Step::Run(LOOK),
            None => {
                self.until = now.checked_add(PATIENCE.max(rest.saturating_mul(2)));
                Step::Rest(rest)
            }
            Some(_) if self.debt <= 0.0 => {
                self.until = None;
                Step::Run(LOOK)
            }
            Some(until) if now >= until => {
                *self = Pace::new(self.rate);
                Step::Long
            }
            Some(until) => Step::Rest(rest.clamp(AGAIN, AGAIN.max(until - now))),
        }
    }
}

/// Waits for `time`. The runtime's timers have whole milliseconds, twice what a rest takes, so for a shorter time a
/// thread beside the workers sleeps.
pub(super) async fn wait(time: Duration) {
    let threads = Handle::current().runtime_flavor() == RuntimeFlavor::MultiThread;
    if threads && time < Duration::from_millis(2) {
        tokio::task::block_in_place(|| std::thread::sleep(time));
    } else {
        tokio::time::sleep(time).await;
    }
}

/// The CPU time that all threads of this process have used, in seconds, to the microsecond: the numbers in `/proc` are
/// whole hundredths, longer than a rest.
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

    const MS: Duration = Duration::from_millis(1);

    /// Runs requests of `each` seconds, `many` at a time, for a second on 4 processors: which part of them they used, the
    /// longest time in a row that nobody rested, and whether they were too long.
    fn second(each: f64, many: f64) -> (f64, Duration, bool) {
        let (start, mut pace) = (Instant::now(), Pace::new(3.6));
        let (mut now, mut used, mut left) = (Duration::ZERO, 0.0, 0.0);
        let (mut rests, mut begun, mut longest) = (false, Duration::ZERO, Duration::ZERO);
        let mut wait = LOOK;
        while now < Duration::from_secs(1) {
            // Those that run go on in a rest. Without one, others come as they end.
            left = if rests { left } else { each * many };
            let did = f64::min(4.0 * wait.as_secs_f64(), left);
            left -= did;
            used += did;
            now += wait;
            match pace.look(did, wait, start + now) {
                Step::Run(next) => {
                    if rests {
                        begun = now;
                    }
                    (rests, wait) = (false, next);
                }
                Step::Rest(next) => {
                    longest = longest.max(now - begun);
                    (rests, wait) = (true, next);
                }
                Step::Long => return (used / 4.0 / now.as_secs_f64(), longest, true),
            }
        }
        (used / 4.0 / now.as_secs_f64(), longest, false)
    }

    #[test]
    fn quick_requests_come_to_the_target_with_short_rests() {
        for each in [35e-6, 200e-6, 1e-3] {
            let (share, longest, long) = second(each, 64.0);
            // Without work enough for a whole look they use less.
            let most = (each * 64.0 / 4.0 / LOOK.as_secs_f64()).min(0.9);
            assert!((most - 0.03..=0.91).contains(&share), "{each}: {share}");
            assert!(longest <= PATIENCE && !long, "{each}: {longest:?}");
        }
    }

    #[test]
    fn requests_that_go_on_in_a_rest_are_long() {
        assert!(second(0.025, 64.0).2);
        assert!(second(1.0, 4.0).2);
    }

    /// The microseconds of a rest.
    fn rest(step: &Step) -> Option<u128> {
        if let Step::Rest(rest) = step { Some(rest.as_micros()) } else { None }
    }

    #[test]
    fn below_the_target_nobody_rests() {
        let (start, mut pace) = (Instant::now(), Pace::new(3.6));
        for look in 1..1000 {
            assert_eq!(pace.look(0.0179, LOOK, start + LOOK * look), Step::Run(LOOK));
        }
        // What was left over counts for a moment, not for ever.
        assert_eq!(rest(&pace.look(0.040, LOOK, start + LOOK * 1000)), Some(1111));
    }

    #[test]
    fn a_rest_ends_at_the_latest_when_twice_its_time_is_over() {
        let (start, mut pace) = (Instant::now(), Pace::new(3.6));
        assert_eq!(rest(&pace.look(0.020 + 0.0036, LOOK, start)), Some(1555));
        // Something in the process has all processors, and no request of it.
        let mut looks = 0;
        while pace.look(0.004, MS, start + MS * looks) != Step::Long {
            looks += 1;
        }
        assert_eq!(looks, 50);
        assert_eq!(pace.look(0.0, LOOK, start + PATIENCE), Step::Run(LOOK), "it begins again");
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn the_time_used_is_exact() {
        let before = exact_cpu_seconds().unwrap();
        let start = Instant::now();
        while start.elapsed() < 3 * MS {
            std::hint::spin_loop();
        }
        assert!(exact_cpu_seconds().unwrap() > before);
    }
}
