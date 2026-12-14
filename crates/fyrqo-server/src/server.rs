//! The server pipeline, independent of sockets: the same steps as `@fyrqo/serve`'s
//! `createServer` — forwarded headers, request ids, health, body limit, static files, the app,
//! compression, logs, and drain state for graceful shutdown.

use crate::compress::Compressor;
use crate::files::serve_static;
use crate::options::{ServeOptions, feature};
use crate::proxy::{Trust, client_address, read_forwarded, valid_host};
use bytes::Bytes;
use futures_util::{FutureExt, StreamExt};
use fyrqo::defaults as d;
use fyrqo::{Body, BoxFuture, Platform, Request, Response};
use http::{HeaderValue, header};
use std::collections::HashMap;
use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tokio_util::task::TaskTracker;

/// Anything that answers requests: a [`fyrqo::App`], or a plain async function.
pub trait Fetch: Send + Sync + 'static {
    fn fetch(&self, request: Request, platform: Arc<dyn Platform>) -> BoxFuture<'static, Response>;
    /// Whether the app runs something before it answers requests (`init` in `src/hooks.ts`).
    fn has_init(&self) -> bool {
        false
    }
    /// Runs that once with the server's `env` bindings; every call awaits the same run.
    fn init(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
    /// Whether this deployment serves the page at `path` (its route lists): a prerendered page it doesn't is no file.
    fn served(&self, _path: &str, _env: &(dyn Fn(&str) -> Option<String> + Sync)) -> bool {
        true
    }
    /// The app's jobs (`src/jobs`): the server runs them.
    fn jobs(&self) -> Option<Arc<fyrqo::jobs::Jobs>> {
        None
    }
}

impl Fetch for fyrqo::App {
    fn fetch(&self, request: Request, platform: Arc<dyn Platform>) -> BoxFuture<'static, Response> {
        let app = self.clone();
        Box::pin(async move { app.fetch(request, platform).await })
    }
    fn has_init(&self) -> bool {
        fyrqo::App::has_init(self)
    }
    fn init(&self, env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        let env = fyrqo::Value::object(env.iter().map(|(k, v)| (k.clone(), fyrqo::Value::String(v.as_str().into()))));
        Box::pin(fyrqo::App::init(self, env))
    }
    fn served(&self, path: &str, env: &(dyn Fn(&str) -> Option<String> + Sync)) -> bool {
        self.served_with(path, env)
    }
    fn jobs(&self) -> Option<Arc<fyrqo::jobs::Jobs>> {
        fyrqo::App::jobs(self).cloned()
    }
}

/// Where `init` stands: readiness answers 503 until it is `READY`.
const STARTING: u8 = 0;
const READY: u8 = 1;
const FAILED: u8 = 2;

/// Wraps an async function as a [`Fetch`] app.
pub struct FetchFn<F>(pub F);

impl<F, Fut> Fetch for FetchFn<F>
where
    F: Fn(Request, Arc<dyn Platform>) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = Response> + Send + 'static,
{
    fn fetch(&self, request: Request, platform: Arc<dyn Platform>) -> BoxFuture<'static, Response> {
        Box::pin((self.0)(request, platform))
    }
}

/// The platform `fyrqo-server` gives apps: process env plus `env` bindings, tokio tasks.
pub struct ServerPlatform {
    pub env: Arc<HashMap<String, String>>,
    pub tasks: TaskTracker,
    pub client: Option<String>,
    /// This request's id (`requestId`), when the server makes them.
    pub request_id: Option<String>,
    /// The request's trace id, with `telemetry` on.
    pub trace_id: Option<String>,
    /// What the server wants told of this request (the matched route, the phases).
    pub observe: fyrqo::timing::Observe,
}

