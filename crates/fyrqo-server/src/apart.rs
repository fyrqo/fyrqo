//! Work that holds its thread for long, such as a function of another language that computes (RFC 0046): on threads of its
//! own, so that the ones of the requests go on, and only as much at once as the server has processors for.

use crate::clocks::Clocks;
use crate::places::Places;
use fyrqo::defaults as d;
use fyrqo::{BoxFuture, platform::Place};
use std::sync::atomic::AtomicU32;
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::Semaphore;

/// The places for such work, in the whole server.
#[derive(Default)]
pub(crate) struct Apart {
    places: OnceLock<Arc<Semaphore>>,
    /// Those for the app's routes.
    routes: OnceLock<Arc<Places>>,
    /// What the threads that compute for long use.
    pub clocks: Clocks,
    /// The share of the processors that the server leaves free (`server.reserve`).
    reserve: Option<f64>,
    /// `server.queueTime`.
    patience: Duration,
}

impl Apart {
    pub fn new(options: &crate::options::ServeOptions) -> Apart {
        let patience = Duration::from_millis(options.queue_time.unwrap_or(d::SERVER_QUEUE_TIME));
        Apart { reserve: options.reserve, patience, ..Apart::default() }
    }

    /// How many processors the server's reserve leaves.
    pub fn most(&self) -> usize {
        crate::capacity::unreserved(self.reserve)
    }

    fn routes(&self) -> &Arc<Places> {
        self.routes.get_or_init(|| Places::new(self.most()))
    }

    /// So many routes may compute from now on.
    pub fn room(&self, most: usize) {
        self.routes().resize(most);
    }

    /// A place for a route that computes. After `server.queueTime` it goes on without one: those that have them may never
    /// end.
    pub fn place(&self, route: &AtomicU32) -> BoxFuture<'static, Place> {
        let asked = self.routes().ask(std::ptr::from_ref(route) as usize);
        let patience = self.patience;
        Box::pin(async move {
            match asked {
                Ok(place) => Box::new(place) as Place,
                Err(given) => Box::new(tokio::time::timeout(patience, given).await),
            }
        })
    }

    /// Runs `work` once it has a place. As many wait as there are requests.
    pub async fn run(&self, most: Option<usize>, work: Box<dyn FnOnce() + Send>) {
        let places = self.places.get_or_init(|| {
            let size = most.unwrap_or_else(|| crate::capacity::unreserved(self.reserve)).max(1);
            Arc::new(Semaphore::new(size))
        });
        // `None`: nobody closes it.
        let place = places.clone().acquire_owned().await.ok();
        // The place goes with the work: a visitor who leaves does not make room for one more.
        tokio::task::spawn_blocking(move || {
            work();
            drop(place);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn only_so_much_runs_at_once_and_the_rest_waits() {
        let apart = Arc::new(Apart::default());
        let (now, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let all = (0..3000).map(|_| {
            let (apart, now, most) = (apart.clone(), now.clone(), most.clone());
            tokio::spawn(async move {
                let (to, done) = tokio::sync::oneshot::channel();
                let work = move || {
                    most.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_micros(50));
                    now.fetch_sub(1, Ordering::SeqCst);
                    let _ = to.send(());
                };
                apart.run(Some(3), Box::new(work)).await;
                done.await.unwrap();
            })
        });
        for one in all.collect::<Vec<_>>() {
            one.await.unwrap();
        }
        assert_eq!(most.load(Ordering::SeqCst), 3);
    }
}
