//! What an app runs before it answers: `init` in `src/hooks.ts`, and `onStart` of the plugins and hooks.

use crate::BoxFuture;
use crate::cache::locked;
use crate::platform::{Joint, Platform, outside};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

/// How a run went; `Err` has the message.
pub(super) type Outcome = std::result::Result<(), String>;

/// One run for every call. How it went stays.
#[derive(Clone, Default)]
pub(super) struct Starting {
    run: Arc<Mutex<Option<Joint<Outcome>>>>,
    /// It has worked, once and for all: requests ask no more.
    done: Arc<AtomicBool>,
}

impl Starting {
    /// The run there is, or the one this call begins; and whether it did.
    fn join(
        &self,
        platform: Option<&Arc<dyn Platform>>,
        start: &impl Fn() -> BoxFuture<'static, Outcome>,
    ) -> (Joint<Outcome>, bool) {
        let mut run = locked(&self.run);
        if let Some(run) = run.as_ref().filter(|run| !platform.is_some_and(|p| run.lost(&**p))) {
            return (run.clone(), false);
        }
        let (start, done) = (start(), self.done.clone());
        let work: BoxFuture<'static, Outcome> =
            Box::pin(async move { start.await.inspect(|()| done.store(true, Ordering::Release)) });
        (run.insert(Joint::new(platform.cloned(), outside(work))).clone(), true)
    }

    /// How the start goes. The run is there once this returns: with what the first caller gives it.
    pub fn run<F>(&self, platform: Option<Arc<dyn Platform>>, start: F) -> impl Future<Output = Outcome> + use<F>
    where
        F: Fn() -> BoxFuture<'static, Outcome>,
    {
        let (this, mut joined) = (self.clone(), self.join(platform.as_ref(), &start));
        async move {
            loop {
                let (run, first) = joined;
                let outcome = match &platform {
                    Some(platform) => run.wait(&**platform, first).await,
                    None => run.work().await,
                };
                if this.done.load(Ordering::Acquire) {
                    return Ok(());
                }
                if let Some(outcome) = outcome {
                    return outcome;
                }
                joined = this.join(platform.as_ref(), &start);
            }
        }
    }

    /// For a request, on hosts that never start the app themselves (Workers, tests): whether the start worked.
    pub async fn before(&self, platform: &Arc<dyn Platform>, start: impl Fn() -> BoxFuture<'static, Outcome>) -> bool {
        self.done.load(Ordering::Acquire) || self.run(Some(platform.clone()), start).await.is_ok()
    }
}
