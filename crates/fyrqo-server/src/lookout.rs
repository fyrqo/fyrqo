//! Code that computes for long holds up its own request, not those of the other visitors.
//!
//! The worker thread that waits for the network takes the request that comes from there itself. While it computes, nobody
//! looks at the network, and tokio wakes no other worker for that. So a thread beside the workers looks after them
//! ([`begin`]). And a function without `async` hands the place of its worker to another thread when it is slow
//! ([`block`]): one that waits for a file has no use for a processor, and there may be one worker only.

use crate::clocks::Clocks;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};
use std::time::{Duration, Instant};
use tokio::runtime::{Handle, Runtime, RuntimeFlavor};

/// How long a worker may be at one piece of work before another one looks at the network.
const LOOK: Duration = Duration::from_millis(5);
/// Between two looks while no worker does anything.
const REST: Duration = Duration::from_millis(50);

/// Wakes a worker that rests, as long as another one is at one piece of work. It waits for the network then.
pub(crate) fn begin(runtime: &Runtime) {
    let (metrics, handle) = (runtime.metrics(), runtime.handle().clone());
    let workers = metrics.num_workers();
    if workers < 2 {
        return;
    }
    // The runtime drops its tasks when it ends, and this with them.
    let runs = Arc::new(());
    let watched = Arc::downgrade(&runs);
    runtime.spawn(async move {
        let _runs = runs;
        std::future::pending::<()>().await;
    });
    let look = move || {
        let mut counts = vec![0; workers];
        while watched.strong_count() > 0 {
            let (mut rests, mut long, mut quiet) = (false, false, true);
            for (worker, last) in counts.iter_mut().enumerate() {
                // It grows by one each time the worker begins to rest and each time it begins to work: odd at rest.
                let count = metrics.worker_park_unpark_count(worker);
                let (rest, same) = (count % 2 == 1, count == *last);
                rests |= rest;
                long |= same && !rest;
                quiet &= same && rest;
                *last = count;
            }
            if long && rests {
                handle.spawn(async {});
            }
            std::thread::sleep(if quiet { REST } else { LOOK });
        }
    };
    // Without it the server works as well, only not as evenly.
    let _ = std::thread::Builder::new().name("fyrqo-lookout".into()).spawn(look);
}

/// A call that takes this long is slow.
const SLOW: Duration = Duration::from_millis(1);
/// So many calls of a function hand the place over before it counts as quick.
const FIRST_CALLS: u32 = 16;
/// A slow call has as many after it do so as this fits into it. They cost a small part of what it took itself, and one
/// that is quick mostly, as it has most answers in memory, holds up the others once and not each time.
const EACH: Duration = Duration::from_micros(50);

/// Runs `call`, a function without `async`. Another thread takes the worker's place meanwhile, for its other requests.
/// That costs some microseconds, more than most functions take, so one that always is quick runs without. `calls`: 0 for
/// a new function, then one more than the calls that still hand the place over.
pub(crate) fn block(calls: &AtomicU32, call: &mut dyn FnMut()) {
    let before = calls.load(Relaxed);
    let left = if before == 0 { FIRST_CALLS } else { before - 1 };
    let started = Instant::now();
    if left > 0 && has_others() {
        tokio::task::block_in_place(call);
    } else {
        call();
    }
    let took = started.elapsed();
    if took >= SLOW {
        calls.fetch_max(u32::try_from(took.as_micros() / EACH.as_micros()).unwrap_or(u32::MAX), Relaxed);
    } else if left > 0 {
        // Every worker reads it, so it is written only while it changes. A slow call that ended meanwhile goes first.
        let _ = calls.compare_exchange(before, left, Relaxed, Relaxed);
    }
}

/// Whether another thread can take this one's place.
fn has_others() -> bool {
    Handle::try_current().is_ok_and(|h| h.runtime_flavor() == RuntimeFlavor::MultiThread)
}

/// The usual time of a route that waits for something with its thread more than it computes.
const WAITS: u32 = u32::MAX;

