//! Runs a Fyrqo app as a Cloudflare Rust Worker: the same generated Rust as the native server
//! (pages, API, realtime over SSE), compiled to Wasm. No JS renders anything.
//!
//! `fyrqo build --runtime rust` with `adapter-cloudflare` generates the entry point:
//!
//! ```ignore
//! static BUILD: fyrqo_worker::Build = fyrqo_worker::Build {
//!     manifest: include_str!("manifest.json"),
//!     options: include_str!("options.json"),
//!     operations: None,
//!     channels: None,
//!     jobs: None,
//! };
//!
//! #[worker::event(fetch)]
//! async fn fetch(req: fyrqo_worker::Incoming, env: worker::Env, ctx: worker::Context) -> worker::Result<fyrqo::Response> {
//!     Ok(fyrqo_worker::fetch(app::app, &BUILD, req, env, ctx).await)
//! }
//! ```
//!
//! `ctx.kv` and `ctx.db` use Workers KV and D1 bindings (`data: { kv: { driver: 'cloudflare-kv',
//! binding: 'KV' }, db: { driver: 'd1', binding: 'DB' } }`). `FYRQO_ROUTES_INCLUDE` can be a var.
//!
//! Raw access from Rust code: `ctx.platform.cloudflare()` ([`CloudflarePlatform`]) gives the `worker::Env`, and
//! `fyrqo_worker::bindings!();` typed accessors generated from the app's `wrangler.jsonc` (`Bindings(env).kv()`…).

#![cfg(target_arch = "wasm32")] // Workers only: an empty crate elsewhere.
#![allow(clippy::arc_with_non_send_sync)] // Wasm is single-threaded: Arc is only for the API.

use futures_util::task::AtomicWaker;
use futures_util::{FutureExt, StreamExt};
use fyrqo::data::{Database, DriverOptions, KvStore};
use fyrqo::platform::{RawD1, RawKv, RawQueue, RawR2};
use fyrqo::{App, AppBuilder, BoxFuture, Platform, Value};
use std::cell::{Cell, RefCell};
use std::future::poll_fn;
use std::rc::Rc;
use std::sync::Arc;
use std::task::{Context, Wake, Waker};
use std::time::Duration;
use worker::js_sys::{Array, JSON, Object, Reflect};
use worker::wasm_bindgen::{JsCast, JsValue};

pub use worker;

mod channels;
mod events;
mod outbound;
pub use channels::{ChannelsObject, room_object_name};
pub use events::{begin, own_handler};
mod jobs;
mod wire;
/// Includes `.fyrqo/rust/bindings.rs`, the typed bindings `fyrqo sync` writes from `wrangler.jsonc`.
pub use fyrqo::__bindings as bindings;
pub use jobs::{CloudflareQueue, queue as jobs_queue, scheduled};
pub use wire::Incoming;

/// The build's JSON files, embedded with `include_str!` (Workers have no file system).
pub struct Build {
    pub manifest: &'static str,
    pub options: &'static str,
    pub operations: Option<&'static str>,
    pub channels: Option<&'static str>,
    /// `jobs.json`: the jobs' options and the schedules' zones.
    pub jobs: Option<&'static str>,
}

/// The Workers platform: vars, secrets, `waitUntil`, time, and the raw `Env`, `Context` and `cf` ([`CloudflarePlatform`]).
pub struct WorkerPlatform {
    env: worker::Env,
    waiter: Waiter,
    cf: Option<worker::Cf>,
    client: Option<String>,
}

/// What keeps work alive past the handler: a request's or a fetch-less event's context (a cron, a queue batch), or a
/// Durable Object's state. `Isolate`: the event that runs when the work is handed over, whichever that is.
#[derive(Clone)]
pub(crate) enum Waiter {
    Request(Rc<worker::Context>),
    Schedule(Rc<worker::ScheduleContext>),
    Object(Rc<worker::State>),
    Isolate,
}

impl WorkerPlatform {
    /// The platform of what is no request: a cron, a queue batch, a channel's object, the isolate itself.
    pub(crate) fn new(env: worker::Env, waiter: Waiter) -> Self {
        WorkerPlatform { env, waiter, cf: None, client: None }
    }
}

