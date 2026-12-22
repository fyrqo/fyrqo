//! What the host provides: environment bindings, background work, time.

use crate::{BoxFuture, MaybeSend, MaybeSync, Result, Value};
use std::sync::Arc;

/// Cancels a timer `Platform::timer` armed.
pub type Cancel = Box<dyn FnOnce() + Send>;

/// The host a request runs on: `fyrqo-server` (tokio), a Cloudflare Worker, Tauri, a test.
pub trait Platform: MaybeSend + MaybeSync {
    /// An environment variable or platform binding (`FYRQO_ROUTES_INCLUDE`, a Cloudflare var...).
    fn env(&self, name: &str) -> Option<String>;
    /// Keeps `task` running after the response is sent (a cached copy's refresh).
    fn wait_until(&self, task: BoxFuture<'static, ()>);
    /// Runs `task` after `ms` milliseconds, in the background and not waited for at shutdown: the timed refresh of
    /// `revalidate: { every }`. Gives back how to cancel it (a timer the bounded set drops lets go of what it holds
    /// now, not when it would have fired); `None` (the default) on hosts that don't keep time between requests.
    fn timer(&self, ms: u64, task: BoxFuture<'static, ()>) -> Option<Cancel> {
        let _ = (ms, task);
        None
    }
    /// Milliseconds since the Unix epoch.
    fn now_ms(&self) -> f64;
    /// Resolves after `ms` milliseconds (render timeouts).
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()>;
    /// Sends one request of a `fetch` call (RFC 0025): no redirect followed, the body left for the code to read.
    /// [`crate::fetch`] does the rest (redirects, limits, the deadline), the same on every host. `Err`: why the
    /// exchange failed (a refused connection, a TLS error), which the code sees as `TypeError: fetch failed`. A host
    /// without an HTTP client says so (the default).
    fn fetch(
        &self,
        request: crate::fetch::Request,
    ) -> BoxFuture<'static, std::result::Result<crate::fetch::Exchange, String>> {
        let _ = request;
        Box::pin(async { Err(crate::fetch::NO_CLIENT.to_string()) })
    }
    /// The client's address, when the host knows it.
    fn client_address(&self) -> Option<String> {
        None
    }
    /// Optional trusted country code for language detection. Never inferred from request headers.
    fn country(&self) -> Option<String> {
        None
    }
    /// Veto automatic locale persistence for this request, for example until the visitor grants consent.
    fn allow_locale_cookie(&self) -> bool {
        true
    }
    /// The client certificate of a mutual-TLS connection, verified against `server.tls.clientCa`: `ctx.tls.peer`.
    /// `None` without one, and on hosts that don't terminate TLS themselves (the default).
    fn tls_peer(&self) -> Option<Arc<crate::spec::TlsPeer>> {
        None
    }
    /// This request's id, when the host makes them (`fyrqo-server`'s `requestId`).
    fn request_id(&self) -> Option<String> {
        None
    }
    /// The request's trace id, when the host traces requests (`fyrqo-server`'s `telemetry`).
    fn trace_id(&self) -> Option<String> {
        None
    }
    /// Whether the host finishes WebSocket upgrades (a 101 carrying `realtime::WsUpgrade`).
    fn can_upgrade(&self) -> bool {
        false
    }
    /// What a Fyrqo server in front wants told of this request (the matched route, the phases), which the app
    /// answers in headers the server removes. Nothing by default.
    fn observe(&self) -> crate::timing::Observe {
        crate::timing::Observe::default()
    }
    /// The concrete platform, for host crates' extension traits (`fyrqo_worker::CloudflarePlatform`).
    /// `fyrqo` itself never depends on a host's types.
    fn as_any(&self) -> Option<&dyn std::any::Any> {
        None
    }
    /// The host's bindings by name (Workers KV, D1, R2, queues), for compiled `platform.env.X`
    /// calls. `None` on hosts without them (the native server, Tauri, tests).
    fn bindings(&self) -> Option<&dyn Bindings> {
        None
    }
    /// Serves a channel connection somewhere else, after the hooks and the cross-site check
    /// (Cloudflare: the room's Durable Object, when the Worker has the `FYRQO_CHANNELS`
    /// binding). `None`: this process serves it.
    fn forward_channel<'a>(&'a self, channel: &'a str, ctx: &'a crate::Ctx) -> Option<BoxFuture<'a, crate::Response>> {
        let _ = (channel, ctx);
        None
    }
}

/// A Workers KV namespace, as `platform.env.KV` uses it: string values.
pub trait RawKv: MaybeSend + MaybeSync {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<String>>>;
    /// `ttl`: `expirationTtl` in seconds (KV's minimum, 60, applies).
    fn put<'a>(&'a self, key: &'a str, value: &'a str, ttl: Option<f64>) -> BoxFuture<'a, Result<()>>;
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>>;
}

/// A D1 database, as `platform.env.DB.prepare(sql).bind(...)` uses it.
pub trait RawD1: MaybeSend + MaybeSync {
    /// `.all()`: `{ results, success, meta }`.
    fn all<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>>;
    /// `.first()`: the first row, or `null`.
    fn first<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>>;
    /// `.run()`: `{ success, meta: { changes, last_row_id } }`.
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>>;
}

/// An R2 bucket, for text and JSON bodies.
pub trait RawR2: MaybeSend + MaybeSync {
    /// The object's body as text, or `None`.
    fn get_text<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<String>>>;
    fn put<'a>(&'a self, key: &'a str, body: &'a str, content_type: Option<&'a str>) -> BoxFuture<'a, Result<()>>;
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>>;
    /// `{ key, size, etag, httpEtag }`, or `None`.
    fn head<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<Value>>>;
}

/// A queue producer: JSON bodies.
pub trait RawQueue: MaybeSend + MaybeSync {
    fn send<'a>(&'a self, body: &'a Value) -> BoxFuture<'a, Result<()>>;
    fn send_batch<'a>(&'a self, bodies: &'a [Value]) -> BoxFuture<'a, Result<()>>;
}

/// Bindings by name: what a host such as Cloudflare Workers gives `platform.env`.
pub trait Bindings {
    fn kv(&self, name: &str) -> Result<Arc<dyn RawKv>>;
    fn d1(&self, name: &str) -> Result<Arc<dyn RawD1>>;
    fn r2(&self, name: &str) -> Result<Arc<dyn RawR2>>;
    fn queue(&self, name: &str) -> Result<Arc<dyn RawQueue>>;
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
