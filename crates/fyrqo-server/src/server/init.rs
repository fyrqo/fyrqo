//! The app's `init` (`src/hooks.ts`): run as the server starts, and again after each failure until it works. What it
//! needs may be a moment late (a database that starts, a service that limits connections), and an instance that gave
//! up would answer 503 until somebody restarted it. `Init` in `fyrqo/serve` does the same.

use super::Server;
use fyrqo::defaults as d;
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, AtomicU64, Ordering};
use std::time::Duration;

const STARTING: u8 = 0;
const READY: u8 = 1;
const FAILED: u8 = 2;
/// A later try runs. Nobody waits for it, and readiness still says `failed`.
const AGAIN: u8 = 3;

/// Where `init` stands: readiness answers 503 until it has worked.
pub(super) struct Init {
    state: AtomicU8,
    /// Milliseconds from a failure to the next try. 0 when only a request makes one: a server without a listener of
    /// its own never calls `start_until_ready`.
    pause: AtomicU64,
}

impl Init {
    /// `needed`: whether the app has an `init`.
    pub(super) fn new(needed: bool) -> Init {
        Init { state: AtomicU8::new(if needed { STARTING } else { READY }), pause: AtomicU64::new(0) }
    }

    pub(super) fn is_ready(&self) -> bool {
        self.state.load(Ordering::SeqCst) == READY
    }

    /// What readiness says of it.
    pub(super) fn status(&self) -> &'static str {
        match self.state.load(Ordering::SeqCst) {
            READY => "ready",
            STARTING => "starting",
            _ => "failed",
        }
    }
}

impl Server {
    /// Runs the app's `init` and records how it went; calls that come meanwhile await the same run. A failure is
    /// logged, and the next call tries again.
    pub async fn start(&self) -> bool {
        let Init { state, pause } = &self.init;
        if state.load(Ordering::SeqCst) == READY {
            return true;
        }
        let _ = state.compare_exchange(FAILED, AGAIN, Ordering::SeqCst, Ordering::SeqCst);
        // `init` may call `fetch`: compiled code reaches the platform set last.
        fyrqo::platform::set_current(Arc::new(self.background()));
        let Err(e) = self.app.init(&self.env).await else {
            state.store(READY, Ordering::SeqCst);
            return true;
        };
        // The first caller that sees the end of a run logs it.
        let ended = |from: u8| state.compare_exchange(from, FAILED, Ordering::SeqCst, Ordering::SeqCst).is_ok();
        if ended(STARTING) || ended(AGAIN) {
            match pause.load(Ordering::SeqCst) {
                0 => eprintln!("[fyrqo] init failed: {e}"),
                ms => {
                    let pause = Duration::from_millis(ms).as_secs_f64();
                    eprintln!("[fyrqo] init failed, trying again in {pause} s: {e}");
                }
            }
        }
        false
    }

    /// Runs `init` until it works, with a growing pause after each failure (`server.restartDelay` first). `false` when
    /// the server drains before that.
    pub(crate) async fn start_until_ready(&self) -> bool {
        let mut pause = self.options.restart_delay.unwrap_or(d::WORKER_RESTART_DELAY).max(1);
        loop {
            self.init.pause.store(pause, Ordering::SeqCst);
            if self.start().await {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(pause)).await;
            if self.draining() {
                return false;
            }
            pause = pause.max((2 * pause).min(d::INIT_RETRY_MAX));
        }
    }

    /// Whether the app may answer a request. One that comes during the first run waits for its end; between the later
    /// tries nobody waits.
    pub(super) async fn ready(&self) -> bool {
        match self.init.state.load(Ordering::SeqCst) {
            READY => true,
            STARTING => self.start().await,
            _ => self.init.pause.load(Ordering::SeqCst) == 0 && self.start().await,
        }
    }
}
