//! Calls of JavaScript that compute for long (RFC 0052). A process answers all of its calls with one thread, so such a
//! call holds up the others. A process that was held says which calls it had. The next one of each goes to a process
//! apart, where it runs alone and is measured, and the ones that take long stay there.
//! `packages/fyrqo/src/serve/beside-long.ts` is the other end.

use super::runner::{AtWork, Line, Peers, Runner};
use futures_util::future::join_all;
use fyrqo::defaults as d;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::{Arc, PoisonError, RwLock, RwLockReadGuard, RwLockWriteGuard};
use std::time::Duration;
use tokio::sync::Notify;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

/// What the first byte of a frame of no call says of the names in it.
const HELD: u8 = 1;
const LONG: u8 = 2;
const QUICK: u8 = 3;

const HOLD: Duration = Duration::from_millis(d::ASIDE_HOLD);
const AGAIN: Duration = Duration::from_millis(d::ASIDE_AGAIN);
const IDLE: Duration = Duration::from_millis(d::ASIDE_IDLE);
const WANT: Duration = Duration::from_millis(d::ASIDE_WANT);

/// What is known of the calls of a function.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Known {
    /// It was there when a process was held.
    Suspect,
    /// One of them is measured since then.
    Tried(Instant),
    Long,
    /// It is quick, and is not suspected before then.
    Quick(Instant),
}

/// What the processes say of the functions that they run.
#[derive(Default)]
pub(super) struct Verdicts {
    known: RwLock<HashMap<String, Known>>,
    /// Some are long, or may be. Without any, no call is looked at.
    any: AtomicBool,
    /// One more process apart is of use.
    wanted: Notify,
}

impl Verdicts {
    fn known(&self) -> RwLockReadGuard<'_, HashMap<String, Known>> {
        self.known.read().unwrap_or_else(PoisonError::into_inner)
    }

    fn learn(&self) -> RwLockWriteGuard<'_, HashMap<String, Known>> {
        self.known.write().unwrap_or_else(PoisonError::into_inner)
    }

    /// Takes a frame of no call.
    pub fn said(&self, frame: &[u8]) {
        let Some((what, ids)) = frame.split_first() else { return };
        let Ok(ids) = std::str::from_utf8(ids) else { return };
        let now = Instant::now();
        let mut known = self.learn();
        for id in ids.lines() {
            match (*what, known.get(id)) {
                (HELD, None) => drop(known.insert(id.into(), Known::Suspect)),
                (HELD, Some(Known::Quick(until))) if *until <= now => drop(known.insert(id.into(), Known::Suspect)),
                (LONG, _) => drop(known.insert(id.into(), Known::Long)),
                (QUICK, _) => drop(known.insert(id.into(), Known::Quick(now + AGAIN))),
                _ => {}
            }
        }
        let any = known.values().any(|known| !matches!(known, Known::Quick(_)));
        self.any.store(any, Relaxed);
        if known.values().any(|known| *known == Known::Suspect) {
            self.wanted.notify_one();
        }
    }

    /// Whether a call of `id` goes to a process apart.
    fn goes(&self, id: &str) -> bool {
        self.any.load(Relaxed) && self.known().get(id).is_some_and(|known| !matches!(known, Known::Quick(_)))
    }

    /// Sends one there: `Some(true)` for the one that is measured. `None` while that has no answer: one is enough to know.
    fn way(&self, id: &str) -> Option<bool> {
        if self.known().get(id) == Some(&Known::Long) {
            return Some(false);
        }
        let mut known = self.learn();
        let state = known.get_mut(id)?;
        match *state {
            Known::Long => Some(false),
            Known::Quick(_) => None,
            // Its process may have ended meanwhile.
            Known::Tried(since) if since.elapsed() < 10 * HOLD => None,
            Known::Suspect | Known::Tried(_) => {
                *state = Known::Tried(Instant::now());
                Some(true)
            }
        }
    }
}

/// A process apart.
struct One {
    runner: Arc<Runner>,
    /// When a call was sent there last, in milliseconds since the server began.
    used: AtomicU64,
}

/// The processes apart: one starts when a call needs it, and ends when none has for a while.
pub(super) struct Apart {
    verdicts: Arc<Verdicts>,
    make: Box<dyn Fn() -> Arc<Runner> + Send + Sync>,
    most: usize,
    running: RwLock<Vec<One>>,
    began: Instant,
}

impl Apart {
    /// `peers` are those of the processes that run everything else. `make` makes one apart, with the same ones.
    pub fn new(peers: &Peers, most: usize, make: Box<dyn Fn() -> Arc<Runner> + Send + Sync>) -> Apart {
        Apart { verdicts: peers.verdicts.clone(), make, most, running: RwLock::default(), began: Instant::now() }
    }