/// Cloudflare's own objects behind `ctx.platform`, on Workers (`None` on every other host):
///
/// ```ignore
/// use fyrqo_worker::CloudflarePlatform;
/// let env = ctx.platform.cloudflare().ok_or_else(|| fyrqo::other("not on Workers"))?;
/// ```
pub trait CloudflarePlatform {
    fn cloudflare(&self) -> Option<&worker::Env>;
    fn cloudflare_ctx(&self) -> Option<&worker::Context>;
    fn cloudflare_cf(&self) -> Option<&worker::Cf>;
}

impl CloudflarePlatform for dyn Platform + '_ {
    fn cloudflare(&self) -> Option<&worker::Env> {
        self.as_any()?.downcast_ref::<WorkerPlatform>().map(|p| &p.env)
    }
    fn cloudflare_ctx(&self) -> Option<&worker::Context> {
        match &self.as_any()?.downcast_ref::<WorkerPlatform>()?.waiter {
            Waiter::Request(ctx) => Some(ctx.as_ref()),
            _ => None,
        }
    }
    fn cloudflare_cf(&self) -> Option<&worker::Cf> {
        self.as_any()?.downcast_ref::<WorkerPlatform>().and_then(|p| p.cf.as_ref())
    }
}

/// A var or a secret as JavaScript reads it from `env`: text, or the data of a JSON var. `None` for a binding.
fn var_value(value: &JsValue) -> Option<Value> {
    if let Some(text) = value.as_string() {
        return Some(Value::from(text));
    }
    // A binding (KV, D1, a service) is an object of a class of its own; the data of a JSON var is not.
    let plain = Object::get_prototype_of(&Object::new());
    let data = !value.is_object() || Array::is_array(value) || Object::get_prototype_of(value) == plain;
    let json = data.then(|| JSON::stringify(value).ok()).flatten()?.as_string()?;
    fyrqo::js::parse(&json).ok()
}

/// The task that waits for a timer now. `worker::Delay` would wake the one that asked it first. Each read of a stream is
/// a task of its own, so that one may have ended: an SSE client that got a message had no more heartbeats.
#[derive(Default)]
struct Waits(AtomicWaker);

impl Wake for Waits {
    fn wake(self: Arc<Self>) {
        self.0.wake();
    }
}

impl Platform for WorkerPlatform {
    fn env(&self, name: &str) -> Option<String> {
        self.env.var(name).map(|v| v.to_string()).or_else(|_| self.env.secret(name).map(|v| v.to_string())).ok()
    }
    fn env_var(&self, name: &str) -> Value {
        let value = Reflect::get(&self.env, &JsValue::from_str(name)).ok();
        value.and_then(|v| var_value(&v)).unwrap_or(Value::Undefined)
    }
    fn env_value(&self) -> Value {
        let read = |name: JsValue| {
            let value = Reflect::get(&self.env, &name).ok()?;
            Some((name.as_string()?, var_value(&value)?))
        };
        Value::object(Object::keys(self.env.unchecked_ref::<Object>()).iter().filter_map(read))
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.waiter.wait_until(fyrqo::platform::inherit(task));
    }
    fn io_per_request(&self) -> bool {
        true
    }
    fn now_ms(&self) -> f64 {
        worker::js_sys::Date::now()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        let mut delay = worker::Delay::from(Duration::from_millis(ms));
        let waits = Arc::new(Waits::default());
        let waker = Waker::from(waits.clone());
        Box::pin(poll_fn(move |cx| {
            waits.0.register(cx.waker());
            delay.poll_unpin(&mut Context::from_waker(&waker))
        }))
    }
    fn fetch(&self, request: fyrqo::fetch::Request) -> outbound::Sent {
        Box::pin(outbound::send(request))
    }
    fn fetch_public(&self, request: fyrqo::fetch::Request) -> outbound::Sent {
        outbound::send_public(request)
    }
    fn country(&self) -> Option<String> {
        self.cf.as_ref().and_then(worker::Cf::country)
    }
    fn client_address(&self) -> Option<String> {
        self.client.clone()
    }
    fn as_any(&self) -> Option<&dyn std::any::Any> {
        Some(self)
    }
    fn bindings(&self) -> Option<&dyn fyrqo::platform::Bindings> {
        Some(self)
    }
    /// The same `Env`, kept alive by the same event, without the visitor's `cf` and address.
    fn without_visitor(&self) -> Option<Arc<dyn Platform>> {
        Some(Arc::new(WorkerPlatform::new(self.env.clone(), self.waiter.clone())))
    }
    fn forward_channel<'a>(&'a self, channel: &'a str, ctx: &'a fyrqo::Ctx) -> Option<BoxFuture<'a, fyrqo::Response>> {
        // Without the binding (`realtime: 'isolate'`), the isolate serves channels (SSE only).
        self.env.durable_object(fyrqo::defaults::CLOUDFLARE_CHANNELS_BINDING).ok()?;
        Some(Box::pin(channels::forward(self, channel, ctx)))
    }
    fn channel_relay(&self, channel: &str) -> Option<Arc<dyn fyrqo::realtime::Relay>> {
        self.env.durable_object(fyrqo::defaults::CLOUDFLARE_CHANNELS_BINDING).ok()?;
        Some(Arc::new(channels::ObjectRelay::of_worker(self, channel)))
    }
}

