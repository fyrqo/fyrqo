//! The one task that looks at the CPU and the memory, and tells the server which new requests wait.

use super::machine::Machine;
use super::pace::{LOOK, PATIENCE, Pace, Step, beside};
use super::{ANY, Capacity, cores, cpu_allowance, cpu_seconds};
use crate::apart::Apart;
use fyrqo::defaults as d;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

/// From this part of the target on, it looks at every moment: a server with less to do is not woken for that.
const NEAR: f64 = 0.5;
/// At most so many measurements until quick requests are looked for again, after some that were too long.
const LONGEST_LIMIT: u32 = 64;

/// How the reserve is kept now.
enum Keeps {
    /// There is too little to do for more than a measurement now and then.
    Nothing,
    /// With moments in which new ones wait, for quick requests. `held`: there were some since the last measurement.
    Moments { pace: Pace, held: bool },
    /// With a limit on those that run, for so many measurements at least.
    Limit(u32),
}

/// One reading of the clocks.
#[derive(Clone, Copy)]
struct Seen {
    /// Of the short requests, and of the routes that compute for long.
    cpu: f64,
    long: f64,
    work: Duration,
    at: Instant,
}

struct Watch {
    keeps: Keeps,
    /// The processors that the process may use.
    cores: f64,
    workers: usize,
    /// How long the limit stays when moments don't help the next time.
    limited: u32,
    /// The part of the processors that other programs use, and the part of routes that compute for long. To short
    /// requests it is the same who leaves them less: at least half of the server's part stays theirs.
    others: f64,
    long: f64,
    apart: Arc<Apart>,
    /// The part of a place that `apart` did not get yet.
    owed: f64,
    /// How many requests may start since the last look.
    given: i64,
}

impl Watch {
    /// Looks at the last moment. Whether there will be another look soon.
    fn moment(&mut self, capacity: &Capacity, used: f64, wall: Duration) -> bool {
        let started = capacity.started(self.given);
        let Keeps::Moments { pace, held } = &mut self.keeps else { return false };
        let starts = match pace.look(used, wall, started) {
            Step::Long => None,
            Step::Open => Some(ANY),
            Step::Starts(starts) => {
                *held = true;
                capacity.turns(pace.each_second(), wall);
                Some(starts)
            }
        };
        if let Some(starts) = starts {
            self.given = starts;
            capacity.let_start(starts);
            return true;
        }
        // Those that run, or as many as there are processors for.
        if capacity.limit.load(Ordering::SeqCst) == capacity.most {
            capacity.set((capacity.short() as f64).max(self.cores * capacity.target));
        }
        self.keeps = Keeps::Limit(self.limited);
        self.limited = (2 * self.limited).min(LONGEST_LIMIT);
        self.open(capacity);
        false
    }

    /// All that come may start.
    fn open(&mut self, capacity: &Capacity) {
        self.given = ANY;
        capacity.let_start(ANY);
    }

    /// What the processors did since the last look: `share` of so many `cores`, for `own` seconds in each second for this
    /// process. The system counts in hundredths of a second, so the mean of two looks is steadier.
    fn machine(&mut self, own: f64, (share, cores): (f64, f64)) {
        self.others = f64::midpoint(self.others, (share - own / cores).max(0.0));
    }

    /// Routes that compute for long have the processors that the others leave, and half of the server's part at least. Of
    /// 3.6 processors that is three places at one measurement and four at others, so none of the time is lost.
    fn places(&mut self, target: f64, short: f64) {
        self.owed += self.cores * beside(self.others + short, target);
        let room = self.owed.floor().max(1.0);
        self.owed = (self.owed - room).max(0.0);
        self.apart.room(room as usize);
    }

