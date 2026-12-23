//! What several requests wait for: a run that one of them began (`init`, a page's render for the cache, a request with
//! an `Idempotency-Key`, a frame of a channel), or their turn to write. The TypeScript side is
//! `packages/fyrqo/src/config/shared-run.ts`.

use super::{Platform, Scoped};
use crate::cache::locked;
use crate::defaults as d;
use crate::{BoxFuture, MaybeSend};
use futures_util::future::{Either, FutureExt, Shared, poll_fn, select};
use std::sync::{Arc, Mutex};
use std::task::Poll;

/// The longest pause (ms) between two looks for a turn: with a longer one, those who came later would take it first.
pub(crate) const TURN_PAUSE: u64 = 25;
/// The longest pause between two looks at a run: each look costs its request some of its CPU time.
const RUN_PAUSE: u64 = 250;
/// How many looks in a row find a run silent before it counts as lost. One thread runs all requests: when it was busy
/// for long, everyone's timers are due at once, and who only looks may wake before who works.
const SILENT_LOOKS: u32 = 4;

/// Looks until there is something. The request's own timer wakes it each time, never what another one's I/O ends. The
/// pauses grow with the wait, to a tenth of it, and to `longest` (ms).
pub(crate) async fn look_for<T>(platform: &dyn Platform, longest: u64, mut look: impl FnMut() -> Option<T>) -> T {
    let (mut pause, mut waited) = (1, 0);
    loop {
        if let Some(found) = look() {
            return found;
        }
        platform.sleep(pause).await;
        waited += pause;
        pause = (pause * 2).min(TURN_PAUSE.max(waited / 10)).min(longest);
    }
}

/// The last sign of whoever does a run.
#[derive(Clone, Copy)]
enum Sign {
    /// It waits for something since then (ms).
    Waits(f64),
    /// A step of it began then. Another request finds this only when a panic ended the step; what the step itself calls
    /// does too, and there the clock still says the same.
    Steps(f64),
    /// Nobody works on it.
    Ended,
}

/// Whether somebody works on a run, on a host that ends a request's work with the request. Elsewhere its sign is always
/// fresh: a run ends with whoever works on it.
#[derive(Clone)]
pub(crate) struct Life(Arc<Mutex<Sign>>);

/// Ends the run of a request that drops it.
struct Kept(Life);

impl Drop for Kept {
    fn drop(&mut self) {
        self.0.end();
    }
}

fn time(platform: Option<&dyn Platform>) -> f64 {
    platform.filter(|p| p.io_per_request()).map_or(f64::INFINITY, Platform::now_ms)
}

impl Life {
    /// Of a run that begins now.
    pub fn new(platform: Option<&dyn Platform>) -> Self {
        Life(Arc::new(Mutex::new(Sign::Waits(time(platform)))))
    }

    /// Gives what `work` gives, the run whose life this is, or `None` when others had given it up before it was done.
    /// While it waits for something, a timer of `platform` keeps its sign fresh.
    pub fn keep<W: Future + Unpin>(
        &self,
        platform: Option<Arc<dyn Platform>>,
        mut work: W,
    ) -> impl Future<Output = Option<W::Output>> + use<W> {
        let (mine, mut timer) = (Kept(self.clone()), None);
        poll_fn(move |cx| {
            // No timer during the step: after a panic it would wake a task that can't go on.
            drop(timer.take());
            {
                let mut sign = locked(&mine.0.0);
                let Sign::Waits(_) = *sign else { return Poll::Ready(None) };
                *sign = Sign::Steps(time(platform.as_deref()));
            }
            let made = work.poll_unpin(cx);
            *locked(&mine.0.0) = Sign::Waits(time(platform.as_deref()));
            if made.is_pending()
                && let Some(platform) = platform.as_ref().filter(|p| p.io_per_request())
            {
                let mut next = platform.sleep(d::SHARED_RUN_SILENCE / 3);
                if next.poll_unpin(cx).is_ready() {
                    cx.waker().wake_by_ref();
                }
                timer = Some(next);
            }
            made.map(Some)
        })
    }

    /// Nobody works on it from here on.
    pub fn end(&self) {
        *locked(&self.0) = Sign::Ended;
    }

    pub fn ended(&self) -> bool {
        matches!(*locked(&self.0), Sign::Ended)
    }

    fn lost(&self, platform: &dyn Platform) -> bool {
        match *locked(&self.0) {
            Sign::Waits(_) => false,
            Sign::Steps(at) => platform.now_ms() > at,
            Sign::Ended => true,
        }
    }

    /// Whether somebody has worked on it in the last `within` ms.
    #[allow(clippy::cast_precision_loss)]
    pub fn seen(&self, platform: &dyn Platform, within: u64) -> bool {
        match *locked(&self.0) {
            Sign::Waits(at) => platform.now_ms() - at < within as f64,
            Sign::Steps(at) => platform.now_ms() <= at,
            Sign::Ended => false,
        }
    }

    /// One look: whether somebody works on it, or `None` when only another look will tell. `silent`: how many looks in a
    /// row found no sign.
    fn look(&self, platform: &dyn Platform, silent: &mut u32) -> Option<bool> {
        *silent = if self.seen(platform, d::SHARED_RUN_SILENCE) { 0 } else { *silent + 1 };
        if *silent == SILENT_LOOKS {
            // Should its request wake once more, it goes no further: there are never two runs at work.
            self.end();
        }
        if self.lost(platform) { Some(false) } else { (*silent == 0).then_some(true) }
    }