fn binding_error(name: &str, kind: &str, e: impl std::fmt::Display) -> fyrqo::Error {
    fyrqo::other(format!("binding {name} ({kind}): {e}"))
}

impl fyrqo::platform::Bindings for WorkerPlatform {
    fn kv(&self, name: &str) -> fyrqo::Result<Arc<dyn RawKv>> {
        Ok(Arc::new(RawWorkersKv(self.env.kv(name).map_err(|e| binding_error(name, "KV", e))?)))
    }
    fn d1(&self, name: &str) -> fyrqo::Result<Arc<dyn RawD1>> {
        Ok(Arc::new(D1(self.env.d1(name).map_err(|e| binding_error(name, "D1", e))?)))
    }
    fn r2(&self, name: &str) -> fyrqo::Result<Arc<dyn RawR2>> {
        Ok(Arc::new(R2(self.env.bucket(name).map_err(|e| binding_error(name, "R2", e))?)))
    }
    fn queue(&self, name: &str) -> fyrqo::Result<Arc<dyn RawQueue>> {
        Ok(Arc::new(Queue(self.env.queue(name).map_err(|e| binding_error(name, "queue", e))?)))
    }
}

thread_local! {
    static APP: RefCell<Option<Rc<App>>> = const { RefCell::new(None) };
}

/// `crypto.getRandomValues`: the CSPRNG behind channel session ids and tokens on Workers.
fn web_crypto_fill(buf: &mut [u8]) -> bool {
    use worker::js_sys::{Function, Uint8Array, global};
    let Ok(crypto) = Reflect::get(&global(), &JsValue::from_str("crypto")) else { return false };
    let Some(get) =
        Reflect::get(&crypto, &JsValue::from_str("getRandomValues")).ok().and_then(|f| f.dyn_into::<Function>().ok())
    else {
        return false;
    };
    // getRandomValues takes at most 65536 bytes at a time.
    for chunk in buf.chunks_mut(65_536) {
        let Ok(len) = u32::try_from(chunk.len()) else { return false };
        let array = Uint8Array::new_with_length(len);
        if get.call1(&crypto, &array).is_err() {
            return false;
        }
        array.copy_to(chunk);
    }
    true
}

/// A line of Fyrqo's own in the Workers log.
fn write_line(line: &str, error: bool) {
    if error { worker::console_error!("{line}") } else { worker::console_log!("{line}") }
}

