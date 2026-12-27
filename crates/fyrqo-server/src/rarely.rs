//! A future beside one that is woken far more often.

use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::task::{Context, Poll, Wake, Waker};

/// Notes that the work has something to say, and wakes the task that polls it.
struct Said {
    said: AtomicBool,
    task: Waker,
}

impl Wake for Said {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.said.store(true, Ordering::Release);
        self.task.wake_by_ref();
    }
}

/// Polls its work when that was woken, not when something else of its task was. The work is pinned already.
pub(crate) struct Rarely<F> {
    work: F,
    said: Option<Arc<Said>>,
}

impl<F> Rarely<F> {
    pub(crate) fn new(work: F) -> Rarely<F> {
        Rarely { work, said: None }
    }
}

impl<F: Future + Unpin> Future for Rarely<F> {
    type Output = F::Output;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<F::Output> {
        let this = &mut *self;
        let said = match &mut this.said {
            Some(said) if said.task.will_wake(cx.waker()) => {
                if !said.said.load(Ordering::Relaxed) || !said.said.swap(false, Ordering::Acquire) {
                    return Poll::Pending;
                }
                said
            }
            // The first time, or by another task: the work has to know whom to wake.
            said => said.insert(Arc::new(Said { said: AtomicBool::new(false), task: cx.waker().clone() })),
        };
        Pin::new(&mut this.work).poll(&mut Context::from_waker(&Waker::from(said.clone())))
    }
}

#[cfg(test)]
mod tests {
    use super::Rarely;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    #[tokio::test(start_paused = true)]
    async fn it_is_polled_when_its_own_work_is_woken_and_not_otherwise() {
        let polls = Arc::new(AtomicUsize::new(0));
        let (count, gate) = (polls.clone(), Arc::new(tokio::sync::Notify::new()));
        let opened = gate.clone();
        let mut open = Box::pin(async move { opened.notified().await });
        let work = std::future::poll_fn(move |cx| {
            count.fetch_add(1, Ordering::Relaxed);
            open.as_mut().poll(cx)
        });
        let mut rare = Rarely::new(work);
        for _ in 0..50 {
            tokio::select! {
                biased;
                () = &mut rare => unreachable!("nobody opened it"),
                () = tokio::time::sleep(Duration::from_millis(1)) => {}
            }
        }
        assert_eq!(polls.load(Ordering::Relaxed), 1);
        gate.notify_one();
        rare.await;
        assert_eq!(polls.load(Ordering::Relaxed), 2);
    }

    #[tokio::test]
    async fn a_task_that_goes_on_with_it_is_woken() {
        let gate = Arc::new(tokio::sync::Notify::new());
        let opened = gate.clone();
        let mut rare = Rarely::new(Box::pin(async move { opened.notified().await }));
        // Polled here first, by another task after.
        assert!(futures_util::poll!(&mut rare).is_pending());
        let waiting = tokio::spawn(rare);
        tokio::task::yield_now().await;
        gate.notify_one();
        assert!(tokio::time::timeout(Duration::from_secs(5), waiting).await.is_ok());
    }
}
