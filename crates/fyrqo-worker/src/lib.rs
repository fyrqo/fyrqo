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
//! };
//!
//! #[worker::event(fetch)]
//! async fn fetch(req: worker::HttpRequest, env: worker::Env, ctx: worker::Context) -> worker::Result<fyrqo::Response> {
//!     Ok(fyrqo_worker::fetch(app::app, &BUILD, req, env, ctx).await)
//! }
//! ```
//!
//! `ctx.kv` and `ctx.db` use Workers KV and D1 bindings (`data: { kv: { driver: 'cloudflare-kv',
//! binding: 'KV' }, db: { driver: 'd1', binding: 'DB' } }`). `FYRQO_MODE` can be a var.

#![cfg(target_arch = "wasm32")] // Workers only: an empty crate elsewhere.
#![allow(clippy::arc_with_non_send_sync)] // Wasm is single-threaded: Arc is only for the API.

use futures_util::StreamExt;
use fyrqo::data::{Database, DriverOptions, KvStore};
use fyrqo::{App, AppBuilder, BoxFuture, Platform, Value};
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

pub use worker;

/// The build's JSON files, embedded with `include_str!` (Workers have no file system).
pub struct Build {
    pub manifest: &'static str,
    pub options: &'static str,
    pub operations: Option<&'static str>,
    pub channels: Option<&'static str>,
}

/// The Workers platform: vars and secrets, `waitUntil`, `Date.now`, timers.
pub struct WorkerPlatform {
    env: worker::Env,
    ctx: Rc<worker::Context>,
    client: Option<String>,
}

impl Platform for WorkerPlatform {
    fn env(&self, name: &str) -> Option<String> {
        self.env.var(name).map(|v| v.to_string()).or_else(|_| self.env.secret(name).map(|v| v.to_string())).ok()
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.ctx.wait_until(task);
    }
    fn now_ms(&self) -> f64 {
        worker::js_sys::Date::now()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(worker::Delay::from(Duration::from_millis(ms)))
    }
    fn client_address(&self) -> Option<String> {
        self.client.clone()
    }
}

thread_local! {
    static APP: RefCell<Option<Rc<App>>> = const { RefCell::new(None) };
}

/// Builds the app from the generated routes and the embedded build data.
pub fn build(builder: AppBuilder, build: &Build, env: &worker::Env) -> Result<App, String> {
    let manifest = fyrqo::ClientManifest::from_json(build.manifest).map_err(|e| format!("manifest.json: {e}"))?;
    let options = fyrqo::AppOptions::from_json(build.options).map_err(|e| format!("options.json: {e}"))?;
    let mut builder = with_data(builder, options.data.clone().unwrap_or_default(), env)?;
    if let Some(ch) = build.channels {
        builder = builder.channel_schemas(serde_json::from_str(ch).map_err(|e| format!("channels.json: {e}"))?);
    }
    if let Some(ops) = build.operations {
        builder = builder.operations(serde_json::from_str(ops).map_err(|e| format!("operations.json: {e}"))?);
    }
    builder.manifest(manifest).options(options).build().map_err(|e| format!("app: {e}"))
}

/// `ctx.kv` / `ctx.db` from the `data` options, on Workers bindings.
fn with_data(mut builder: AppBuilder, data: fyrqo::data::DataOptions, env: &worker::Env) -> Result<AppBuilder, String> {
    use fyrqo::data::Driver;
    let binding = |d: &DriverOptions, what: &str| {
        d.binding.clone().ok_or_else(|| format!("data.{what}: the {} driver needs `binding`", d.driver.as_str()))
    };
    if let Some(kv) = &data.kv {
        match kv.driver {
            Driver::Memory => {}
            Driver::CloudflareKv => {
                let name = binding(kv, "kv")?;
                let store = env.kv(&name).map_err(|e| format!("data.kv: binding {name}: {e}"))?;
                builder = builder.kv(Arc::new(WorkersKv(store)));
            }
            // Like the TS runtime: the app still serves; using `ctx.kv` reports the problem.
            other => {
                worker::console_warn!("[fyrqo] data.kv: the \"{}\" driver does not run on Workers", other.as_str())
            }
        }
    }
    if let Some(db) = &data.db {
        match db.driver {
            Driver::D1 => {
                let name = binding(db, "db")?;
                let d1 = env.d1(&name).map_err(|e| format!("data.db: binding {name}: {e}"))?;
                builder = builder.db(Arc::new(D1(d1)));
            }
            other => {
                worker::console_warn!("[fyrqo] data.db: the \"{}\" driver does not run on Workers", other.as_str())
            }
        }
    }
    Ok(builder)
}

