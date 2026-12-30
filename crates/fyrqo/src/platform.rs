//! What the host provides: environment bindings, background work, time.

use crate::{BoxFuture, MaybeSend, MaybeSync, Result, Value};
use std::sync::Arc;
use std::sync::atomic::AtomicU32;

mod current;
mod shared;
#[doc(hidden)]
pub use current::forget_running;
pub use current::{Scoped, current, inherit, scope, set_current};
pub(crate) use current::{SharedRun, adopt, background, is_telling, outside, running, telling, unvisited, within};
pub(crate) use shared::{Joint, Life, TURN_PAUSE, look_for};

/// Cancels a timer `Platform::timer` armed.
pub type Cancel = Box<dyn FnOnce() + Send>;

/// The variables of the process that are text, as `{ NAME: value }` has them. None on Wasm, which has no process.
#[doc(hidden)]
pub fn process_env() -> impl Iterator<Item = (String, Value)> {
    #[cfg(not(target_arch = "wasm32"))]
    let vars = std::env::vars_os();
    #[cfg(target_arch = "wasm32")]
    let vars = std::iter::empty::<(std::ffi::OsString, std::ffi::OsString)>();
    vars.filter_map(|(name, value)| Some((name.into_string().ok()?, Value::str(value.into_string().ok()?))))
}

/// The clock of the system, for code that runs without a host. WebAssembly has none of its own.
pub(crate) fn system_ms() -> f64 {
    #[cfg(not(target_arch = "wasm32"))]
    return std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64() * 1000.0);
    #[cfg(target_arch = "wasm32")]
    return 0.0;
}

/// `process.env.NAME` in compiled code: the variable of the host, or `undefined`.
#[must_use]
pub fn variable(name: &str) -> Value {
    if let Some(host) = current() {
        return host.env_var(name);
    }
    // Before the first request, for the constants of a module.
    #[cfg(not(target_arch = "wasm32"))]
    let value = std::env::var(name).ok();
    #[cfg(target_arch = "wasm32")]
    let value: Option<String> = None;
    Value::from(value)
}

/// What [`Platform::place`] gives.
pub type Place = Box<dyn Send>;