/// Builds the app from the generated routes and the embedded build data.
pub fn build(builder: AppBuilder, build: &Build, env: &worker::Env) -> Result<App, String> {
    fyrqo::random::set_source(web_crypto_fill);
    fyrqo::log::wasm::set_writer(write_line);
    let manifest = fyrqo::ClientManifest::from_json(build.manifest).map_err(|e| format!("manifest.json: {e}"))?;
    let options = fyrqo::AppOptions::from_json(build.options).map_err(|e| format!("options.json: {e}"))?;
    let mut builder = with_data(builder, options.data.clone().unwrap_or_default(), env)?;
    // `cache.store`: Workers KV shares cached responses across isolates.
    if let Some(store) = options.cache.as_ref().and_then(|c| c.store.as_ref())
        && store.driver == fyrqo::data::Driver::CloudflareKv
    {
        let name = store.binding.clone().ok_or("cache.store: the cloudflare-kv driver needs `binding`")?;
        let kv = env.kv(&name).map_err(|e| format!("cache.store: binding {name}: {e}"))?;
        builder = builder.cache(Arc::new(WorkersKvCache::new(kv, store.prefix.clone())));
    }
    if let Some(ch) = build.channels {
        builder = builder.channel_schemas(serde_json::from_str(ch).map_err(|e| format!("channels.json: {e}"))?);
    }
    if let Some(ops) = build.operations {
        builder = builder.operations(serde_json::from_str(ops).map_err(|e| format!("operations.json: {e}"))?);
    }
    builder = jobs::with_jobs(builder, build, &options, env)?;
    builder.manifest(manifest).options(options).build().map_err(|e| format!("app: {e}"))
}

fn binding(d: &DriverOptions, what: &str) -> Result<String, String> {
    d.binding.clone().ok_or_else(|| format!("{what}: the {} driver needs `binding`", d.driver.as_str()))
}

/// A KV store of the `data` options on Workers: `None` where the driver doesn't run here (warned).
fn workers_kv(o: &DriverOptions, what: &str, env: &worker::Env) -> Result<Option<Arc<dyn KvStore>>, String> {
    use fyrqo::data::Driver;
    match o.driver {
        Driver::Memory => Ok(None),
        Driver::CloudflareKv => {
            let name = binding(o, what)?;
            let store = env.kv(&name).map_err(|e| format!("{what}: binding {name}: {e}"))?;
            Ok(Some(Arc::new(WorkersKv(store))))
        }
        // Like the TS runtime: the app still serves; using the store reports the problem.
        other => {
            worker::console_warn!("[fyrqo] {what}: the \"{}\" driver does not run on Workers", other.as_str());
            Ok(None)
        }
    }
}

/// A database of the `data` options on Workers: D1.
fn workers_db(o: &DriverOptions, what: &str, env: &worker::Env) -> Result<Option<Arc<dyn Database>>, String> {
    use fyrqo::data::Driver;
    match o.driver {
        Driver::D1 => {
            let name = binding(o, what)?;
            let d1 = env.d1(&name).map_err(|e| format!("{what}: binding {name}: {e}"))?;
            Ok(Some(Arc::new(D1(d1))))
        }
        other => {
            worker::console_warn!("[fyrqo] {what}: the \"{}\" driver does not run on Workers", other.as_str());
            Ok(None)
        }
    }
}

/// `ctx.kv`, `ctx.db`, `ctx.files` and the named stores from the `data` options, on Workers bindings.
fn with_data(mut builder: AppBuilder, data: fyrqo::data::DataOptions, env: &worker::Env) -> Result<AppBuilder, String> {
    use fyrqo::data::Driver;
    if let Some(kv) = data.kv.as_ref().map(|o| workers_kv(o, "data.kv", env)).transpose()?.flatten() {
        builder = builder.kv(kv);
    }
    if let Some(db) = data.db.as_ref().map(|o| workers_db(o, "data.db", env)).transpose()?.flatten() {
        builder = builder.db(db);
    }
    for (name, o) in data.kvs.iter().flatten() {
        let kv = workers_kv(o, &format!("data.kvs.{name}"), env)?;
        builder = builder.named_kv(name.clone(), kv.unwrap_or_else(|| Arc::new(fyrqo::data::MemoryKv::new())));
    }
    for (name, o) in data.dbs.iter().flatten() {
        if let Some(db) = workers_db(o, &format!("data.dbs.{name}"), env)? {
            builder = builder.named_db(name.clone(), db);
        }
    }
    if let Some(files) = &data.files {
        match files.driver {
            Driver::R2 => {
                let name = binding(files, "data.files")?;
                let bucket = env.bucket(&name).map_err(|e| format!("data.files: binding {name}: {e}"))?;
                builder = builder.files(Arc::new(R2(bucket)));
            }
            other => {
                worker::console_warn!("[fyrqo] data.files: the \"{}\" driver does not run on Workers", other.as_str())
            }
        }
    }
    Ok(builder)
}

fn text(body: &str, status: u16) -> fyrqo::Response {
    fyrqo::text(body.to_string(), status)
}

