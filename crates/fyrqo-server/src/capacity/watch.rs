//! Measures the CPU time of the process, and gives the server its naps or its limit.

use super::pace::{LOOK, PATIENCE, Pace, Step};
use super::{Capacity, cores, cpu_allowance, cpu_seconds};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

/// From this part of the target on, the naps are looked after: a server with less to do is not woken for them.
const NEAR: f64 = 0.5;
/// At most so many measurements until naps are tried again, for requests that were too long for them.
const LONGEST_LIMIT: u32 = 64;

/// How the reserve is kept now.
enum Keeps {
    /// There is too little to do for more than a measurement now and then.
    Nothing,
    /// With naps, for quick requests. `napped`: some were due since the last measurement.
    Naps { pace: Pace, napped: bool },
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
    /// How long the limit stays when naps don't help the next time.
    limited: u32,
}

impl Watch {
    /// Looks at the last moment. Whether there will be another look soon.
    fn moment(&mut self, capacity: &Capacity, used: f64, wall: Duration) -> bool {
        let Keeps::Naps { pace, napped } = &mut self.keeps else { return false };
        if let Step::Naps(seconds) = pace.look(used, wall) {
            *napped |= seconds > 0.0;
            capacity.nap_for(seconds);
            return true;
        }
        // Those that run, or as many as there are processors for.
        if capacity.limit() == capacity.most {
            capacity.set((capacity.running() as f64).max(self.cores * capacity.target));
        }
        self.keeps = Keeps::Limit(self.limited);
        self.limited = (2 * self.limited).min(LONGEST_LIMIT);
        capacity.nap_for(0.0);
        false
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
        // Without a limit the naps see to the share.
        let over = if limited { share } else { share.min(capacity.target) };
        capacity.adjust(over, workers, wall.saturating_sub(every));
        let ended = capacity.ended.swap(0, Ordering::Relaxed);
        let near = share > capacity.target * NEAR;
        let naps = || Keeps::Naps { pace: Pace::new(self.cores, capacity.target), napped: false };
        match &mut self.keeps {
            Keeps::Nothing if near => self.keeps = naps(),
            Keeps::Nothing => {}
            Keeps::Naps { napped, .. } => {
                if std::mem::take(napped) {
                    self.limited = 1;
                } else if !near {
                    self.keeps = Keeps::Nothing;
                    capacity.nap_for(0.0);
                }
            }
            Keeps::Limit(_) if capacity.limit() == capacity.most => self.keeps = naps(),
            Keeps::Limit(left) => {
                *left = left.saturating_sub(1);
                // Quick requests again: all that wait would be done in a moment.
                let all = capacity.waiting() as f64 * used / (ended.max(1) as f64 * self.cores);
                if *left == 0 && all < PATIENCE.as_secs_f64() / 2.0 && !capacity.slow.load(Ordering::SeqCst) {
                    self.keeps = naps();
                    capacity.set(capacity.most as f64);
                    capacity.wake();
                }
            }
        }
    }
}

/// Measures the CPU share and the workers every `every` (`interval`) and feeds them to `capacity`, while it exists; near
/// the target also what the process used in the last milliseconds, for its naps.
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
        let (mut measured, mut looked, mut near) = (first, first, false);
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
                watch.measured(&capacity, measured, now, every);
                measured = now;
                // It may have begun to look after the naps.
                near = matches!(watch.keeps, Keeps::Naps { .. });
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    #[tokio::test]
    async fn who_starts_naps_first_and_nobody_waits_for_another() {
        let c = Arc::new(Capacity::new(0.1, 2));
        let start = Instant::now();
        c.nap_for(0.0007);
        // Each takes a part of what is due, on its own thread.
        let permits: Vec<_> = (0..8).map(|_| c.admit().now_or_never().flatten().expect("it runs")).collect();
        assert!(start.elapsed() >= Duration::from_micros(700));
        assert_eq!((c.running(), c.waiting(), c.naps.load(Ordering::Relaxed)), (8, 0, 0));
        drop(permits);
        c.nap_for(5.0);
        c.nap_for(0.0);
        let start = Instant::now();
        assert!(c.admit().await.is_some());
        assert!(start.elapsed() < Duration::from_millis(1), "what was due is so no more");
    }

    fn at(first: Instant, ms: u64, cpu: f64) -> Seen {
        let after = Duration::from_millis(ms);
        Seen { cpu, work: after.mul_f64(cpu.min(4.0)), at: first + after }
    }

    #[tokio::test]
    async fn requests_too_long_for_a_nap_get_a_limit_until_they_are_quick_again() {
        let c = Arc::new(Capacity::new(0.1, 100));
        let mut watch = Watch { keeps: Keeps::Nothing, cores: 4.0, workers: 4, limited: 1 };
        let (start, second) = (Instant::now(), Duration::from_secs(1));
        watch.measured(&c, at(start, 0, 0.0), at(start, 1000, 4.0), second);
        assert_eq!(c.limit(), usize::MAX, "naps come first");
        let held: Vec<_> = futures_util::future::join_all((0..4).map(|_| c.admit())).await;
        // They compute on, whoever naps.
        let looks = (1..=100).find(|_| !watch.moment(&c, 0.004, LOOK));
        assert_eq!(looks, Some(51));
        assert_eq!((c.limit(), c.naps.load(Ordering::Relaxed)), (4, 0));
        let mut waiting: Vec<_> = (0..20).map(|_| Box::pin(c.admit())).collect();
        assert!(waiting.iter_mut().all(|w| w.as_mut().now_or_never().is_none()));
        // Four a second are no quick ones.
        c.ended.store(4, Ordering::Relaxed);
        watch.measured(&c, at(start, 1000, 0.0), at(start, 2000, 3.6), second);
        assert!(matches!(watch.keeps, Keeps::Limit(0)));
        c.ended.store(40_000, Ordering::Relaxed);
        watch.measured(&c, at(start, 2000, 0.0), at(start, 3000, 3.6), second);
        assert!(matches!(watch.keeps, Keeps::Naps { .. }));
        assert_eq!((c.limit(), c.waiting(), watch.limited), (usize::MAX, 0, 2));
        drop((held, waiting));
    }
}
