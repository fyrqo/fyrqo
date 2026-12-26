//! What every request takes along, near the processor that answers it.
//!
//! A shared `Arc` has one counter, and each request that takes and drops one writes to it. Two processors that do so at
//! once wait for each other's memory: with a dozen such handles per request, a server on many processors spends its time
//! there. So the handles are one `Arc`, and there is a copy of it for each processor.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

/// Copies of a value, one for each processor. The value is made of handles: a copy shares what they lead to.
pub struct Near<T>(Box<[Arc<T>]>);

/// More processors than this share the copies.
const MOST: usize = 64;

thread_local! {
    static PLACE: usize = {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        NEXT.fetch_add(1, Relaxed)
    };
}

impl<T: Clone> Near<T> {
    pub fn new(value: T) -> Near<T> {
        let copies = std::thread::available_parallelism().map_or(1, usize::from).clamp(1, MOST);
        let mut all: Vec<Arc<T>> = (1..copies).map(|_| Arc::new(value.clone())).collect();
        all.push(Arc::new(value));
        Near(all.into())
    }
}

impl<T> Near<T> {
    /// The copy of this thread.
    pub fn get(&self) -> &Arc<T> {
        &self.0[PLACE.with(|place| *place) % self.0.len()]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_thread_has_its_copy_and_all_lead_to_the_same() {
        let near = Near::new(Arc::new(5));
        let here = near.get().clone();
        assert!(Arc::ptr_eq(&here, near.get()));
        std::thread::scope(|threads| {
            for _ in 0..100 {
                threads.spawn(|| assert!(Arc::ptr_eq(near.get().as_ref(), here.as_ref())));
            }
        });
    }
}