/// The app, built on first use (per isolate) and shared by the fetch handler and the channels object.
pub(crate) fn app_for(app: fn() -> AppBuilder, build_data: &Build, env: &worker::Env) -> Result<Rc<App>, String> {
    // An event starts outside every request, also after a trap that was no panic (a stack overflow).
    fyrqo::platform::forget_running();
    if let Some(a) = APP.with(|a| a.borrow().clone()) {
        return Ok(a);
    }
    events::log_panics();
    let a = Rc::new(build(app(), build_data, env)?);
    // For code outside every request (`init`, `onStart`, a task the app spawns): the Worker's bindings, no visitor.
    fyrqo::platform::set_current(Arc::new(WorkerPlatform::new(env.clone(), Waiter::Isolate)));
    events::forget_on_panic();
    APP.with(|slot| *slot.borrow_mut() = Some(a.clone()));
    Ok(a)
}

/// Serves one request: builds the app on the first one (per isolate), then dispatches.
pub async fn fetch(
    app: fn() -> AppBuilder,
    build_data: &Build,
    request: impl Into<Incoming>,
    env: worker::Env,
    ctx: worker::Context,
) -> fyrqo::Response {
    let Incoming(request) = request.into();
    let app = match app_for(app, build_data, &env) {
        Ok(a) => a,
        Err(e) => {
            worker::console_error!("[fyrqo] {e}");
            return text("Internal Server Error", 500);
        }
    };
    let client = request.headers().get("cf-connecting-ip").and_then(|v| v.to_str().ok()).map(str::to_string);
    let cf = request.extensions().get::<worker::Cf>().cloned();
    let (parts, body) = request.into_parts();
    let body = fyrqo::Body::stream(body.map(|r| r.map_err(|e| -> fyrqo::body::BoxError { e.to_string().into() })));
    let platform = Arc::new(WorkerPlatform { env, waiter: Waiter::Request(Rc::new(ctx)), cf, client });
    wire::outgoing(app.fetch(http::Request::from_parts(parts, body), platform).await)
}

/// Workers KV for `ctx.kv`: JSON values; `ttl` in seconds (KV's minimum is 60).
pub struct WorkersKv(pub worker::KvStore);

fn other(e: impl std::fmt::Display) -> fyrqo::Error {
    fyrqo::error::other(e.to_string())
}

/// `expirationTtl` in whole seconds: KV's minimum is 60.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn kv_ttl(seconds: f64) -> u64 {
    (seconds.ceil() as u64).max(60)
}

impl KvStore for WorkersKv {
    /// One write per second to a key, and no count.
    fn counts(&self) -> bool {
        false
    }
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            match self.0.get(key).text().await.map_err(other)? {
                Some(t) => fyrqo::data::decode(&t),
                None => Ok(Value::Null),
            }
        })
    }
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, ttl: Option<f64>) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            let mut put = self.0.put(key, fyrqo::data::encode(key, value)?).map_err(other)?;
            if let Some(t) = ttl {
                put = put.expiration_ttl(kv_ttl(t));
            }
            put.execute().await.map_err(other)
        })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move { self.0.delete(key).await.map_err(other) })
    }
}

/// D1 for `ctx.db`: rows as objects; `run` gives `{ changes, lastInsertRowid }`.
pub struct D1(pub worker::D1Database);

/// `sql` with its values as D1 takes them. `undefined` is `NULL` for `ctx.db`; D1 itself refuses it (`missing`).
fn statement(db: &D1, sql: &str, params: &[Value], missing: &JsValue) -> fyrqo::Result<worker::D1PreparedStatement> {
    fyrqo::data::scalars(params)?;
    let values: Vec<JsValue> = params
        .iter()
        .map(|p| match p {
            Value::Undefined => missing.clone(),
            Value::Null => JsValue::NULL,
            Value::Bool(b) => JsValue::from_f64(f64::from(u8::from(*b))),
            Value::Number(n) => JsValue::from_f64(*n),
            text => JsValue::from_str(&text.to_js_string()),
        })
        .collect();
    db.0.prepare(sql).bind(&values).map_err(other)
}

