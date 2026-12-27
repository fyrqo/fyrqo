//! Measures the CPU time of the process, and gives the server its rests or its limit.

use super::pace::{self, PATIENCE, Pace, Step};
use super::{Capacity, cores, cpu_allowance, cpu_seconds};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

/// From this part of the target on, the rests are looked after: a server with less to do is not woken for them.
const NEAR: f64 = 0.5;
/// At most so many measurements until rests are tried again, for requests that were too long for them.
const LONGEST_LIMIT: u32 = 64;

/// How the reserve is kept now.
enum Keeps {
    /// There is too little to do for more than a measurement now and then.
    Nothing,
    /// With rests, for quick requests. `rested`: one has helped since the last measurement. `let_in`: how many requests
    /// waited for the end of the last one.
    Rests { pace: Pace, rested: bool, let_in: usize },
    /// With a limit on those that run, for so many measurements at least.
    Limit(u32),
}

/// One reading of the clocks.
#[derive(Clone, Copy)]
struct Seen {
    cpu: f64,
    work: Duration,
    at: Instant,
}

struct Watch {
    keeps: Keeps,
    /// The processors that the process may use.
    cores: f64,
    workers: usize,
    /// How long the limit stays when rests don't help the next time.
    limited: u32,
}

impl Watch {
    /// Looks at the last moment: when to look again.
    fn moment(&mut self, capacity: &Capacity, used: f64, wall: Duration, now: Instant) -> Option<Duration> {
        let Keeps::Rests { pace, rested, let_in } = &mut self.keeps else { return None };
        match pace.look(used, wall, now) {
            Step::Run(next) => {
                if capacity.resting.load(Ordering::Relaxed) {
                    *rested = true;
                    *let_in = capacity.rest(false);
                }
                Some(next)
            }
            Step::Rest(next) => {
                capacity.rest(true);
                Some(next)
            }
            Step::Long => {
                // Those that ran before, or as many as there are processors for. The last ones let in may not have begun.
                let before = capacity.running().saturating_sub(*let_in) as f64;
                if capacity.limit() == capacity.most {
                    capacity.set(before.max(self.cores * capacity.target));
                }
                self.keeps = Keeps::Limit(self.limited);
                self.limited = (2 * self.limited).min(LONGEST_LIMIT);
                capacity.rest(false);
                None
            }
        }
    }

    /// The measurement of the time from `last` to `now`.
    fn measured(&mut self, capacity: &Capacity, last: Seen, now: Seen, every: Duration) {
        let wall = now.at.duration_since(last.at);
        if wall.is_zero() {
            return;
        }
        let part = |used: f64, of: f64| used / (wall.as_secs_f64() * of);
        let used = now.cpu - last.cpu;
        let share = part(used, self.cores);
        let workers = part(now.work.saturating_sub(last.work).as_secs_f64(), self.workers as f64);
        let limited = matches!(self.keeps, Keeps::Limit(_));
        // Without a limit the rests see to the share.
        let over = if limited { share } else { share.min(capacity.target) };
        capacity.adjust(over, workers, wall.saturating_sub(every));
        let ended = capacity.ended.swap(0, Ordering::Relaxed);
        let near = share > capacity.target * NEAR;
        let rests = || Keeps::Rests { pace: Pace::new(self.cores * capacity.target), rested: false, let_in: 0 };
        match &mut self.keeps {
            Keeps::Nothing if near => self.keeps = rests(),
            Keeps::Nothing => {}
            Keeps::Rests { rested, .. } => {
                if std::mem::take(rested) {
                    self.limited = 1;
                } else if !near && !capacity.resting.load(Ordering::Relaxed) {
                    self.keeps = Keeps::Nothing;
                }
            }
            Keeps::Limit(_) if capacity.limit() == capacity.most => self.keeps = rests(),
            Keeps::Limit(left) => {
                *left = left.saturating_sub(1);
                // Quick requests again: all that wait would be done before a rest is over.
                let all = capacity.waiting() as f64 * used / (ended.max(1) as f64 * self.cores);
                if *left == 0 && all < PATIENCE.as_secs_f64() / 2.0 && !capacity.slow.load(Ordering::SeqCst) {
                    self.keeps = rests();
                    capacity.set(capacity.most as f64);
                    capacity.wake();
                }
            }
        }
    }
}

