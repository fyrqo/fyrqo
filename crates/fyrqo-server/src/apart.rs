//! Work that holds its thread for long, such as a function of another language that computes (RFC 0046): on threads of its
//! own, so that the ones of the requests go on, and only as much at once as the server has processors for.

use std::sync::Arc;
use std::sync::OnceLock;
use tokio::sync::Semaphore;

/// The places for such work, in the whole server.
#[derive(Default)]
pub(crate) struct Apart {
    places: OnceLock<Arc<Semaphore>>,
    /// The share of the processors that the server leaves free (`server.reserve`).
    reserve: Option<f64>,
}

impl Apart {
    pub fn new(reserve: Option<f64>) -> Apart {
        Apart { reserve, ..Apart::default() }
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
    use std::time::Duration;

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
