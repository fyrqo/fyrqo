//! A route that computes for long. It leaves its thread to the other requests meanwhile, and only so many run at once as
//! the host has processors for: more of them would only take the processors from each other, and from the short requests
//! (RFC 0026).

use crate::BoxFuture;
use crate::platform::{Place, Platform};
use std::future::Future;
use std::pin::pin;
use std::sync::Arc;
use std::sync::atomic::AtomicU32;
use std::task::{Poll, ready};

/// What the server knows of a route.
#[derive(Default)]
pub(super) struct Long {
    /// For the host: how long it usually computes until it waits for something, or is done.
    first: AtomicU32,
    /// And after that. What only asks for the data would else stand behind all that compute with theirs.
    later: AtomicU32,
}

impl Long {
    /// The route's `work`. It needs a place while it computes, not while it waits for something else.
    pub async fn run<T>(&self, platform: &Arc<dyn Platform>, work: impl Future<Output = T>) -> T {
        let mut work = pin!(work);
        let mut asked: Option<BoxFuture<'static, Place>> = None;
        let (mut usual, mut longest) = (&self.first, 0);
        std::future::poll_fn(|cx| {
            let first = std::ptr::eq(usual, &raw const self.first);
            if asked.is_none() {
                asked = platform.place(usual);
            }
            let place = match &mut asked {
                Some(place) => Some(ready!(place.as_mut().poll(cx))),
                None => None,
            };
            asked = None;
            let mut out = Poll::Pending;
            platform.compute(usual, &mut longest, &mut || {
                out = work.as_mut().poll(cx);
                first || out.is_ready()
            });
            if first {
                (usual, longest) = (&self.later, 0);
            }
            drop(place);
            out
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::future::{join, pending};
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicBool, Ordering::SeqCst};

    /// A host on which each route is long, with one place.
    #[derive(Default)]
    struct Full(Arc<AtomicBool>, Mutex<u32>);

    struct Taken(Arc<AtomicBool>);

    impl Drop for Taken {
        fn drop(&mut self) {
            assert!(self.0.swap(false, SeqCst));
        }
    }

    impl Platform for Full {
        fn env(&self, _: &str) -> Option<String> {
            None
        }
        fn wait_until(&self, _: BoxFuture<'static, ()>) {}
        fn now_ms(&self) -> f64 {
            0.0
        }
        fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
            Box::pin(pending())
        }
        fn compute(&self, _: &AtomicU32, _: &mut u32, call: &mut dyn FnMut() -> bool) {
            assert!(self.0.load(SeqCst), "it has a place");
            *self.1.lock().unwrap() += 1;
            call();
        }
        fn place(&self, _: &AtomicU32) -> Option<BoxFuture<'static, Place>> {
            let taken = self.0.clone();
            Some(Box::pin(std::future::poll_fn(move |cx| {
                cx.waker().wake_by_ref();
                if taken.swap(true, SeqCst) {
                    Poll::Pending
                } else {
                    Poll::Ready(Box::new(Taken(taken.clone())) as Place)
                }
            })))
        }
    }

    #[test]
    fn what_comes_before_the_first_wait_is_known_by_itself() {
        /// Notes which number each piece has, and whether it is the last one with it.
        #[derive(Default)]
        struct Notes(Mutex<Vec<(usize, u32, bool)>>);
        impl Platform for Notes {
            fn env(&self, _: &str) -> Option<String> {
                None
            }
            fn wait_until(&self, _: BoxFuture<'static, ()>) {}
            fn now_ms(&self) -> f64 {
                0.0
            }
            fn sleep(&self, _: u64) -> BoxFuture<'static, ()> {
                Box::pin(pending())
            }
            fn compute(&self, usual: &AtomicU32, longest: &mut u32, call: &mut dyn FnMut() -> bool) {
                let before = std::mem::replace(longest, *longest + 1);
                let done = call();
                self.0.lock().unwrap().push((std::ptr::from_ref(usual) as usize, before, done));
            }
        }
        let notes = Arc::new(Notes::default());
        let host: Arc<dyn Platform> = notes.clone();
        let long = Long::default();
        let mut left = 3;
        let waits = std::future::poll_fn(|cx| {
            cx.waker().wake_by_ref();
            left -= 1;
            if left == 0 { Poll::Ready(()) } else { Poll::Pending }
        });
        futures_executor::block_on(long.run(&host, waits));
        futures_executor::block_on(long.run(&host, async {}));
        let (first, later) = (&raw const long.first as usize, &raw const long.later as usize);
        let said = notes.0.lock().unwrap();
        assert_eq!(*said, [(first, 0, true), (later, 0, false), (later, 1, true), (first, 0, true)]);
    }

    #[test]
    fn a_place_is_free_while_the_route_waits_for_something_else() {
        let full = Arc::new(Full::default());
        let host: Arc<dyn Platform> = full.clone();
        let (long, open) = (Long::default(), AtomicBool::new(false));
        let waits = std::future::poll_fn(|cx| {
            cx.waker().wake_by_ref();
            if open.load(SeqCst) { Poll::Ready(1) } else { Poll::Pending }
        });
        let opens = async { open.store(true, SeqCst) };
        assert_eq!(futures_executor::block_on(join(long.run(&host, waits), long.run(&host, opens))).0, 1);
        assert!(!full.0.load(SeqCst) && *full.1.lock().unwrap() >= 3);
    }
}