impl Platform for ServerPlatform {
    fn env(&self, name: &str) -> Option<String> {
        self.env.get(name).cloned().or_else(|| std::env::var(name).ok())
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.tasks.spawn(task);
    }
    fn now_ms(&self) -> f64 {
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(tokio::time::sleep(std::time::Duration::from_millis(ms)))
    }
    fn timer(&self, ms: u64, task: BoxFuture<'static, ()>) -> Option<fyrqo::platform::Cancel> {
        // Detached, not in `tasks`: a shutdown doesn't wait for the next refresh, it ends with the runtime.
        let handle = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
            task.await;
        });
        Some(Box::new(move || handle.abort()))
    }
    fn client_address(&self) -> Option<String> {
        self.client.clone()
    }
    fn request_id(&self) -> Option<String> {
        self.request_id.clone()
    }
    fn trace_id(&self) -> Option<String> {
        self.trace_id.clone()
    }
    fn can_upgrade(&self) -> bool {
        true
    }
    fn observe(&self) -> fyrqo::timing::Observe {
        self.observe
    }
}

/// One access log line.
#[derive(Debug, serde::Serialize)]
pub struct LogEntry {
    pub time: String,
    pub id: Option<String>,
    pub method: String,
    pub path: String,
    /// The matched route's pattern (`/blog/[slug]`), when one matched.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
    pub status: u16,
    pub ms: f64,
    pub ip: Option<String>,
    /// Which server wrote it: `rust` here, `js` from `fyrqo/serve`.
    pub runtime: &'static str,
    /// With `telemetry` on: the request's trace and its server span.
    #[serde(rename = "traceId", skip_serializing_if = "Option::is_none")]
    pub trace_id: Option<String>,
    #[serde(rename = "spanId", skip_serializing_if = "Option::is_none")]
    pub span_id: Option<String>,
}

type LogWriter = Arc<dyn Fn(&LogEntry) + Send + Sync>;

/// Now in ISO 8601 with milliseconds, as `fyrqo/serve` writes it.
fn now_iso() -> String {
    fyrqo::js::iso_string(
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64),
    )
}

/// `path?query` with the values of the named query parameters (lowercase) replaced; the rest is kept byte for byte.
pub fn redact_query(target: &str, names: &[String]) -> String {
    let Some((path, query)) = target.split_once('?') else { return target.to_string() };
    if names.is_empty() {
        return target.to_string();
    }
    let parts: Vec<String> = query
        .split('&')
        .map(|part| match part.split_once('=') {
            Some((raw, _)) => {
                let spaced = raw.replace('+', " ");
                let name = fyrqo::router::decode_uri_component(&spaced).unwrap_or(spaced).to_lowercase();
                if names.contains(&name) { format!("{raw}={}", d::LOG_REDACTED) } else { part.to_string() }
            }
            None => part.to_string(),
        })
        .collect();
    format!("{path}?{}", parts.join("&"))
}

pub struct Server {
    pub(crate) app: Arc<dyn Fetch>,
    pub(crate) options: ServeOptions,
    pub(crate) env: Arc<HashMap<String, String>>,
    limit: u64,
    trust: Trust,
    compressor: Option<Compressor>,
    immutable_prefix: String,
    id_header: Option<String>,
    health_path: Option<String>,
    /// `health.readyPath`: 503 until `init` has run, and while draining.
    ready_path: Option<String>,
    /// What the server counts (with `metrics` or `telemetry` on).
    metrics: Option<crate::metrics::Metrics>,
    /// `metrics`: where a scraper reads them, and `FYRQO_METRICS_TOKEN` when set.
    metrics_path: Option<(String, Option<String>)>,
    /// `profile`: memory readings and heap profiles.
    profile: Option<crate::profile::Profile>,
    /// `reserve` and `queue` (RFC 0026): admission before the app; `None` with `reserve: 0`.
    capacity: Option<Arc<crate::capacity::Capacity>>,
    /// `telemetry`: the exporter, the share of new traces recorded, the send interval, and when counting began.
    pub(crate) telemetry: Option<Telemetry>,
    state: std::sync::atomic::AtomicU8,
    logs: Option<LogWriter>,
    /// Where slow-request lines go (`profile.slow`): stderr by default.
    slow_log: crate::observe::SlowWriter,
    /// Query parameters whose values the access log never writes, lowercased.
    redact: Vec<String>,
    draining: AtomicBool,
    inflight: AtomicUsize,
    pub(crate) tasks: TaskTracker,
    idle: tokio::sync::Notify,
}