#[allow(clippy::cast_precision_loss)]
fn d1_run_result(meta: Option<worker::D1ResultMeta>) -> Value {
    let (changes, last) =
        meta.map_or((0.0, 0.0), |m| (m.changes.unwrap_or(0) as f64, m.last_row_id.unwrap_or(0) as f64));
    fyrqo::data::run_result(changes, last)
}

impl Database for D1 {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Vec<Value>>> {
        Box::pin(async move {
            let stmt = statement(self, sql, params, &JsValue::NULL)?;
            let rows: Vec<serde_json::Value> = stmt.all().await.map_err(other)?.results().map_err(other)?;
            Ok(rows.into_iter().map(Value::from).collect())
        })
    }
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            let stmt = statement(self, sql, params, &JsValue::NULL)?;
            Ok(d1_run_result(stmt.run().await.map_err(other)?.meta().map_err(other)?))
        })
    }
    fn dialect(&self) -> Option<&str> {
        Some("sqlite")
    }
    /// D1's own batch: one transaction, all or none.
    fn batch<'a>(
        &'a self,
        statements: &'a [fyrqo::data::SqlStatement],
    ) -> Option<BoxFuture<'a, fyrqo::Result<Vec<Value>>>> {
        Some(Box::pin(async move {
            if statements.is_empty() {
                return Ok(Vec::new());
            }
            let prepared = statements
                .iter()
                .map(|s| statement(self, &s.sql, &s.params, &JsValue::NULL))
                .collect::<fyrqo::Result<Vec<_>>>()?;
            let results = self.0.batch(prepared).await.map_err(other)?;
            results.into_iter().map(|r| r.meta().map(d1_run_result).map_err(other)).collect()
        }))
    }
}

/// `platform.env.KV`: string values, as Workers KV stores them.
pub struct RawWorkersKv(pub worker::KvStore);

impl RawKv for RawWorkersKv {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<Option<String>>> {
        Box::pin(async move { self.0.get(key).text().await.map_err(other) })
    }
    fn put<'a>(&'a self, key: &'a str, value: &'a str, ttl: Option<f64>) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            let mut put = self.0.put(key, value).map_err(other)?;
            if let Some(t) = ttl {
                put = put.expiration_ttl(kv_ttl(t));
            }
            put.execute().await.map_err(other)
        })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move { self.0.delete(key).await.map_err(other) })
    }
}

/// `meta` of a D1 result, under D1's own names.
#[allow(clippy::cast_precision_loss)]
fn d1_meta(meta: worker::D1ResultMeta) -> Value {
    let count = |n: Option<usize>| n.map(|n| n as f64).into();
    Value::object([
        ("duration", meta.duration.into()),
        ("changes", count(meta.changes)),
        ("last_row_id", meta.last_row_id.map(|n| n as f64).into()),
        ("changed_db", meta.changed_db.into()),
        ("size_after", count(meta.size_after)),
        ("rows_read", count(meta.rows_read)),
        ("rows_written", count(meta.rows_written)),
    ])
}

impl RawD1 for D1 {
    fn all<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            let result = statement(self, sql, params, &JsValue::UNDEFINED)?.all().await.map_err(other)?;
            let rows: Vec<serde_json::Value> = result.results().map_err(other)?;
            Ok(Value::object([
                ("results", Value::array(rows.into_iter().map(Value::from).collect())),
                ("success", Value::Bool(result.success())),
                ("meta", result.meta().map_err(other)?.map(d1_meta).into()),
            ]))
        })
    }
    fn first<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            let stmt = statement(self, sql, params, &JsValue::UNDEFINED)?;
            let row: Option<serde_json::Value> = stmt.first(None).await.map_err(other)?;
            Ok(row.map_or(Value::Null, Value::from))
        })
    }
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Value>> {
        // One and the same call in D1: `run()` gives the rows of a `RETURNING` too.
        RawD1::all(self, sql, params)
    }
}

/// `platform.env.FILES`: an R2 bucket, text bodies.
pub struct R2(pub worker::Bucket);

impl R2 {
    async fn store(&self, key: &str, body: &str, content_type: Option<&str>) -> fyrqo::Result<Option<worker::Object>> {
        let mut put = self.0.put(key, body.to_string());
        if let Some(t) = content_type {
            put = put.http_metadata(worker::HttpMetadata { content_type: Some(t.to_string()), ..Default::default() });
        }
        put.execute().await.map_err(other)
    }
}