    /// The measurement of the time from `last` to `now`.
    fn measured(&mut self, capacity: &Capacity, last: Seen, now: Seen, every: Duration) {
        let wall = now.at.duration_since(last.at);
        if wall.is_zero() {
            return;
        }
        let part = |used: f64, of: f64| used / (wall.as_secs_f64() * of);
        let used = now.cpu - last.cpu;
        self.long = part(now.long - last.long, self.cores).max(0.0);
        let own = part(used, self.cores);
        self.places(capacity.target, own);
        let elsewhere = self.others + self.long;
        // As it would be if the server had the machine alone.
        let share = own * capacity.target / beside(elsewhere, capacity.target);
        let workers = part(now.work.saturating_sub(last.work).as_secs_f64(), self.workers as f64);
        let limited = matches!(self.keeps, Keeps::Limit(_));
        // Without a limit the moments see to the share.
        let over = if limited { share } else { share.min(capacity.target) };
        capacity.adjust(over, workers, wall.saturating_sub(every));
        let ended = capacity.ended.swap(0, Ordering::Relaxed);
        if limited {
            capacity.turns(ended as f64 / wall.as_secs_f64(), wall);
        }
        let near = share > capacity.target * NEAR;
        let mut pace = Pace::new(self.cores, capacity.target);
        pace.others(elsewhere);
        let moments = Keeps::Moments { pace, held: false };
        match &mut self.keeps {
            Keeps::Nothing if near => self.keeps = moments,
            Keeps::Nothing => {}
            Keeps::Moments { held, pace } => {
                pace.others(elsewhere);
                if std::mem::take(held) {
                    self.limited = 1;
                } else if !near {
                    self.keeps = Keeps::Nothing;
                    self.open(capacity);
                }
            }
            Keeps::Limit(_) if capacity.limit.load(Ordering::SeqCst) == capacity.most => self.keeps = moments,
            Keeps::Limit(left) => {
                *left = left.saturating_sub(1);
                // Quick requests again: all that wait would be done in a moment.
                let all = capacity.waiting() as f64 * used / (ended.max(1) as f64 * self.cores);
                if *left == 0 && all < PATIENCE.as_secs_f64() / 2.0 && !capacity.slow.load(Ordering::SeqCst) {
                    self.keeps = moments;
                    capacity.set(capacity.most as f64);
                    capacity.wake();
                }
            }
        }
    }
}