/// `telemetry` as the server runs it.
pub struct Telemetry {
    pub exporter: crate::otlp::Exporter,
    pub sample: f64,
    pub interval: std::time::Duration,
    pub since: u128,
}

/// A variable from the server's `env` bindings or the process, when set and not empty.
fn setting(options: &ServeOptions, name: &str) -> Option<String> {
    options.env.get(name).cloned().or_else(|| std::env::var(name).ok()).filter(|v| !v.is_empty())
}

/// `telemetry` from the options and the OpenTelemetry environment variables; `Err` when it can't run.
pub fn telemetry_of(options: &ServeOptions) -> Result<Option<Telemetry>, String> {
    let Some(o) = feature(options.telemetry.as_ref()) else { return Ok(None) };
    let text = |k: &str| o.get(k).and_then(|v| v.as_str()).map(str::to_string);
    let endpoint = setting(options, d::OTEL_ENDPOINT_ENV)
        .or_else(|| text("endpoint"))
        .unwrap_or_else(|| d::OTLP_ENDPOINT.to_string());
    let service = setting(options, d::OTEL_SERVICE_NAME_ENV)
        .or_else(|| text("serviceName"))
        .unwrap_or_else(|| d::TELEMETRY_SERVICE_NAME.to_string());
    let mut headers: Vec<(String, String)> = o
        .get("headers")
        .and_then(|v| v.as_object())
        .map(|h| h.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect())
        .unwrap_or_default();
    headers.extend(crate::otlp::otel_headers(setting(options, d::OTEL_HEADERS_ENV).as_deref()));
    Ok(Some(Telemetry {
        exporter: crate::otlp::Exporter::new(&endpoint, service, headers)?,
        sample: o.get("sample").and_then(serde_json::Value::as_f64).unwrap_or(d::TELEMETRY_SAMPLE as f64),
        interval: std::time::Duration::from_millis(
            o.get("interval").and_then(serde_json::Value::as_u64).unwrap_or(d::OTLP_INTERVAL),
        ),
        since: crate::otlp::now_nanos(),
    }))
}

fn too_large(limit: u64) -> Response {
    let mut r = fyrqo::json_status(
        &serde_json::json!({ "status": 413, "message": format!("Request body is larger than {limit} bytes") }),
        413,
    );
    r.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
    r
}