fn micros(time: Duration) -> u32 {
    u32::try_from(time.as_micros()).unwrap_or(WAITS).min(WAITS - 1)
}

/// Whether a route computes for long as a rule: then so many run at once as there are places. A new one may, until its
/// first piece is done.
pub(crate) fn computes(usual: &AtomicU32) -> bool {
    let time = usual.load(Relaxed);
    time == 0 || time > micros(SLOW) && time != WAITS
}

/// Runs a piece of a route's work. `usual`: the microseconds of the longest piece that a request of it computes as a
/// rule, 0 for a new one. `longest`: that of this request until now. `call` says whether it was the last one. Another
/// thread takes the place of a piece of a route that takes long, or that is new, and `clocks` counts what it uses.
///
/// The longest piece says it, not each: a route that waits for its data has quick pieces around the one that computes. It
/// moves the time up by an eighth at once, and down when the request is done. A quick route is measured by the clock,
/// though other threads and programs may have had the processor meanwhile: that leads to `SLOW` at most, where the next
/// piece is measured exactly.
pub(crate) fn compute(usual: &AtomicU32, longest: &mut u32, clocks: &Clocks, call: &mut dyn FnMut() -> bool) {
    let (before, slow) = (usual.load(Relaxed), micros(SLOW));
    let over = (before == 0 || before >= slow) && has_others();
    let (mut took, mut done) = (Duration::ZERO, false);
    // Around the work alone: what it costs to hand the place over and to read the clocks is not the route's.
    let mut timed = || {
        let started = Instant::now();
        done = call();
        took = started.elapsed();
    };
    let exact = if over { tokio::task::block_in_place(|| clocks.count(timed)) } else { call_and(&mut timed) };
    let rests = took > SLOW && exact.is_some_and(|(used, waited)| used + waited < took / 8);
    let time = if rests { WAITS } else { micros(exact.map_or(took, |(used, _)| used)) };
    let more = time > *longest;
    *longest = time.max(*longest);
    // A new route is quick once a whole request was.
    if !done && !(more && time > if before == 0 { slow } else { before }) {
        return;
    }
    let next = match before {
        _ if *longest == WAITS => WAITS,
        0 | WAITS => (*longest).max(1),
        _ if before == slow && exact.is_some() => (*longest).max(1),
        _ if *longest > before => before + before / 8 + 1,
        _ => (before - before / 8).max(1),
    };
    let next = if over || next == WAITS { next } else { next.min(slow) };
    // Every worker reads it: a quick answer of a quick route writes nothing.
    if before == 0 || before.max(*longest) > slow / 4 {
        usual.store(next, Relaxed);
    }
}

