//! What the host provides: environment bindings, background work, time.

use crate::{BoxFuture, MaybeSend, MaybeSync};

/// The host a request runs on: `fyrqo-server` (tokio), a Cloudflare Worker, Tauri, a test.
pub trait Platform: MaybeSend + MaybeSync {
    /// An environment variable or platform binding (`FYRQO_MODE`, a Cloudflare var...).
    fn env(&self, name: &str) -> Option<String>;
    /// Keeps `task` running after the response is sent (ISR regeneration).
    fn wait_until(&self, task: BoxFuture<'static, ()>);
    /// Milliseconds since the Unix epoch.
    fn now_ms(&self) -> f64;
    /// Resolves after `ms` milliseconds (render timeouts).
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()>;
    /// The client's address, when the host knows it.
    fn client_address(&self) -> Option<String> {
        None
    }
    /// Whether the host finishes WebSocket upgrades (a 101 carrying `realtime::WsUpgrade`).
    fn can_upgrade(&self) -> bool {
        false
    }
}

/// A platform for tests and tools: no background tasks survive, time from the system clock,
/// `sleep` never finishes (so nothing times out).
#[derive(Default)]
pub struct TestPlatform {
    pub env: std::collections::HashMap<String, String>,
}

impl Platform for TestPlatform {
    fn env(&self, name: &str) -> Option<String> {
        self.env.get(name).cloned()
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        #[cfg(not(target_arch = "wasm32"))]
        {
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
        }
        #[cfg(target_arch = "wasm32")]
        {
            0.0
        }
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(futures_util::future::pending())
    }
}

#[cfg(not(target_arch = "wasm32"))]
static CURRENT: std::sync::RwLock<Option<std::sync::Arc<dyn Platform>>> = std::sync::RwLock::new(None);
#[cfg(target_arch = "wasm32")]
thread_local! {
    static CURRENT: std::cell::RefCell<Option<std::sync::Arc<dyn Platform>>> = const { std::cell::RefCell::new(None) };
}

/// Makes `platform` the one compiled TS reaches for time and timers (`Date.now()`, `sleep`).
/// The app sets it on every request; a process serves one platform.
pub fn set_current(platform: std::sync::Arc<dyn Platform>) {
    #[cfg(not(target_arch = "wasm32"))]
    if let Ok(mut c) = CURRENT.write() {
        *c = Some(platform);
    }
    #[cfg(target_arch = "wasm32")]
    CURRENT.with(|c| *c.borrow_mut() = Some(platform));
}

/// The platform set by [`set_current`].
pub fn current() -> Option<std::sync::Arc<dyn Platform>> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        CURRENT.read().ok().and_then(|c| c.clone())
    }
    #[cfg(target_arch = "wasm32")]
    {
        CURRENT.with(|c| c.borrow().clone())
    }
}