impl Server {
    pub fn new(app: Arc<dyn Fetch>, options: ServeOptions) -> Server {
        let id_header = match &options.request_id {
            Some(serde_json::Value::Bool(true)) => Some(d::REQUEST_ID_HEADER.to_string()),
            Some(serde_json::Value::Object(o)) => {
                Some(o.get("header").and_then(|v| v.as_str()).unwrap_or(d::REQUEST_ID_HEADER).to_string())
            }
            _ => None,
        };
        let health = feature(options.health.as_ref());
        let health_path =
            health.as_ref().map(|o| o.get("path").and_then(|v| v.as_str()).unwrap_or(d::HEALTH_PATH).to_string());
        let ready_path =
            health.as_ref().map(|o| o.get("readyPath").and_then(|v| v.as_str()).unwrap_or(d::READY_PATH).to_string());
        let metrics_option = feature(options.metrics.as_ref());
        let telemetry = match telemetry_of(&options) {
            Ok(t) => t,
            Err(e) => {
                // `serve()` refuses to start with this; a server made by hand reports it and goes on without.
                eprintln!("[fyrqo] {e}");
                None
            }
        };
        let metrics = (metrics_option.is_some() || telemetry.is_some()).then(|| {
            let buckets = metrics_option
                .as_ref()
                .and_then(|o| o.get("buckets"))
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(serde_json::Value::as_f64).collect())
                .unwrap_or_else(|| d::METRICS_BUCKETS.to_vec());
            crate::metrics::Metrics::new(buckets)
        });
        let metrics_path = metrics_option.map(|o| {
            let path = o.get("path").and_then(|v| v.as_str()).unwrap_or(d::METRICS_PATH).to_string();
            (path, setting(&options, d::METRICS_TOKEN_ENV))
        });
        let profile = feature(options.profile.as_ref()).map(|o| {
            let token = setting(&options, d::PROFILE_TOKEN_ENV);
            let open = token.is_some() || crate::options::stage() == "dev";
            crate::profile::Profile {
                path: o.get("path").and_then(|v| v.as_str()).unwrap_or(d::PROFILE_PATH).to_string(),
                heap: open,
                timing: open,
                slow: o.get("slow").and_then(serde_json::Value::as_f64),
                token,
            }
        });
        let state = if app.has_init() { STARTING } else { READY };
        let mut redact: Vec<String> = d::LOG_REDACT.iter().map(|n| n.to_ascii_lowercase()).collect();
        if let Some(extra) =
            feature(options.logs.as_ref()).and_then(|o| o.get("redact").and_then(|v| v.as_array()).cloned())
        {
            redact.extend(extra.iter().filter_map(|v| v.as_str()).map(str::to_lowercase));
        }
        let logs: Option<LogWriter> = feature(options.logs.as_ref()).map(|o| {
            let text = o.get("format").and_then(|v| v.as_str()) == Some("text");
            Arc::new(move |e: &LogEntry| {
                if text {
                    println!(
                        "{} {} {} {}ms{}",
                        e.method,
                        e.path,
                        e.status,
                        e.ms,
                        e.id.as_ref().map(|i| format!(" {i}")).unwrap_or_default()
                    );
                } else {
                    println!("{}", serde_json::to_string(e).unwrap_or_default());
                }
            }) as LogWriter
        });
        Server {
            app,
            env: Arc::new(options.env.clone()),
            limit: options.limits.body_bytes.unwrap_or(d::BODY_LIMIT),
            trust: Trust::from_option(options.trust_proxy.as_ref()),
            compressor: options.compression().map(|c| Compressor::new(&c)),
            immutable_prefix: options
                .r#static
                .as_ref()
                .and_then(|s| s.immutable_prefix.clone())
                .unwrap_or_else(|| d::ASSETS_PREFIX.to_string()),
            id_header,
            health_path,
            ready_path,
            metrics,
            metrics_path,
            profile,
            capacity: crate::capacity::Capacity::from_options(&options).map(Arc::new),
            telemetry,
            state: std::sync::atomic::AtomicU8::new(state),
            logs,
            slow_log: crate::observe::stderr_writer(),
            redact,
            options,
            draining: AtomicBool::new(false),
            inflight: AtomicUsize::new(0),
            tasks: TaskTracker::new(),
            idle: tokio::sync::Notify::new(),
        }
    }

    /// Replaces the log writer (tests, custom sinks).
    pub fn with_logs(mut self, write: impl Fn(&LogEntry) + Send + Sync + 'static) -> Server {
        self.logs = Some(Arc::new(write));
        self
    }

    /// Replaces where slow-request lines go (tests, custom sinks).
    pub fn with_slow_log(mut self, write: impl Fn(&crate::observe::SlowEntry) + Send + Sync + 'static) -> Server {
        self.slow_log = Arc::new(write);
        self
    }

    /// Runs the app's `init` (once; later calls await the same run) and records how it went.
    pub async fn start(&self) -> bool {
        if self.state.load(Ordering::SeqCst) == READY {
            return true;
        }
        let ok = match self.app.init(&self.env).await {
            Ok(()) => true,
            Err(e) => {
                // Logged once: later callers find FAILED and don't run it again.
                if self.state.swap(FAILED, Ordering::SeqCst) != FAILED {
                    eprintln!("[fyrqo] init failed: {e}");
                }
                false
            }
        };
        if ok {
            self.state.store(READY, Ordering::SeqCst);
        }
        ok
    }

    pub fn draining(&self) -> bool {
        self.draining.load(Ordering::SeqCst)
    }
    pub fn drain(&self) {
        self.draining.store(true, Ordering::SeqCst);
    }
    pub fn inflight(&self) -> usize {
        self.inflight.load(Ordering::SeqCst)
    }
    /// The admission state (`reserve`, `queue`): `serve` measures the CPU into it; tests set its limit.
    pub fn capacity(&self) -> Option<&Arc<crate::capacity::Capacity>> {
        self.capacity.as_ref()
    }
    /// Resolves when no request is in flight and background tasks have finished.
    pub async fn idle(&self) {
        loop {
            let notified = self.idle.notified();
            if self.inflight() == 0 {
                break;
            }
            notified.await;
        }
        self.tasks.close();
        self.tasks.wait().await;
        // What is left goes to the collector before the process ends.
        self.flush_telemetry().await;
    }

    /// Sends the queued spans and the metrics to the collector (`telemetry`); nothing without it.
    pub async fn flush_telemetry(&self) {
        if let Some(t) = &self.telemetry {
            let metrics = self.metrics.as_ref().map(|m| (m.snapshot(), self.inflight(), t.since));
            t.exporter.flush(metrics).await;
        }
    }

    /// How often `flush_telemetry` runs, when `telemetry` is on.
    pub fn telemetry_interval(&self) -> Option<std::time::Duration> {
        self.telemetry.as_ref().map(|t| t.interval)
    }

    /// Handles one request. `remote`: the socket peer address.
    pub async fn fetch(&self, request: Request, remote: Option<String>) -> Response {
        let started = std::time::Instant::now();
        self.inflight.fetch_add(1, Ordering::SeqCst);
        let method = request.method().clone();
        let req_headers = request.headers().clone();
        let trace = self.telemetry.as_ref().map(|t| {
            let header = request.headers().get("traceparent").and_then(|v| v.to_str().ok());
            crate::trace::trace_for(header, t.sample)
        });
        let span_start = crate::otlp::now_nanos();
        let span_facts = trace.as_ref().map(|_| {
            let h = request.headers();
            let text = |k: http::HeaderName| h.get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
            (
                request.uri().scheme_str().unwrap_or("http").to_string(),
                text(header::HOST).unwrap_or_default(),
                text(header::USER_AGENT),
            )
        });
        // `Server-Timing` for this request; the phases are measured for it, and for every request with `slow`.
        let timed = crate::observe::timing_allowed(self.profile.as_ref(), &req_headers);
        let slow = self.profile.as_ref().and_then(|p| p.slow);
        // The route is asked for only where it is used: nothing extra on a response nobody counts or logs.
        let route_used = self.metrics.is_some() || self.telemetry.is_some() || self.logs.is_some() || slow.is_some();
        let observe = fyrqo::timing::Observe { route: route_used, timing: timed || slow.is_some() };
        let (mut response, id, ip, path) =
            self.handle(request, remote, trace.as_ref().map(|t| t.trace_id.clone()), observe).await;
        let (route, entries) = crate::observe::told(&mut response);
        if let (Some(t), Some(tr), Some((scheme, host, agent))) = (&self.telemetry, &trace, span_facts)
            && response.status() != http::StatusCode::SWITCHING_PROTOCOLS
        {
            let status = response.status().as_u16();
            let mut attributes = vec![("http.request.method", serde_json::json!(method.as_str()))];
            if !route.is_empty() {
                attributes.push(("http.route", serde_json::json!(route)));
            }
            attributes.extend([
                ("url.path", serde_json::json!(path.split('?').next().unwrap_or(&path))),
                ("url.scheme", serde_json::json!(scheme)),
                ("server.address", serde_json::json!(host.rsplit_once(':').map_or(host.as_str(), |(h, _)| h))),
                ("http.response.status_code", serde_json::json!(status)),
            ]);
            if let Some(ip) = &ip {
                attributes.push(("client.address", serde_json::json!(ip)));
            }
            if let Some(a) = agent {
                attributes.push(("user_agent.original", serde_json::json!(a)));
            }
            let full = t.exporter.record(crate::otlp::ServerSpan {
                trace: tr.clone(),
                // OpenTelemetry's HTTP conventions: `{method} {route}` when a route matched.
                name: if route.is_empty() { method.to_string() } else { format!("{method} {route}") },
                start: span_start,
                end: crate::otlp::now_nanos(),
                attributes,
                error: status >= 500,
            });
            if full {
                self.flush_telemetry().await;
            }
        }
        if let Some(c) = &self.compressor {
            response = c.compress(&method, &path, &req_headers, response, &self.immutable_prefix).await;
        }
        if let (Some(id), Some(h)) = (&id, &self.id_header)
            && let (Ok(k), Ok(v)) = (http::HeaderName::try_from(h.as_str()), HeaderValue::from_str(id))
        {
            response.headers_mut().insert(k, v);
        }
        if self.draining() {
            response.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
        }
        if let Some(m) = &self.metrics {
            let bare = path.split('?').next().unwrap_or(&path);
            // The checks themselves are not traffic, and an upgraded WebSocket is not a response.
            let check = self.metrics_path.as_ref().is_some_and(|(mp, _)| bare == mp)
                || self.profile.as_ref().is_some_and(|p| bare == p.path)
                || Some(bare) == self.health_path.as_deref()
                || Some(bare) == self.ready_path.as_deref();
            if !check && response.status() != http::StatusCode::SWITCHING_PROTOCOLS {
                let cache = response.headers().get(fyrqo::defaults::CACHE_STATE_HEADER).and_then(|v| v.to_str().ok());
                m.observe(method.as_str(), &route, response.status().as_u16(), started.elapsed().as_secs_f64(), cache);
            }
        }
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        if timed {
            crate::observe::add_server_timing(&mut response, &entries, ms);
        }
        let status = response.status().as_u16();
        if let Some(limit) = slow
            && ms > limit
        {
            let path = self.log_path(&path);
            let e = crate::observe::SlowEntry::new(now_iso(), id.clone(), method.as_str(), path, &route, status);
            (self.slow_log)(&e.with_times(&entries, ms));
        }
        if let Some(log) = &self.logs {
            log(&LogEntry {
                time: now_iso(),
                id,
                method: method.to_string(),
                path: self.log_path(&path),
                route: (!route.is_empty()).then_some(route),
                status,
                ms: (ms * 10.0).round() / 10.0,
                ip,
                runtime: "rust",
                trace_id: trace.as_ref().map(|t| t.trace_id.clone()),
                span_id: trace.as_ref().map(|t| t.span_id.clone()),
            });
        }
        if self.inflight.fetch_sub(1, Ordering::SeqCst) == 1 {
            self.idle.notify_waiters();
        }
        response
    }

    /// A request's path and query as the logs write it: the query's secrets redacted.
    fn log_path(&self, path: &str) -> String {
        redact_query(path, &self.redact)
    }

    /// The profile endpoint: readings as JSON, or with `?heap`, the heap profile since the last one. 404 without the
    /// token when one is set; heap profiles outside `dev` only with one (`fyrqo/serve` answers the same).
    /// The files it reads (`/proc`, the profiler's) are read on the blocking pool, never on a worker thread.
    async fn profile_response(&self, p: &crate::profile::Profile, parts: &http::request::Parts) -> Response {
        let auth = parts.headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
        if let Some(t) = &p.token
            && !fyrqo::random::same_secret(auth, &format!("Bearer {t}"))
        {
            return fyrqo::text("Not Found", 404);
        }
        let heap = parts.uri.query().is_some_and(|q| q.split('&').any(|kv| kv.split('=').next() == Some("heap")));
        let mut r = if !heap {
            let readings = tokio::task::spawn_blocking(crate::profile::readings)
                .await
                .unwrap_or_else(|_| serde_json::json!({ "runtime": "rust" }));
            fyrqo::json_status(&readings, 200)
        } else if !p.heap {
            fyrqo::text("Heap snapshots need FYRQO_PROFILE_TOKEN outside dev.", 404)
        } else if let Some(text) = tokio::task::spawn_blocking(crate::profile::heap_profile).await.ok().flatten() {
            let mut r = fyrqo::text(text, 200);
            r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
            let name = format!(
                "attachment; filename=\"fyrqo-rust-{}.dhat.json\"",
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis())
            );
            if let Ok(v) = HeaderValue::from_str(&name) {
                r.headers_mut().insert(header::CONTENT_DISPOSITION, v);
            }
            r
        } else {
            fyrqo::text(
                "Heap snapshots are not available on rust without `server.profile.heap` (a profiling build).",
                404,
            )
        };
        r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        r
    }

    async fn handle(
        &self,
        request: Request,
        remote: Option<String>,
        trace_id: Option<String>,
        observe: fyrqo::timing::Observe,
    ) -> (Response, Option<String>, Option<String>, String) {
        let (mut parts, body) = request.into_parts();
        let mut ip = remote.clone();
        let mut scheme = parts.uri.scheme_str().unwrap_or("http").to_string();
        let mut host = parts
            .uri
            .authority()
            .map(|a| a.to_string())
            .or_else(|| parts.headers.get(header::HOST).map(|h| h.to_str().unwrap_or_default().to_string()))
            .unwrap_or_else(|| "localhost".into());
        if self.trust != Trust::None {
            let fwd = read_forwarded(&parts.headers);
            ip = client_address(&fwd, remote.as_deref(), self.trust);
            if let Some(p) = fwd.proto.filter(|p| p == "http" || p == "https") {
                scheme = p;
            }
            if let Some(h) = fwd.host.filter(|h| valid_host(h)) {
                host = h;
            }
        }
        let path_and_query = parts.uri.path_and_query().map_or("/", |p| p.as_str()).to_string();
        // Built part by part, never parsed from a string: the path always comes from the request
        // line, whatever `Host` or a forwarded host holds.
        let uri = http::Uri::builder()
            .scheme(scheme.as_str())
            .authority(host.as_str())
            .path_and_query(path_and_query.as_str())
            .build()
            .ok()
            .filter(|_| valid_host(&host));
        let bad_host = uri.is_none();
        if let Some(uri) = uri {
            parts.uri = uri;
        }
        let path = parts.uri.path().to_string();
        let log_path = path_and_query.clone();
        let id = self.id_header.as_ref().map(|h| {
            let incoming = if self.trust == Trust::None {
                None
            } else {
                parts.headers.get(h.as_str()).and_then(|v| v.to_str().ok())
            };
            match incoming.filter(|v| fyrqo::http_rules::is_request_id(v)) {
                Some(v) => v.to_string(),
                None => uuid::Uuid::new_v4().to_string(),
            }
        });
        if bad_host {
            return (fyrqo::text("Bad Request: invalid Host header", 400), id, ip, log_path);
        }
        if let Some(hp) = &self.health_path
            && path == *hp
            && (parts.method == http::Method::GET || parts.method == http::Method::HEAD)
        {
            let draining = self.draining();
            let mut r = fyrqo::json_status(
                &serde_json::json!({ "status": if draining { "draining" } else { "ok" } }),
                if draining { 503 } else { 200 },
            );
            r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            return (r, id, ip, log_path);
        }
        let read = parts.method == http::Method::GET || parts.method == http::Method::HEAD;
        if read && self.ready_path.as_deref() == Some(path.as_str()) {
            let status = if self.draining() {
                "draining"
            } else {
                match self.state.load(Ordering::SeqCst) {
                    READY => "ready",
                    FAILED => "failed",
                    _ => "starting",
                }
            };
            let mut r =
                fyrqo::json_status(&serde_json::json!({ "status": status }), if status == "ready" { 200 } else { 503 });
            r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            return (r, id, ip, log_path);
        }
        if let Some(p) = &self.profile
            && read
            && path == p.path
        {
            return (self.profile_response(p, &parts).await, id, ip, log_path);
        }
        if let (Some(m), Some((mp, token))) = (&self.metrics, &self.metrics_path)
            && read
            && path == *mp
        {
            let auth = parts.headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
            // Not found rather than unauthorized: the endpoint does not say it is there.
            if let Some(t) = token
                && !fyrqo::random::same_secret(auth, &format!("Bearer {t}"))
            {
                return (fyrqo::text("Not Found", 404), id, ip, log_path);
            }
            let mut r = Response::new(fyrqo::Body::from(m.text(self.inflight())));
            r.headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; version=0.0.4; charset=utf-8"));
            r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            return (r, id, ip, log_path);
        }
        // Past the internal endpoints, which answer at once: the reserve (RFC 0026). The permit is held until the
        // response is ready.
        let _permit = match &self.capacity {
            Some(c) => match c.admit().await {
                Some(p) => Some(p),
                None => return (crate::capacity::busy(), id, ip, log_path),
            },
            None => None,
        };
        // Body size: refuse declared oversize bodies up front; count streamed ones as they come.
        let declared =
            parts.headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
        if declared.is_some_and(|n| n > self.limit) {
            return (too_large(self.limit), id, ip, log_path);
        }
        let exceeded = Arc::new(AtomicBool::new(false));
        let body = match body {
            Body::Stream(s) => {
                let limit = self.limit;
                let flag = exceeded.clone();
                let mut seen = 0u64;
                Body::stream(s.map(move |chunk| {
                    let chunk = chunk?;
                    seen += chunk.len() as u64;
                    if seen > limit {
                        flag.store(true, Ordering::SeqCst);
                        return Err::<Bytes, fyrqo::body::BoxError>(format!("Request body over {limit} bytes").into());
                    }
                    Ok(chunk)
                }))
            }
            other => other,
        };
        if let Some(s) = &self.options.r#static
            && s.dir.as_deref().is_some_and(|d| !d.is_empty())
            && let Some(file) = serve_static(&parts.method, &path, &parts.headers, s, &|page| {
                self.app.served(page, &|name| self.env.get(name).cloned().or_else(|| std::env::var(name).ok()))
            })
            .await
        {
            return (file, id, ip, log_path);
        }
        // `init`: a request that comes in while it runs waits; one that failed keeps the instance out of rotation.
        if self.state.load(Ordering::SeqCst) != READY && !self.start().await {
            let mut r =
                fyrqo::json_status(&serde_json::json!({ "status": 503, "message": "Service Unavailable" }), 503);
            r.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("5"));
            return (r, id, ip, log_path);
        }
        let platform: Arc<dyn Platform> = Arc::new(ServerPlatform {
            env: self.env.clone(),
            tasks: self.tasks.clone(),
            client: ip.clone(),
            request_id: id.clone(),
            trace_id,
            observe,
        });
        let request = http::Request::from_parts(parts, body);
        let response = match AssertUnwindSafe(self.app.fetch(request, platform)).catch_unwind().await {
            Ok(r) => r,
            Err(_) => {
                eprintln!("[fyrqo] the app panicked");
                fyrqo::text("Internal Server Error", 500)
            }
        };
        if exceeded.load(Ordering::SeqCst) {
            return (too_large(self.limit), id, ip, log_path);
        }
        (response, id, ip, log_path)
    }
}

#[cfg(test)]
mod log_tests {
    use super::redact_query;

    #[test]
    fn secrets_in_the_query_are_redacted_in_any_case() {
        let names: Vec<String> =
            fyrqo::defaults::LOG_REDACT.iter().map(|n| n.to_string()).chain(["email".to_string()]).collect();
        assert_eq!(
            redact_query("/cb?code=abc&state=s1&Access_Token=t&email=a%40b&page=2&flag", &names),
            "/cb?code=[redacted]&state=s1&Access_Token=[redacted]&email=[redacted]&page=2&flag"
        );
        assert_eq!(redact_query("/plain", &names), "/plain");
    }
}