/// Without a clock of its own.
fn call_and(call: &mut dyn FnMut()) -> Option<(Duration, Duration)> {
    call();
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A request whose work is one piece.
    fn once(usual: &AtomicU32, clocks: &Clocks, call: &mut dyn FnMut()) {
        compute(usual, &mut 0, clocks, &mut || {
            call();
            true
        });
    }

    /// Calls the function as a request does, each time from a task that has the only worker. Whether the worker did
    /// something else meanwhile.
    async fn beside(quick: &'static AtomicU32, call: fn()) -> bool {
        let request = async move {
            let other = tokio::spawn(async {});
            block(quick, &mut || call());
            other.is_finished()
        };
        tokio::spawn(request).await.unwrap()
    }

    #[test]
    fn a_function_that_is_slow_now_and_then_holds_up_the_others_once() {
        static QUICK: AtomicU32 = AtomicU32::new(0);
        let _quiet = BUSY.blocking_read();
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().unwrap();
        let held = runtime.block_on(async {
            let mut held = Vec::new();
            for _ in 0..4 {
                // It has most of what it is asked for in memory, and reads the rest from a file.
                for _ in 0..100 {
                    beside(&QUICK, || ()).await;
                }
                held.push(!beside(&QUICK, || std::thread::sleep(Duration::from_millis(50))).await);
            }
            held
        });
        assert_eq!(held, [true, false, false, false]);
    }

    /// Those that measure a time hold it together, and the one that keeps all processors busy holds it alone.
    static BUSY: tokio::sync::RwLock<()> = tokio::sync::RwLock::const_new(());

    /// Computes for so long, however many others want the processor. By the clock where the system does not count that.
    fn spin(ms: u64) {
        let (start, begun) = (Instant::now(), crate::clocks::used());
        let took = || crate::clocks::used().zip(begun).map_or_else(|| start.elapsed(), |(now, begun)| now - begun);
        while took() < Duration::from_millis(ms) {
            std::hint::spin_loop();
        }
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn a_route_is_as_slow_as_most_of_its_requests() {
        let _quiet = BUSY.read().await;
        let (clocks, usual) = (Clocks::default(), AtomicU32::new(0));
        tokio::spawn(async move {
            // The first piece alone says what a new route is, and may be interrupted. The next ones correct it.
            for _ in 0..60 {
                once(&usual, &clocks, &mut || ());
            }
            for i in 0..100 {
                once(&usual, &clocks, &mut || {
                    if i % 20 == 0 {
                        spin(3)
                    }
                });
                assert!(!computes(&usual), "{i}: {}", usual.load(Relaxed));
            }
            for _ in 0..60 {
                once(&usual, &clocks, &mut || spin(2));
            }
            assert!(computes(&usual));
            // It has waited often, and hardly computed.
            let new = AtomicU32::new(micros(SLOW));
            once(&new, &clocks, &mut || ());
            assert!(new.load(Relaxed) < 100);
        })
        .await
        .unwrap();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn quick_pieces_around_a_long_one_do_not_make_a_route_quick() {
        let _quiet = BUSY.read().await;
        let (clocks, usual) = (Clocks::default(), AtomicU32::new(0));
        tokio::spawn(async move {
            // It asks for its data, reads it in some pieces, computes and ends.
            for i in 0..40 {
                let mut longest = 0;
                for piece in 0..12 {
                    compute(&usual, &mut longest, &clocks, &mut || {
                        if piece == 8 {
                            spin(2);
                        }
                        piece == 11
                    });
                }
                assert!(computes(&usual), "{i}: {}", usual.load(Relaxed));
            }
        })
        .await
        .unwrap();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn a_quick_route_whose_first_piece_was_interrupted_is_quick() {
        let _quiet = BUSY.read().await;
        let (clocks, usual) = (Clocks::default(), AtomicU32::new(WAITS));
        once(&usual, &clocks, &mut || ());
        assert!(usual.load(Relaxed) < micros(SLOW), "{}", usual.load(Relaxed));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn who_waits_for_a_processor_does_not_sleep() {
        // More threads than any machine has processors: each has a small part of one.
        let threads = std::thread::available_parallelism().map_or(1, usize::from) * 12;
        let clocks = Clocks::default();
        let _alone = BUSY.blocking_write();
        std::thread::scope(|s| {
            for _ in 0..threads {
                s.spawn(|| {
                    let mut took = Duration::ZERO;
                    let busy = || {
                        let start = Instant::now();
                        while took < Duration::from_millis(200) {
                            took = start.elapsed();
                        }
                    };
                    let (used, waited) = clocks.count(busy).unwrap();
                    assert!(used + waited > took / 2, "{used:?} {waited:?} {took:?}");
                });
            }
        });
    }

    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn a_route_that_waits_with_its_thread_needs_no_place() {
        let _quiet = BUSY.read().await;
        let (clocks, usual) = (Clocks::default(), AtomicU32::new(0));
        tokio::spawn(async move {
            // Long beside the time that it may wait for a processor afterwards.
            once(&usual, &clocks, &mut || std::thread::sleep(Duration::from_millis(500)));
            assert!(!computes(&usual) && usual.load(Relaxed) == WAITS);
            // It still leaves its thread to the others.
            let other = tokio::spawn(async {});
            once(&usual, &clocks, &mut || std::thread::sleep(Duration::from_millis(50)));
            assert!(other.is_finished());
        })
        .await
        .unwrap();
    }
}
