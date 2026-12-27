//! What every request takes along, near the processor that answers it.
//!
//! A shared `Arc` has one counter, and each request that takes and drops one writes to it. Two processors that do so at
//! once wait for each other's memory: with a dozen such handles per request, a server on many processors spends its time
//! there. So the handles are one `Arc`, and there is a copy of it for each processor.

use std::hash::{BuildHasher, Hasher};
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

/// The number of this thread, in the order in which threads asked for it.
#[doc(hidden)]
pub fn place() -> usize {
    PLACE.with(|place| *place)
}

/// How many copies give each of a server's threads its own: twice as many as processors, since other threads have
/// numbers in between.
#[doc(hidden)]
pub fn copies() -> usize {
    std::thread::available_parallelism().map_or(1, |all| all.get() * 2).clamp(1, MOST)
}

impl<T: Clone> Near<T> {
    pub fn new(value: T) -> Near<T> {
        Near(std::iter::repeat_n(value, copies()).map(Arc::new).collect())
    }
}

impl<T> Near<T> {
    /// The copy of this thread.
    pub fn get(&self) -> &Arc<T> {
        &self.0[place() % self.0.len()]
    }
}

/// Hashes the keys of a map that is filled once with what the app says: nobody else can choose them to be alike.
#[derive(Clone, Copy, Default)]
pub(crate) struct Quick(u64);

impl BuildHasher for Quick {
    type Hasher = Quick;
    fn build_hasher(&self) -> Quick {
        *self
    }
}

impl Hasher for Quick {
    fn write(&mut self, bytes: &[u8]) {
        let mix = |hash: u64, word: u64| (hash.rotate_left(5) ^ word).wrapping_mul(0x517c_c1b7_2722_0a95);
        let (words, rest) = bytes.as_chunks::<8>();
        self.0 = words.iter().fold(self.0, |hash, word| mix(hash, u64::from_le_bytes(*word)));
        let last = rest.iter().fold(rest.len() as u64, |word, byte| word << 8 | u64::from(*byte));
        self.0 = mix(self.0, last);
    }
    fn finish(&self) -> u64 {
        // The map goes by the upper and by the lower bits.
        self.0 ^ self.0 >> 32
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