    /// Whether somebody still works on it.
    pub async fn goes_on(&self, platform: &dyn Platform) -> bool {
        let mut silent = 0;
        look_for(platform, RUN_PAUSE, || self.look(platform, &mut silent)).await
    }

    /// Waits until nobody works on it any more.
    pub async fn over(&self, platform: &dyn Platform) {
        self.over_before(platform, || false).await;
    }

    /// The same, or until there is `enough`: whether it was over before.
    pub async fn over_before(&self, platform: &dyn Platform, enough: impl Fn() -> bool) -> bool {
        let mut silent = 0;
        look_for(platform, RUN_PAUSE, || {
            if enough() {
                return Some(false);
            }
            (self.look(platform, &mut silent) == Some(false)).then_some(true)
        })
        .await
    }
}

/// One run that the requests which need it share: the first begins it, all get what it gives.
#[derive(Clone)]
pub(crate) struct Joint<T: Clone> {
    /// Gives `None` when others had given it up before it was done.
    run: Shared<BoxFuture<'static, Option<T>>>,
    life: Life,
    /// Until when others wait for it (ms).
    until: f64,
}

impl<T: Clone + MaybeSend + 'static> Joint<T> {
    /// `platform`: the host it runs on.
    pub fn new(platform: Option<Arc<dyn Platform>>, work: Scoped<BoxFuture<'static, T>>) -> Self {
        let life = Life::new(platform.as_deref());
        let run: BoxFuture<'static, Option<T>> = Box::pin(life.keep(platform, work));
        Joint { run: run.shared(), life, until: f64::INFINITY }
    }

    /// Others wait for it for `longest` ms from now at most.
    #[allow(clippy::cast_precision_loss)]
    pub fn within(self, platform: &dyn Platform, longest: u64) -> Self {
        Joint { until: platform.now_ms() + longest as f64, ..self }
    }

    /// The run itself: whoever awaits it works on it.
    pub fn work(&self) -> Shared<BoxFuture<'static, Option<T>>> {
        self.run.clone()
    }

    /// Whether nobody should wait for it: it is lost, or takes too long.
    pub fn over(&self, platform: &dyn Platform) -> bool {
        self.run.peek().is_none() && (self.life.lost(platform) || platform.now_ms() >= self.until)
    }

    /// Whether the request that began it has worked on it lately, on a host where that request alone ends it.
    pub fn goes_on(&self, platform: &dyn Platform) -> bool {
        platform.io_per_request() && self.life.seen(platform, d::SHARED_RUN_SILENCE)
    }

    /// What it gives, or `None` once it is lost or takes too long. `first`: this request began it, and does the work
    /// however long it takes.
    pub async fn wait(&self, platform: &dyn Platform, first: bool) -> Option<T> {
        if first || (!platform.io_per_request() && self.until == f64::INFINITY) {
            return self.work().await;
        }
        if !platform.io_per_request() {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let late = platform.sleep((self.until - platform.now_ms()).max(0.0).ceil() as u64);
            return match select(self.work(), late).await {
                Either::Left((made, _)) => made,
                Either::Right(_) => None,
            };
        }
        let mut silent = 0;
        look_for(platform, RUN_PAUSE, || {
            if let Some(made) = self.run.peek() {
                return Some(made.clone());
            }
            self.life.look(platform, &mut silent);
            self.over(platform).then_some(None)
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::outside;

    /// A host whose requests can't wait for one another, at a time (ms).
    struct Alone(f64);

    impl Platform for Alone {
        fn env(&self, _name: &str) -> Option<String> {
            None
        }
        fn wait_until(&self, _task: BoxFuture<'static, ()>) {}
        fn io_per_request(&self) -> bool {
            true
        }
        fn now_ms(&self) -> f64 {
            self.0
        }
        fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
            Box::pin(std::future::pending())
        }
    }

    #[test]
    fn a_step_that_never_ended_leaves_the_run_lost_at_once() {
        let run = Joint::new(Some(Arc::new(Alone(5.0))), outside(Box::pin(async { "done" }) as BoxFuture<'static, _>));
        assert_eq!(run.wait(&Alone(5.0), false).now_or_never(), None);
        // What a panic leaves on Wasm: the step began, and nothing ends it.
        *locked(&run.life.0) = Sign::Steps(5.0);
        // What the step itself calls finds it at work.
        assert!(!run.over(&Alone(5.0)));
        assert_eq!(run.life.goes_on(&Alone(5.0)).now_or_never(), Some(true));
        assert_eq!(run.wait(&Alone(6.0), false).now_or_never(), Some(None));
        assert!(run.over(&Alone(6.0)));
        assert_eq!(run.life.goes_on(&Alone(6.0)).now_or_never(), Some(false));
    }

    #[test]
    fn a_run_whose_request_drops_it_is_over_and_one_that_is_done_is_not() {
        let host = || -> Option<Arc<dyn Platform>> { Some(Arc::new(Alone(0.0))) };
        let life = Life::new(host().as_deref());
        drop(life.keep(host(), std::future::pending::<()>()));
        assert_eq!(life.over(&Alone(0.0)).now_or_never(), Some(()));
        let run = Joint::new(host(), outside(Box::pin(async { "done" }) as BoxFuture<'static, _>));
        assert_eq!(run.wait(&Alone(0.0), true).now_or_never(), Some(Some("done")));
        assert!(!run.over(&Alone(0.0)));
    }
}