    fn now(&self) -> u64 {
        u64::try_from(self.began.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    /// The way for a call of `id`, and whether it is measured. `None`: it goes to the others.
    pub fn line(&self, id: &str) -> Option<(Line, AtWork, bool)> {
        if !self.verdicts.goes(id) {
            return None;
        }
        let running = self.running.read().unwrap_or_else(PoisonError::into_inner);
        let open = running.iter().filter_map(|one| Some((one, one.runner.line()?))).filter(|(_, line)| line.is_open());
        let best = open.min_by_key(|(_, line)| line.at_work());
        if best.as_ref().is_none_or(|(_, line)| line.at_work() > 0) {
            self.verdicts.wanted.notify_one();
        }
        let (one, line) = best?;
        let trial = self.verdicts.way(id)?;
        one.used.store(self.now(), Relaxed);
        let at_work = line.takes_one();
        Some((line, at_work, trial))
    }

    /// Starts and ends them until the server stops.
    pub async fn keep(&self, stop: &CancellationToken) {
        let mut look = tokio::time::interval(IDLE / 10);
        loop {
            tokio::select! {
                () = stop.cancelled() => return,
                () = self.verdicts.wanted.notified() => {
                    let count = self.running.read().unwrap_or_else(PoisonError::into_inner).len();
                    if count >= self.most {
                        continue;
                    }
                    let runner = (self.make)();
                    let started = tokio::select! {
                        () = stop.cancelled() => return,
                        started = runner.start() => started,
                    };
                    // What the last one takes over is known once it is there.
                    let mut pause = WANT;
                    match started {
                        Ok(()) => {
                            let one = One { runner, used: AtomicU64::new(self.now()) };
                            self.running.write().unwrap_or_else(PoisonError::into_inner).push(one);
                        }
                        Err(why) => {
                            eprintln!("{why} Long calculations stay with the processes that run.");
                            pause = Duration::from_millis(d::INIT_RETRY_MAX);
                        }
                    }
                    tokio::select! {
                        () = stop.cancelled() => return,
                        () = tokio::time::sleep(pause) => {}
                    }
                }
                _ = look.tick() => self.rest().await,
            }
        }
    }

    /// Ends those that had nothing to do for a while.
    async fn rest(&self) {
        let now = self.now();
        let ended: Vec<One> = {
            // Nobody chooses one meanwhile.
            let mut running = self.running.write().unwrap_or_else(PoisonError::into_inner);
            let idle = |one: &mut One| {
                let at_work = one.runner.line().is_some_and(|line| line.at_work() > 0);
                !at_work && Duration::from_millis(now.saturating_sub(one.used.load(Relaxed))) >= IDLE
            };
            running.extract_if(.., idle).collect()
        };
        for one in ended {
            one.runner.stop(Instant::now() + HOLD).await;
        }
    }

    pub async fn stop(&self, deadline: Instant) {
        let running = std::mem::take(&mut *self.running.write().unwrap_or_else(PoisonError::into_inner));
        join_all(running.iter().map(|one| one.runner.stop(deadline))).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(verdicts: &Verdicts, what: u8, ids: &str) {
        verdicts.said(&[&[what], ids.as_bytes()].concat());
    }

    #[tokio::test(start_paused = true)]
    async fn one_call_of_a_suspect_is_measured_and_a_long_one_stays_apart() {
        let verdicts = Verdicts::default();
        assert!(!verdicts.goes("a#0") && verdicts.way("a#0").is_none());
        said(&verdicts, HELD, "a#0\nb#1");
        assert_eq!([verdicts.way("a#0"), verdicts.way("a#0"), verdicts.way("b#1")], [Some(true), None, Some(true)]);
        said(&verdicts, LONG, "a#0");
        said(&verdicts, QUICK, "b#1");
        assert_eq!([verdicts.way("a#0"), verdicts.way("a#0"), verdicts.way("b#1")], [Some(false), Some(false), None]);
        // A quick one is left alone for a while, and a long one is known already.
        said(&verdicts, HELD, "a#0\nb#1");
        assert!(verdicts.goes("a#0") && !verdicts.goes("b#1"));
        tokio::time::advance(AGAIN).await;
        said(&verdicts, HELD, "a#0\nb#1");
        assert_eq!([verdicts.way("a#0"), verdicts.way("b#1")], [Some(false), Some(true)]);
        said(&verdicts, QUICK, "a#0\nb#1");
        assert!(!verdicts.any.load(Relaxed));
    }

    #[tokio::test(start_paused = true)]
    async fn a_measurement_whose_process_has_ended_is_made_again() {
        let verdicts = Verdicts::default();
        said(&verdicts, HELD, "a#0");
        assert_eq!(verdicts.way("a#0"), Some(true));
        tokio::time::advance(10 * HOLD).await;
        assert_eq!([verdicts.way("a#0"), verdicts.way("a#0")], [Some(true), None]);
    }

    #[test]
    fn a_frame_that_says_nothing_known_changes_nothing() {
        let verdicts = Verdicts::default();
        for frame in [&[][..], &[HELD], &[HELD, 0xff], &[9, b'a']] {
            verdicts.said(frame);
        }
        assert!(verdicts.known().is_empty() && !verdicts.goes("a"));
    }
}