/// What R2 says of an object, under its own names.
fn r2_object(o: &worker::Object) -> fyrqo::Result<Value> {
    let mut custom: Vec<_> = o.custom_metadata().map_err(other)?.into_iter().collect();
    custom.sort();
    let http = o.http_metadata();
    let http = [
        ("contentType", http.content_type),
        ("contentLanguage", http.content_language),
        ("contentDisposition", http.content_disposition),
        ("contentEncoding", http.content_encoding),
        ("cacheControl", http.cache_control),
    ];
    #[allow(clippy::cast_precision_loss)]
    let size = o.size() as f64;
    Ok(Value::object([
        ("key", Value::from(o.key())),
        ("version", Value::from(o.version())),
        ("size", Value::Number(size)),
        ("etag", Value::from(o.etag())),
        ("httpEtag", Value::from(o.http_etag())),
        ("httpMetadata", Value::object(http.into_iter().filter_map(|(k, v)| Some((k, Value::from(v?)))))),
        ("customMetadata", Value::object(custom.into_iter().map(|(k, v)| (k, Value::from(v))))),
    ]))
}

impl RawR2 for R2 {
    fn get_text<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<Option<String>>> {
        Box::pin(async move {
            let Some(object) = self.0.get(key).execute().await.map_err(other)? else { return Ok(None) };
            match object.body() {
                Some(body) => body.text().await.map(Some).map_err(other),
                None => Ok(Some(String::new())),
            }
        })
    }
    fn put<'a>(
        &'a self,
        key: &'a str,
        body: &'a str,
        content_type: Option<&'a str>,
    ) -> BoxFuture<'a, fyrqo::Result<Option<Value>>> {
        Box::pin(async move { self.store(key, body, content_type).await?.as_ref().map(r2_object).transpose() })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move { self.0.delete(key).await.map_err(other) })
    }
    fn head<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<Option<Value>>> {
        Box::pin(async move { self.0.head(key).await.map_err(other)?.as_ref().map(r2_object).transpose() })
    }
}

/// `platform.env.JOBS`: a queue producer, JSON bodies.
pub struct Queue(pub worker::Queue);

impl RawQueue for Queue {
    fn send<'a>(&'a self, body: &'a Value) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move { self.0.send(body.json_tree()?).await.map_err(other) })
    }
    fn send_batch<'a>(&'a self, bodies: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            let messages = bodies.iter().map(Value::json_tree).collect::<fyrqo::Result<Vec<_>>>()?;
            self.0.send_batch(messages).await.map(|_| ()).map_err(other)
        })
    }
}

/// `ctx.files` on R2: text bodies (`R2` also serves `platform.env.FILES`).
impl fyrqo::data::FileStore for R2 {
    fn get_text<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<Option<String>>> {
        RawR2::get_text(self, key)
    }
    fn put<'a>(
        &'a self,
        key: &'a str,
        body: &'a str,
        content_type: Option<&'a str>,
    ) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move { self.store(key, body, content_type).await.map(|_| ()) })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        RawR2::delete(self, key)
    }
    fn list<'a>(&'a self, prefix: &'a str) -> BoxFuture<'a, fyrqo::Result<Vec<String>>> {
        Box::pin(async move {
            let mut keys = Vec::new();
            let mut cursor: Option<String> = None;
            loop {
                let mut list = self.0.list().prefix(prefix);
                if let Some(c) = cursor.take() {
                    list = list.cursor(c);
                }
                let page = list.execute().await.map_err(other)?;
                keys.extend(page.objects().iter().map(worker::Object::key));
                match page.cursor().filter(|_| page.truncated()) {
                    Some(c) => cursor = Some(c),
                    None => break,
                }
            }
            keys.sort();
            Ok(keys)
        })
    }
}

/// Cached responses in Workers KV (`cache: { store: { driver: 'cloudflare-kv', binding, prefix } }`), under the
/// same prefix as the TS runtime (`cache:` unless the app names one). A copy leaves KV once it can't be served any
/// more. KV that fails (its limits for a day are used up) is logged once, until it works again: pages are rendered.
pub struct WorkersKvCache {
    kv: worker::KvStore,
    prefix: String,
    reads_fail: Cell<bool>,
    writes_fail: Cell<bool>,
}

