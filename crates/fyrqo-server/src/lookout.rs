//! Code that computes for long holds up its own request, not those of the other visitors.
//!
//! The worker thread that waits for the network takes the request that comes from there itself. While it computes, nobody
//! looks at the network, and tokio wakes no other worker for that. So a thread beside the workers looks after them
//! ([`begin`]). And a function without `async` hands the place of its worker to another thread when it is slow
//! ([`block`]): one that waits for a file has no use for a processor, and there may be one worker only.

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
/// After so many quick calls in a row a function runs on the worker itself.
const QUICK_CALLS: u32 = 16;

/// Runs `call`, a function without `async`. Another thread takes the worker's place meanwhile, for its other requests.
/// That costs some microseconds, more than most functions take: `quick` counts the calls that were quick, and a
/// function that always is runs without.
pub(crate) fn block(quick: &AtomicU32, call: &mut dyn FnMut()) {
    let before = quick.load(Relaxed);
    let started = Instant::now();
    if before < QUICK_CALLS && Handle::try_current().is_ok_and(|h| h.runtime_flavor() == RuntimeFlavor::MultiThread) {
        tokio::task::block_in_place(call);
    } else {
        call();
    }
    let after = if started.elapsed() >= SLOW { 0 } else { (before + 1).min(QUICK_CALLS) };
    // Every worker reads it, so it is written only when it changes.
    if after != before {
        quick.store(after, Relaxed);
    }
}
