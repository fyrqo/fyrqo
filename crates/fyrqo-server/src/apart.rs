//! Work that holds its thread for long, such as a function of another language that computes (RFC 0046): on threads of its
//! own, so that the ones of the requests go on, and only as much at once as the server has processors for.

use fyrqo::defaults as d;
use std::sync::Arc;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::sync::Semaphore;

/// The places for such work, in the whole server.
#[derive(Default)]
pub(crate) struct Apart {
    places: OnceLock<(Arc<Semaphore>, usize)>,
    /// The share of the processors that the server leaves free (`server.reserve`).
    reserve: Option<f64>,
    waiting: AtomicUsize,
}

/// One that waits, until it has a place or its request is gone.
struct Waits<'a>(&'a AtomicUsize);

impl Drop for Waits<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

impl Apart {
    pub fn new(reserve: Option<f64>) -> Apart {
        Apart { reserve, ..Apart::default() }
    }

    /// Runs `work` once it has a place. `Err`: how many places there are, when too many wait already.
    pub async fn run(&self, most: Option<usize>, work: Box<dyn FnOnce() + Send>) -> Result<(), usize> {
        let (places, size) = self.places.get_or_init(|| {
            let size = most.unwrap_or_else(|| crate::capacity::unreserved(self.reserve)).max(1);
            (Arc::new(Semaphore::new(size)), size)
        });
        let place = if let Ok(place) = places.clone().try_acquire_owned() {
            place
        } else {
            let waits = Waits(&self.waiting);
            if self.waiting.fetch_add(1, Ordering::Relaxed) as u64 >= d::DUORYN_QUEUE {
                return Err(*size);
            }
            let place = places.clone().acquire_owned().await.map_err(|_| *size)?;
            drop(waits);
            place
        };
        // The place goes with the work: a visitor who leaves does not make room for one more.
        tokio::task::spawn_blocking(move || {
            work();
            drop(place);
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn only_so_much_runs_at_once_and_the_rest_waits() {
        let apart = Arc::new(Apart::default());
        let (now, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let all = (0..12).map(|_| {
            let (apart, now, most) = (apart.clone(), now.clone(), most.clone());
            tokio::spawn(async move {
                let (to, done) = tokio::sync::oneshot::channel();
                let work = move || {
                    most.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(5));
                    now.fetch_sub(1, Ordering::SeqCst);
                    let _ = to.send(());
                };
                apart.run(Some(3), Box::new(work)).await.unwrap();
                done.await.unwrap();
            })
        });
        for one in all.collect::<Vec<_>>() {
            one.await.unwrap();
        }
        assert_eq!(most.load(Ordering::SeqCst), 3);
        assert_eq!(apart.waiting.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn too_many_that_wait_are_told_so() {
        let apart = Arc::new(Apart::default());
        let (go, wait) = std::sync::mpsc::channel::<()>();
        apart.run(Some(1), Box::new(move || wait.recv().unwrap())).await.unwrap();
        let waiting: Vec<_> = (0..d::DUORYN_QUEUE)
            .map(|_| {
                let apart = apart.clone();
                tokio::spawn(async move { apart.run(Some(1), Box::new(|| {})).await })
            })
            .collect();
        while (apart.waiting.load(Ordering::SeqCst) as u64) < d::DUORYN_QUEUE {
            tokio::task::yield_now().await;
        }
        assert_eq!(apart.run(Some(1), Box::new(|| {})).await, Err(1));
        // One whose request is gone makes room.
        waiting[7].abort();
        while (apart.waiting.load(Ordering::SeqCst) as u64) == d::DUORYN_QUEUE {
            tokio::task::yield_now().await;
        }
        go.send(()).unwrap();
        for (i, one) in waiting.into_iter().enumerate() {
            assert!(i == 7 || one.await.unwrap().is_ok());
        }
    }
}
