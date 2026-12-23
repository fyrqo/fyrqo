//! What several requests wait for: a run that one of them began (`init`, a page's render for the cache), or their turn
//! to write.

use super::{Platform, Scoped};
use crate::cache::locked;
use crate::defaults as d;
use crate::{BoxFuture, MaybeSend};
use futures_util::future::{FutureExt, Shared, poll_fn};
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

/// One run that the requests which need it share: the first begins it, all get what it gives.
#[derive(Clone)]
pub(crate) struct Joint<T: Clone> {
    /// Gives `None` when others had given it up before it was done.
    run: Shared<BoxFuture<'static, Option<T>>>,
    /// When the request that works on it last did so (ms); `None` once nobody does. It is `None` during each step too,
    /// which others can see only when a panic ended the step.
    sign: Arc<Mutex<Option<f64>>>,
}

impl<T: Clone + MaybeSend + 'static> Joint<T> {
    /// `platform`: the host it runs on. While the work waits for something, a timer of that host keeps its sign fresh.
    pub fn new(platform: Option<Arc<dyn Platform>>, mut work: Scoped<BoxFuture<'static, T>>) -> Self {
        // Elsewhere all wait for the run itself, and nobody looks at its sign.
        let platform = platform.filter(|p| p.io_per_request());
        let now = |p: &Option<Arc<dyn Platform>>| p.as_ref().map_or(f64::INFINITY, |p| p.now_ms());
        let sign = Arc::new(Mutex::new(Some(now(&platform))));
        let (mine, mut timer) = (sign.clone(), None);
        let run = poll_fn(move |cx| {
            // No timer during the step: after a panic it would wake a task that can't go on.
            drop(timer.take());
            if locked(&mine).take().is_none() {
                return Poll::Ready(None);
            }
            let made = work.poll_unpin(cx);
            *locked(&mine) = Some(now(&platform));
            if made.is_pending()
                && let Some(platform) = &platform
            {
                let mut next = platform.sleep(d::SHARED_RUN_SILENCE / 3);
                if next.poll_unpin(cx).is_ready() {
                    cx.waker().wake_by_ref();
                }
                timer = Some(next);
            }
            made.map(Some)
        });
        let run: BoxFuture<'static, Option<T>> = Box::pin(run);
        Joint { run: run.shared(), sign }
    }

    /// The run itself: whoever awaits it works on it.
    pub fn work(&self) -> Shared<BoxFuture<'static, Option<T>>> {
        self.run.clone()
    }

    /// Whether nobody works on it any more, on a host that ends a request's work with the request.
    pub fn lost(&self, platform: &dyn Platform) -> bool {
        platform.io_per_request() && locked(&self.sign).is_none()
    }

    /// Whether, on such a host, the request that began it has worked on it lately.
    #[allow(clippy::cast_precision_loss)]
    pub fn goes_on(&self, platform: &dyn Platform) -> bool {
        platform.io_per_request()
            && locked(&self.sign).is_some_and(|at| platform.now_ms() - at < d::SHARED_RUN_SILENCE as f64)
    }

    /// What it gives, however long it takes, or `None` once it is lost. `first`: this request began it.
    pub async fn wait(&self, platform: &dyn Platform, first: bool) -> Option<T> {
        if first || !platform.io_per_request() {
            return self.work().await;
        }
        let mut silent = 0;
        look_for(platform, RUN_PAUSE, || {
            if self.lost(platform) {
                return Some(None);
            }
            if let Some(made) = self.run.peek() {
                return Some(made.clone());
            }
            silent = if self.goes_on(platform) { 0 } else { silent + 1 };
            (silent == SILENT_LOOKS).then(|| {
                // Should its request wake once more, it goes no further: there are never two runs at work.
                *locked(&self.sign) = None;
                None
            })
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::outside;

    /// A host whose requests can't wait for one another.
    struct Alone;

    impl Platform for Alone {
        fn env(&self, _name: &str) -> Option<String> {
            None
        }
        fn wait_until(&self, _task: BoxFuture<'static, ()>) {}
        fn io_per_request(&self) -> bool {
            true
        }
        fn now_ms(&self) -> f64 {
            0.0
        }
        fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
            Box::pin(std::future::pending())
        }
    }

    #[test]
    fn a_step_that_never_ended_leaves_the_run_lost_at_once() {
        let run = Joint::new(Some(Arc::new(Alone)), outside(Box::pin(async { "done" }) as BoxFuture<'static, _>));
        assert_eq!(run.wait(&Alone, false).now_or_never(), None);
        // What a panic leaves on Wasm: the step began, and nothing ends it.
        locked(&run.sign).take();
        assert_eq!(run.wait(&Alone, false).now_or_never(), Some(None));
        assert!(run.lost(&Alone));
    }
}