/// Measures the CPU share, the workers and the machine every `every` (`interval`) and feeds them to `capacity`, while it
/// exists; `CAPACITY_NEAR` times as often near the limit, and there also what the process used in the last milliseconds.
/// With `reserve: 0` there is nothing to measure for.
/// Where the CPU time can't be read the reserve is off, said once.
pub(crate) fn watch(capacity: &Arc<Capacity>, every: Duration, apart: &Arc<Apart>) {
    if capacity.target >= 1.0 {
        return;
    }
    let threads = tokio::runtime::Handle::current().metrics();
    let workers = threads.num_workers().max(1);
    let clocks = apart.clone();
    let mut highest = 0.0_f64;
    let mut seen = move || {
        let work = (0..workers).map(|w| threads.worker_total_busy_duration(w)).sum();
        let long = clocks.clocks.seconds();
        cpu_seconds().map(|cpu| {
            // The two clocks are read one after the other. What is too little at one look is in the next one: without that
            // each error would count as work.
            highest = highest.max(cpu - long);
            Seen { cpu: highest, long, work, at: Instant::now() }
        })
    };
    let Some(first) = seen() else {
        eprintln!("[fyrqo] this system doesn't say how much CPU the process uses: server.reserve is off");
        return;
    };
    let weak: Weak<Capacity> = Arc::downgrade(capacity);
    capacity.workers.store(workers, Ordering::SeqCst);
    let cores = cpu_allowance(cores() as f64);
    let mut watch = Watch {
        keeps: Keeps::Nothing,
        cores,
        workers,
        limited: 1,
        others: 0.0,
        long: 0.0,
        apart: apart.clone(),
        owed: 0.0,
        given: ANY,
    };
    let mut machine = Machine::new();
    // A task of the workers: when it is late, so is every answer (`Capacity::adjust`).
    tokio::spawn(async move {
        let (mut measured, mut looked, mut near) = (first, first, false);
        let (mut every, slow, mut warned) = (every, every, false);
        loop {
            let left = every.saturating_sub(measured.at.elapsed());
            tokio::time::sleep(if near { LOOK.min(left) } else { left }).await;
            let Some(capacity) = weak.upgrade() else { return };
            let Some(now) = seen() else {
                tokio::time::sleep(every).await;
                continue;
            };
            near = watch.moment(&capacity, now.cpu - looked.cpu, now.at.duration_since(looked.at));
            looked = now;
            if now.at.duration_since(measured.at) >= every {
                let load = machine.look();
                if let Some(cpu) = load.cpu {
                    let wall = now.at.duration_since(measured.at).as_secs_f64();
                    watch.machine((now.cpu + now.long - measured.cpu - measured.long) / wall, cpu);
                }
                if let Some(used) = load.memory {
                    capacity.memory(used);
                    if used >= capacity.target && !std::mem::replace(&mut warned, true) {
                        let full = (used * 100.0).round();
                        eprintln!("[fyrqo] {full}% of the memory is in use: new requests wait (server.reserve)");
                    }
                }
                watch.measured(&capacity, measured, now, every);
                measured = now;
                // It may have begun to look at every moment.
                near = matches!(watch.keeps, Keeps::Moments { .. });
                every = if near || capacity.holds() { slow.div_f64(d::CAPACITY_NEAR as f64) } else { slow };
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    fn at(first: Instant, ms: u64, cpu: f64) -> Seen {
        let after = Duration::from_millis(ms);
        Seen { cpu, long: 0.0, work: after.mul_f64(cpu.min(4.0)), at: first + after }
    }

    fn watch() -> Watch {
        Watch {
            keeps: Keeps::Nothing,
            cores: 4.0,
            workers: 4,
            limited: 1,
            others: 0.0,
            long: 0.0,
            apart: Arc::default(),
            owed: 0.0,
            given: ANY,
        }
    }

    #[tokio::test]
    async fn short_requests_keep_half_beside_routes_that_compute() {
        let c = Arc::new(Capacity::new(0.1, 100));
        let mut watch = watch();
        let (start, second) = (Instant::now(), Duration::from_secs(1));
        // The long ones use all, and the short ones nearly nothing.
        let now = Seen { long: 3.9, ..at(start, 1000, 0.1) };
        watch.measured(&c, at(start, 0, 0.0), now, second);
        assert!(matches!(watch.keeps, Keeps::Nothing));
        assert_eq!(c.limit(), usize::MAX);
        // Both want more than half.
        let after = Seen { long: 3.9 + 2.0, ..at(start, 2000, 0.1 + 2.0) };
        watch.measured(&c, now, after, second);
        assert!(matches!(watch.keeps, Keeps::Moments { .. }));
    }

    #[test]
    fn a_part_of_a_processor_is_a_place_now_and_then() {
        for (cores, of_twenty) in [(4.0, 72), (2.0, 36), (1.0, 20), (0.5, 20), (16.0, 288)] {
            let mut watch = Watch { cores, ..watch() };
            let places: Vec<_> = (0..20)
                .map(|_| {
                    watch.places(0.9, 0.0);
                    watch.apart.size()
                })
                .collect();
            let (least, most) = (places.iter().min().unwrap(), places.iter().max().unwrap());
            assert!(places.iter().sum::<usize>().abs_diff(of_twenty) <= 1 && most - least <= 1, "{places:?}");
        }
    }

    #[tokio::test]
    async fn requests_too_long_for_a_moment_get_a_limit_until_they_are_quick_again() {
        let c = Arc::new(Capacity::new(0.1, 100));
        let mut watch = watch();
        let (start, second) = (Instant::now(), Duration::from_secs(1));
        watch.measured(&c, at(start, 0, 0.0), at(start, 1000, 4.0), second);
        assert_eq!(c.limit(), usize::MAX, "moments come first");
        let held: Vec<_> = futures_util::future::join_all((0..4).map(|_| c.admit())).await;
        // They compute on, whoever waits.
        let looks = (1..=100).find(|_| !watch.moment(&c, 0.004, LOOK));
        assert_eq!(looks, Some(51));
        assert_eq!((c.limit(), c.starts.load(Ordering::Relaxed) > 1000), (4, true));
        let mut waiting: Vec<_> = (0..20).map(|_| Box::pin(c.admit())).collect();
        assert!(waiting.iter_mut().all(|w| w.as_mut().now_or_never().is_none()));
        // Four a second are no quick ones.
        c.ended.store(4, Ordering::Relaxed);
        watch.measured(&c, at(start, 1000, 0.0), at(start, 2000, 3.6), second);
        assert!(matches!(watch.keeps, Keeps::Limit(0)));
        c.ended.store(40_000, Ordering::Relaxed);
        watch.measured(&c, at(start, 2000, 0.0), at(start, 3000, 3.6), second);
        assert!(matches!(watch.keeps, Keeps::Moments { .. }));
        assert_eq!((c.limit(), c.waiting(), watch.limited), (usize::MAX, 0, 2));
        drop((held, waiting));
    }
}