/// Measures the CPU share and the workers every `every` (`interval`) and feeds them to `capacity`, while it exists; near
/// the target also what the process used in the last milliseconds, for its rests.
/// With `reserve: 0` there is nothing to measure for.
/// Where the CPU time can't be read the reserve is off, said once.
pub fn watch(capacity: &Arc<Capacity>, every: Duration) {
    if capacity.target >= 1.0 {
        return;
    }
    let threads = tokio::runtime::Handle::current().metrics();
    let workers = threads.num_workers().max(1);
    let seen = move || {
        let work = (0..workers).map(|w| threads.worker_total_busy_duration(w)).sum();
        cpu_seconds().map(|cpu| Seen { cpu, work, at: Instant::now() })
    };
    let Some(first) = seen() else {
        eprintln!("[fyrqo] this system doesn't say how much CPU the process uses: server.reserve is off");
        return;
    };
    let weak: Weak<Capacity> = Arc::downgrade(capacity);
    capacity.workers.store(workers, Ordering::SeqCst);
    let cores = cpu_allowance(cores() as f64);
    let mut watch = Watch { keeps: Keeps::Nothing, cores, workers, limited: 1 };
    // A task of the workers: when it is late, so is every answer (`Capacity::adjust`).
    tokio::spawn(async move {
        let (mut measured, mut looked, mut next) = (first, first, None);
        loop {
            let left = every.saturating_sub(measured.at.elapsed());
            pace::wait(next.map_or(left, |next: Duration| next.min(left))).await;
            let Some(capacity) = weak.upgrade() else { return };
            let Some(now) = seen() else {
                tokio::time::sleep(every).await;
                continue;
            };
            next = watch.moment(&capacity, now.cpu - looked.cpu, now.at.duration_since(looked.at), now.at);
            looked = now;
            if now.at.duration_since(measured.at) >= every {
                watch.measured(&capacity, measured, now, every);
                measured = now;
                // It may have begun to look after the rests.
                next = next.or(Some(Duration::ZERO));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    #[tokio::test]
    async fn in_a_rest_those_that_run_go_on_and_new_ones_wait_until_it_is_over() {
        let c = Arc::new(Capacity::new(0.1, 2));
        let first = c.admit().await.unwrap();
        c.rest(true);
        let mut waiting: Vec<_> = (0..2).map(|_| Box::pin(c.admit())).collect();
        assert!(waiting.iter_mut().all(|w| w.as_mut().now_or_never().is_none()));
        // The end of another one lets nobody in.
        drop(first);
        assert_eq!((c.running(), c.waiting()), (0, 2));
        // A rest is short: past the queue nobody is refused for it.
        let more = c.admit().now_or_never().flatten().expect("it runs");
        assert_eq!(c.rest(false), 2);
        let permits: Vec<_> = waiting.into_iter().map(|w| w.now_or_never().flatten().unwrap()).collect();
        assert_eq!((c.running(), c.waiting()), (3, 0));
        drop((more, permits));
        c.rest(true);
        c.close();
        assert!(c.admit().await.is_none(), "the server ends");
    }

    fn at(first: Instant, ms: u64, cpu: f64) -> Seen {
        let after = Duration::from_millis(ms);
        Seen { cpu, work: after.mul_f64(cpu.min(4.0)), at: first + after }
    }

    #[tokio::test]
    async fn requests_too_long_for_a_rest_get_a_limit_until_they_are_quick_again() {
        let c = Arc::new(Capacity::new(0.1, 100));
        let mut watch = Watch { keeps: Keeps::Nothing, cores: 4.0, workers: 4, limited: 1 };
        let (start, second) = (Instant::now(), Duration::from_secs(1));
        watch.measured(&c, at(start, 0, 0.0), at(start, 1000, 4.0), second);
        assert_eq!(c.limit(), usize::MAX, "rests come first");
        let held: Vec<_> = futures_util::future::join_all((0..4).map(|_| c.admit())).await;
        let look = |watch: &mut Watch, used: f64, ms: u64| {
            watch.moment(&c, used, Duration::from_millis(5), start + Duration::from_millis(ms))
        };
        assert!(look(&mut watch, 0.024, 1005).is_some());
        let mut waiting: Vec<_> = (0..20).map(|_| Box::pin(c.admit())).collect();
        assert!(waiting.iter_mut().all(|w| w.as_mut().now_or_never().is_none()));
        // They compute on, whoever rests.
        assert!((1..=10).any(|n| look(&mut watch, 0.020, 1005 + 5 * n).is_none()));
        assert_eq!((c.limit(), c.waiting()), (4, 20));
        // Four a second are no quick ones.
        c.ended.store(4, Ordering::Relaxed);
        watch.measured(&c, at(start, 1000, 0.0), at(start, 2000, 3.6), second);
        assert!(matches!(watch.keeps, Keeps::Limit(0)));
        c.ended.store(40_000, Ordering::Relaxed);
        watch.measured(&c, at(start, 2000, 0.0), at(start, 3000, 3.6), second);
        assert!(matches!(watch.keeps, Keeps::Rests { .. }));
        assert_eq!((c.limit(), c.waiting(), watch.limited), (usize::MAX, 0, 2));
        drop((held, waiting));
    }
}