fn text(body: &str, status: u16) -> fyrqo::Response {
    fyrqo::text(body.to_string(), status)
}

/// Serves one request: builds the app on the first one (per isolate), then dispatches.
pub async fn fetch(
    app: fn() -> AppBuilder,
    build_data: &Build,
    request: worker::HttpRequest,
    env: worker::Env,
    ctx: worker::Context,
) -> fyrqo::Response {
    let existing = APP.with(|a| a.borrow().clone());
    let app = match existing {
        Some(a) => a,
        None => match build(app(), build_data, &env) {
            Ok(a) => {
                let a = Rc::new(a);
                APP.with(|slot| *slot.borrow_mut() = Some(a.clone()));
                a
            }
            Err(e) => {
                worker::console_error!("[fyrqo] {e}");
                return text("Internal Server Error", 500);
            }
        },
    };
    let client = request.headers().get("cf-connecting-ip").and_then(|v| v.to_str().ok()).map(str::to_string);
    let (parts, body) = request.into_parts();
    let body = fyrqo::Body::stream(body.map(|r| r.map_err(|e| -> fyrqo::body::BoxError { e.to_string().into() })));
    let platform = Arc::new(WorkerPlatform { env, ctx: Rc::new(ctx), client });
    app.fetch(http::Request::from_parts(parts, body), platform).await
}

/// Workers KV for `ctx.kv`: JSON values; `ttl` in seconds (KV's minimum is 60).
pub struct WorkersKv(pub worker::KvStore);

fn other(e: impl std::fmt::Display) -> fyrqo::Error {
    fyrqo::error::other(e.to_string())
}

impl KvStore for WorkersKv {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            match self.0.get(key).text().await.map_err(other)? {
                Some(t) => fyrqo::data::decode(&t),
                None => Ok(Value::Undefined),
            }
        })
    }
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, ttl: Option<f64>) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            let mut put = self.0.put(key, fyrqo::data::encode(value)?).map_err(other)?;
            if let Some(t) = ttl {
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                let secs = (t.ceil() as u64).max(60);
                put = put.expiration_ttl(secs);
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

fn bind(params: &[Value]) -> Vec<worker::wasm_bindgen::JsValue> {
    use worker::wasm_bindgen::JsValue;
    params
        .iter()
        .map(|p| match p {
            Value::Undefined | Value::Null => JsValue::NULL,
            Value::Bool(b) => JsValue::from_f64(if *b { 1.0 } else { 0.0 }),
            Value::Number(n) => JsValue::from_f64(*n),
            Value::String(s) => JsValue::from_str(s),
            other => JsValue::from_str(&other.to_json().unwrap_or_default()),
        })
        .collect()
}

impl Database for D1 {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Vec<Value>>> {
        Box::pin(async move {
            let stmt = self.0.prepare(sql).bind(&bind(params)).map_err(other)?;
            let rows: Vec<serde_json::Value> = stmt.all().await.map_err(other)?.results().map_err(other)?;
            Ok(rows.into_iter().map(Value::from).collect())
        })
    }
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            let stmt = self.0.prepare(sql).bind(&bind(params)).map_err(other)?;
            let meta = stmt.run().await.map_err(other)?.meta().map_err(other)?;
            #[allow(clippy::cast_precision_loss)]
            let (changes, last) =
                meta.map_or((0.0, 0.0), |m| (m.changes.unwrap_or(0) as f64, m.last_row_id.unwrap_or(0) as f64));
            Ok(Value::object([("changes", Value::Number(changes)), ("lastInsertRowid", Value::Number(last))]))
        })
    }
}