impl WorkersKvCache {
    /// The cache in `kv`, its keys under `prefix` (`cache.store.prefix`) or the default.
    pub fn new(kv: worker::KvStore, prefix: Option<String>) -> Self {
        let prefix = prefix.unwrap_or_else(|| fyrqo::defaults::CACHE_KV_PREFIX.to_string());
        Self { kv, prefix, reads_fail: Cell::new(false), writes_fail: Cell::new(false) }
    }

    fn key(&self, key: &str) -> String {
        format!("{}{key}", self.prefix)
    }

    /// What KV answered, or `None` when it failed, logged unless it failed already.
    fn worked<T, E: std::fmt::Display>(failing: &Cell<bool>, does: &str, answer: Result<T, E>) -> Option<T> {
        match answer {
            Ok(value) => {
                failing.set(false);
                Some(value)
            }
            Err(e) => {
                if !failing.replace(true) {
                    worker::console_error!(
                        "[fyrqo] cache.store failed to {does}, so pages are rendered for each request until it works again: {e}"
                    );
                }
                None
            }
        }
    }

    async fn put(&self, key: &str, entry: fyrqo::cache::CacheEntry, ttl: Option<f64>) -> fyrqo::Result<()> {
        let text = serde_json::json!({
            "body": entry.body,
            "status": entry.status,
            "headers": entry.headers,
            "time": entry.time,
        });
        let mut put = self.kv.put(&self.key(key), text.to_string()).map_err(other)?;
        if let Some(t) = ttl {
            put = put.expiration_ttl(kv_ttl(t));
        }
        match put.execute().await.map_err(other) {
            // Another isolate wrote this key within the second, KV's limit for one key: its copy is as good.
            Err(e) if e.to_string().contains(" 429 ") => Ok(()),
            done => done,
        }
    }
}

impl fyrqo::cache::CacheStore for WorkersKvCache {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Option<fyrqo::cache::CacheEntry>> {
        Box::pin(async move {
            let answer = self.kv.get(&self.key(key)).text().await;
            let text = Self::worked(&self.reads_fail, "read", answer)??;
            let v: serde_json::Value = serde_json::from_str(&text).ok()?;
            Some(fyrqo::cache::CacheEntry {
                body: v.get("body")?.as_str()?.to_string(),
                status: u16::try_from(v.get("status")?.as_u64()?).ok()?,
                headers: v
                    .get("headers")?
                    .as_array()?
                    .iter()
                    .filter_map(|h| Some((h.get(0)?.as_str()?.to_string(), h.get(1)?.as_str()?.to_string())))
                    .collect(),
                time: v.get("time")?.as_f64()?,
            })
        })
    }
    fn set<'a>(&'a self, key: &'a str, entry: fyrqo::cache::CacheEntry) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            Self::worked(&self.writes_fail, "write", self.put(key, entry, None).await);
        })
    }
    fn set_with_ttl<'a>(&'a self, key: &'a str, entry: fyrqo::cache::CacheEntry, ttl: f64) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            Self::worked(&self.writes_fail, "write", self.put(key, entry, Some(ttl)).await);
        })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, ()> {
        Box::pin(async move {
            if let Err(e) = self.kv.delete(&self.key(key)).await {
                worker::console_error!("[fyrqo] cache.store failed to drop a copy: {e}");
            }
        })
    }
    fn keys(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async move {
            let prefix = self.prefix.as_str();
            let mut keys = Vec::new();
            let mut cursor: Option<String> = None;
            loop {
                let mut list = self.kv.list().prefix(prefix.to_string());
                if let Some(c) = cursor.take() {
                    list = list.cursor(c);
                }
                let page = match list.execute().await {
                    Ok(page) => page,
                    Err(e) => {
                        worker::console_error!("[fyrqo] cache.store failed to list its copies: {e}");
                        break;
                    }
                };
                keys.extend(page.keys.iter().map(|k| k.name[prefix.len()..].to_string()));
                match page.cursor.filter(|_| !page.list_complete) {
                    Some(c) => cursor = Some(c),
                    None => break,
                }
            }
            keys
        })
    }
}