/// The host a request runs on: `fyrqo-server` (tokio), a Cloudflare Worker, Tauri, a test.
pub trait Platform: MaybeSend + MaybeSync {
    /// An environment variable or platform binding (`FYRQO_ROUTES_INCLUDE`, a Cloudflare var...).
    fn env(&self, name: &str) -> Option<String>;
    /// What this deployment serves of the app (`FYRQO_ROUTES_INCLUDE`, `FYRQO_ROUTES_EXCLUDE`): asked for by every
    /// request. A host whose environment stays as it is reads it once.
    #[doc(hidden)]
    fn deployed_routes(&self) -> Option<Arc<crate::spec::RouteLists>> {
        crate::paths::deployed(&|name| self.env(name)).map(Arc::new)
    }
    /// `platform.env.NAME` in compiled code: the variable's text, the data of a Worker's JSON var, or `undefined`.
    fn env_var(&self, name: &str) -> Value {
        Value::from(self.env(name))
    }
    /// `{ NAME: value }`, as `init` and `onStart` get it on a host that runs them with the first request (Workers).
    /// A host that calls [`App::start`](crate::App::start) and [`App::init`](crate::App::init) gives it there. The
    /// default: the variables of the process.
    fn env_value(&self) -> Value {
        Value::object(process_env())
    }
    /// Keeps `task` running after the response is sent (a cached copy's refresh). A host that spawns it wraps it in
    /// [`inherit`], so that it stays the request's.
    fn wait_until(&self, task: BoxFuture<'static, ()>);
    /// Runs `task` after `ms` milliseconds, in the background and not waited for at shutdown: the timed refresh of
    /// `revalidate: { every }`. Gives back how to cancel it (a timer the bounded set drops lets go of what it holds
    /// now, not when it would have fired); `None` (the default) on hosts that don't keep time between requests.
    fn timer(&self, ms: u64, task: BoxFuture<'static, ()>) -> Option<Cancel> {
        let _ = (ms, task);
        None
    }
    /// Whether each request has its I/O for itself, as on Cloudflare Workers: one thread runs them all, each can wait
    /// for its own I/O only, and its work ends with it. A request then looks with timers of its own whether what
    /// another one began is done. If such a host calls [`App::start`](crate::App::start) or
    /// [`App::init`](crate::App::init) itself, it calls [`set_current`] before, for the clock and the timers they need.
    fn io_per_request(&self) -> bool {
        false
    }
    /// Milliseconds since the Unix epoch.
    fn now_ms(&self) -> f64;
    /// Resolves after `ms` milliseconds (render timeouts).
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()>;
    /// Runs `call`, a function of the app without `async`, which may take long. A host that has other requests on this
    /// thread lets them go on meanwhile. `quick` is for the host, one count for each function.
    fn block(&self, quick: &AtomicU32, call: &mut dyn FnMut()) {
        let _ = quick;
        call();
    }
    /// Runs a piece of a route's work. A host that has other requests on this thread lets them go on when it takes long.
    /// `usual` is for the host, one number for each route, and so is `longest`, one for each request, 0 at its start.
    /// `call` says whether the request is done with it.
    fn compute(&self, usual: &AtomicU32, longest: &mut u32, call: &mut dyn FnMut() -> bool) {
        let _ = (usual, longest);
        call();
    }
    /// The place that a route needs for its next [`Platform::compute`], when it computes for long as a rule. It has to be
    /// dropped after it. `None`: it needs none.
    fn place(&self, usual: &AtomicU32) -> Option<BoxFuture<'static, Place>> {
        let _ = usual;
        None
    }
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
    /// The same for `fetchPublic` (RFC 0045 §9): the host looks the name up once, answers
    /// [`REFUSED`](crate::fetch::REFUSED) unless [`is_public`](crate::fetch::is_public) holds for every address, and
    /// connects to one of those. An address in the URL is checked before the call. The default sends nothing: a host's
    /// [`fetch`](Platform::fetch) reaches addresses that a visitor must not choose.
    fn fetch_public(
        &self,
        request: crate::fetch::Request,
    ) -> BoxFuture<'static, std::result::Result<crate::fetch::Exchange, String>> {
        let _ = request;
        Box::pin(async { Err(crate::fetch::NO_PUBLIC_CLIENT.to_string()) })
    }
    /// Carries a call of the app's JavaScript to where it runs, and its answer back (RFC 0046 §4): `id` names the
    /// function for an error, `request` is what [`crate::beside::call`] wrote. A host that runs no JavaScript says so
    /// (the default).
    fn beside(&self, id: &'static str, request: Vec<u8>) -> BoxFuture<'static, Result<Vec<u8>>> {
        let _ = request;
        crate::beside::none(id)
    }
    /// Begins a call of a handler that is JavaScript, with its first frame: what [`crate::beside::endpoint`] and
    /// [`crate::beside::load`] go on with. A host that runs no JavaScript says so (the default).
    fn beside_route(&self, id: &'static str, request: Vec<u8>) -> BoxFuture<'static, Result<crate::beside::Line>> {
        let _ = (id, request);
        crate::beside::no_route()
    }
    /// Carries a call of a function that runs in the app's program to it, and the answer back (RFC 0046): `request` is
    /// what [`crate::program::call`] wrote. A host that runs no program says so (the default).
    fn program(&self, function: crate::program::Function, request: Vec<u8>) -> BoxFuture<'static, Result<Vec<u8>>> {
        let _ = request;
        Box::pin(async move { Err(crate::program::no_program(&function)) })
    }
    /// Runs `work`, which holds its thread, where it keeps no request waiting: at most `most` at once, or as many as the
    /// host has processors for. It resolves when the work has begun. A host without threads does it at once (the default).
    fn apart(&self, most: Option<usize>, work: Box<dyn FnOnce() + Send>) -> BoxFuture<'static, ()> {
        let _ = most;
        work();
        Box::pin(async {})
    }
    /// Resolves when the visitor of this request has left and the request goes on without them: what
    /// `ctx.request.signal` says. Never (the default) on hosts that drop the request with its visitor.
    fn gone(&self) -> BoxFuture<'static, ()> {
        Box::pin(futures_util::future::pending())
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
    /// Whether the host writes its log as JSON (`logs()`): an error of the app is one line `{"error":{…}}` then.
    fn json_log(&self) -> bool {
        false
    }
    /// The request's trace id, when the host traces requests (`fyrqo-server`'s `telemetry`).
    fn trace_id(&self) -> Option<String> {
        None
    }
    /// All of that trace: what a handler in JavaScript passes on to other services.
    fn trace(&self) -> Option<Arc<crate::trace::TraceContext>> {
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
    /// The way to the connections of a channel where they are not in this process (Cloudflare: in the rooms' Durable
    /// Objects), for `ctx.channels`. `None`: they are here, and at the other end of the app's broker.
    fn channel_relay(&self, channel: &str) -> Option<Arc<dyn crate::realtime::Relay>> {
        let _ = channel;
        None
    }
    /// This host without the visitor, for work that is for nobody in particular (a copy cached for everyone, a job).
    /// Only a host with `as_any` gives its own: with `None` (the default), the rest of the host is used, without what
    /// names a visitor and without `as_any`.
    fn without_visitor(&self) -> Option<Arc<dyn Platform>> {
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
    /// `.all()`: `{ results, success, meta }`, with D1's own names in `meta` (`changes`, `last_row_id`, …).
    fn all<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>>;
    /// `.first()`: the first row, or `null`.
    fn first<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>>;
    /// `.run()`: the same.
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>>;
}

/// An R2 bucket, for text and JSON bodies.
pub trait RawR2: MaybeSend + MaybeSync {
    /// The object's body as text, or `None`.
    fn get_text<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<String>>>;
    /// What was stored, as `head` gives it.
    fn put<'a>(
        &'a self,
        key: &'a str,
        body: &'a str,
        content_type: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Option<Value>>>;
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>>;
    /// `{ key, version, size, etag, httpEtag, httpMetadata, customMetadata }`, or `None`.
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
    fn env_value(&self) -> Value {
        Value::object(self.env.iter().map(|(name, value)| (name.clone(), Value::str(value.as_str()))))
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        system_ms()
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(futures_util::future::pending())
    }
}
