//! Keeps the CPU reserve with quick requests. A limit on those that run can't: of requests that take some microseconds,
//! two at once are too few for the processors and three too many, and with a limit each one waits, for a lock and for a
//! worker that wakes up. So for each moment there is a number of requests that may start, by what one has cost lately,
//! and who comes after them waits for the next moment, a part of a millisecond as a rule. What runs goes on meanwhile,
//! and no thread sleeps.
//!
//! Something else in the process may compute, or requests that go on for long: then nothing new starts, and the process
//! uses more than its part all the same. For that a limit on those that run is right: [`Step::Long`].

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
    /// CPU time and the requests that started, the last ones counting most: what one costs.
    spent: f64,
    started: f64,
    /// The part of a request that the last moment had room for.
    rest: f64,
}

/// What of the time before counts beside that of a new moment.
const FADES: f64 = 0.95;
/// A moment with less than this part of its time used has room for whoever comes.
const ROOM: f64 = 0.9;

/// What comes next.
#[derive(Debug, PartialEq)]
pub(super) enum Step {
    /// All new requests start.
    Open,
    /// So many of them start until the next look.
    Starts(i64),
    /// To wait does not help: those that run are too long, or something else in the process computes.
    Long,
}

impl Pace {
    /// Of `all` processors the process may use this part.
    pub fn new(all: f64, target: f64) -> Pace {
        Pace { all, target, rate: all * target, debt: 0.0, spent: 0.0, started: 0.0, rest: 0.0 }
    }

    /// Other programs use this part of the processors.
    pub fn others(&mut self, others: f64) {
        self.rate = self.all * beside(others, self.target);
    }

    /// How many requests there is time for in a second, by what one costs.
    pub fn each_second(&self) -> f64 {
        self.rate * self.started / self.spent.max(f64::MIN_POSITIVE)
    }

    /// `used` seconds of CPU time in the last `wall`, in which so many requests started.
    pub fn look(&mut self, used: f64, wall: Duration, started: i64) -> Step {
        // The next moment is about as long as this one: the system's timer says how long.
        let part = self.rate * wall.as_secs_f64();
        self.debt = (self.debt + used - part).max(-part);
        if self.debt > (self.all - self.rate) * PATIENCE.as_secs_f64() {
            self.debt = 0.0;
            return Step::Long;
        }
        self.spent = self.spent * FADES + used;
        self.started = self.started * FADES + started as f64;
        if used < part * ROOM && self.debt <= 0.0 || self.started < f64::EPSILON {
            self.rest = 0.0;
            return Step::Open;
        }
        let room = (part - self.debt) / self.rate * self.each_second() + self.rest;
        let starts = room.floor().max(0.0);
        self.rest = (room - starts).clamp(0.0, 1.0);
        Step::Starts(starts as i64)
    }
}

/// The CPU time that all threads of this process have used, in seconds, to the microsecond: the numbers in `/proc` are
/// whole hundredths, far longer than a look.
pub(super) fn exact_cpu_seconds() -> Option<f64> {
    /// `CLOCK_PROCESS_CPUTIME_ID`.
    const PROCESS: i32 = 2;
    clock_seconds(PROCESS)
}

/// One of the system's clocks, in seconds.
#[cfg(all(target_os = "linux", target_pointer_width = "64"))]
pub(crate) fn clock_seconds(clock: i32) -> Option<f64> {
    use std::ffi::c_int;

    /// `struct timespec`.
    #[repr(C)]
    struct Time {
        seconds: i64,
        nanoseconds: i64,
    }

    unsafe extern "C" {
        fn clock_gettime(clock: c_int, time: *mut Time) -> c_int;
    }

    let mut time = Time { seconds: 0, nanoseconds: 0 };
    // SAFETY: the call fills in the two numbers it is given room for.
    let read = unsafe { clock_gettime(clock, &raw mut time) } == 0;
    read.then_some(time.seconds as f64 + time.nanoseconds as f64 / 1e9)
}

#[cfg(not(all(target_os = "linux", target_pointer_width = "64")))]
pub(crate) fn clock_seconds(_: i32) -> Option<f64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs requests that compute for `each` seconds on 4 processors for a second, as many as may start, beside other
    /// programs: which part of the time they used, the most looks in a row without a start, and whether they were too
    /// long.
    fn second(each: f64, others: f64) -> (f64, u32, bool) {
        let mut pace = Pace::new(4.0, 0.9);
        pace.others(others);
        let (mut starts, mut used, mut before) = (i64::MAX, 0.0, 0.0);
        let (mut none, mut longest) = (0, 0);
        // When each worker is done with what it does.
        let mut free = [0.0_f64; 4];
        let wall = LOOK.as_secs_f64();
        for look in 1..=1000 {
            let (now, mut started) = (f64::from(look) * wall, 0);
            free = free.map(|at| at.max(now - wall));
            while let Some(at) =
                free.iter_mut().min_by(|a, b| a.total_cmp(b)).filter(|at| **at < now && started < starts)
            {
                *at += each;
                used += each;
                started += 1;
            }
            // What the workers have begun and not done yet is not used yet.
            let ahead: f64 = free.iter().map(|at| (at - now).max(0.0)).sum();
            let did = used - ahead - before;
            before += did;
            starts = match pace.look(did, LOOK, started) {
                Step::Long => return (before / 4.0 / now, longest, true),
                Step::Open => i64::MAX,
                Step::Starts(n) => n,
            };
            none = if starts > 0 { 0 } else { none + 1 };
            longest = longest.max(none);
        }
        (before / 4.0, longest, false)
    }

    #[test]
    fn quick_requests_come_to_the_target_and_some_start_in_each_moment() {
        for each in [20e-6, 35e-6, 200e-6] {
            let (share, longest, long) = second(each, 0.0);
            assert!((0.88..=0.905).contains(&share), "{each}: {share}");
            assert!(longest <= 1 && !long, "{each}: {longest}");
        }
    }

    #[test]
    fn requests_of_some_milliseconds_come_to_the_target_too() {
        for each in [1e-3, 10e-3] {
            let (share, _, long) = second(each, 0.0);
            assert!((0.86..=0.92).contains(&share) && !long, "{each}: {share} {long}");
        }
    }

    #[test]
    fn what_other_programs_use_leaves_less_down_to_half() {
        assert!((0.62..=0.66).contains(&second(35e-6, 0.25).0));
        assert!((0.43..=0.46).contains(&second(35e-6, 1.0).0));
    }

    #[test]
    fn what_no_wait_makes_up_for_is_long() {
        assert!(second(0.5, 0.0).2);
        // Something in the process has all processors, and starts nothing.
        let mut pace = Pace::new(4.0, 0.9);
        let looks = (1..100).find(|_| pace.look(0.004, LOOK, 0) == Step::Long);
        assert_eq!(looks, Some(51), "past 50 ms");
    }

    #[test]
    fn with_room_left_nobody_waits() {
        let mut pace = Pace::new(4.0, 0.9);
        assert!((0..1000).all(|_| pace.look(0.003, LOOK, 100) == Step::Open));
        // What one moment had left over is there for the next, and no more: 3.6 ms and the 1.6 that are left of it.
        let Step::Starts(starts) = pace.look(0.0056, LOOK, 187) else { panic!("open") };
        assert!((170..=175).contains(&starts), "{starts}");
        let Step::Starts(starts) = pace.look(0.0056, LOOK, 187) else { panic!("open") };
        assert!((100..=110).contains(&starts), "{starts}");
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
