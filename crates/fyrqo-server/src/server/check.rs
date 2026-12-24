//! A question about the app that many may ask at once: whether it is ready, how many jobs wait. It is asked once for
//! all of them, and nobody waits for its answer for long. `Check` in `fyrqo/serve` does the same.

use futures_util::FutureExt;
use futures_util::future::{BoxFuture, Shared};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

/// Hears when a check begins to fail, with the reason, and when it works again (`None`).
type Changed = Arc<dyn Fn(Option<&str>) + Send + Sync>;

pub(crate) struct Check<T: Clone + Send + Sync + 'static> {
    /// What an answer may take. One that takes longer is given up.
    limit: Duration,
    asking: Mutex<Option<Shared<BoxFuture<'static, Option<T>>>>>,
    fails: Arc<AtomicBool>,
    changed: Changed,
    over: CancellationToken,
}

impl<T: Clone + Send + Sync + 'static> Check<T> {
    pub(crate) fn new(limit: Duration, changed: impl Fn(Option<&str>) + Send + Sync + 'static) -> Check<T> {
        Check {
            limit,
            asking: Mutex::new(None),
            fails: Arc::default(),
            changed: Arc::new(changed),
            over: CancellationToken::new(),
        }
    }

    /// The answer of `ask`, or of the asking that is at work. `None` when it failed, does not come in time, or
    /// [`Check::end`] was called.
    pub(crate) async fn answer<F>(&self, ask: impl FnOnce() -> F) -> Option<T>
    where
        F: Future<Output = Result<T, String>> + Send + 'static,
    {
        if self.over.is_cancelled() {
            return None;
        }
        let answer = {
            let mut asking = self.asking.lock().unwrap_or_else(PoisonError::into_inner);
            match asking.as_ref().filter(|asking| asking.peek().is_none()) {
                Some(asking) => asking.clone(),
                None => asking.insert(self.begin(ask())).clone(),
            }
        };
        answer.await
    }

    /// In a task of its own: a probe that leaves ends it for nobody else.
    fn begin<F>(&self, asked: F) -> Shared<BoxFuture<'static, Option<T>>>
    where
        F: Future<Output = Result<T, String>> + Send + 'static,
    {
        let (limit, fails, changed, over) = (self.limit, self.fails.clone(), self.changed.clone(), self.over.clone());
        let task = tokio::spawn(async move {
            let answer = tokio::select! {
                () = over.cancelled() => return None,
                answer = tokio::time::timeout(limit, asked) => {
                    answer.unwrap_or_else(|_| Err(format!("no answer in {} ms", limit.as_millis())))
                }
            };
            if fails.swap(answer.is_err(), Ordering::SeqCst) != answer.is_err() {
                changed(answer.as_ref().err().map(String::as_str));
            }
            answer.ok()
        });
        task.map(|ended| ended.ok().flatten()).boxed().shared()
    }

    /// Nobody waits any more, and nothing is asked: the server stops.
    pub(crate) fn end(&self) {
        self.over.cancel();
    }
}
