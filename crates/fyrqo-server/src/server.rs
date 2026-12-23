//! The server pipeline, independent of sockets: the same steps as `@fyrqo/serve`'s
//! `createServer` — forwarded headers, request ids, health, body limit, static files, the app,
//! compression, logs, and drain state for graceful shutdown.

#[cfg(feature = "compression")]
use crate::compress::Compressor;
use crate::files::{Names, serve_file};
use crate::options::{ServeOptions, feature};
pub use crate::platform::ServerPlatform;
use crate::proxy::{Trust, client_address, trusted_forwarded, valid_host};
use crate::visitor::{Gone, while_here};
use bytes::Bytes;
use futures_util::{FutureExt, StreamExt};
use fyrqo::defaults as d;
use fyrqo::paths::PageFile;
use fyrqo::{Body, BoxFuture, Platform, Request, Response};
use http::{HeaderValue, header};
use std::collections::HashMap;
use std::panic::AssertUnwindSafe;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tokio_util::task::TaskTracker;

mod init;
mod internal;

/// What the listener knows of a request's connection.
#[derive(Clone, Debug, Default)]
pub struct Conn {
    /// The client's address: the socket's peer, or what its PROXY protocol header named.
    pub remote: Option<String>,
    /// A mutual-TLS connection's verified client certificate (`ctx.tls.peer`).
    pub peer: Option<Arc<fyrqo::spec::TlsPeer>>,
    /// The request came to the admin listener (`server.admin`): only the internal endpoints answer there.
    pub admin: bool,
}

/// Reads a variable of the server's `env`, or else of the process.
type ReadEnv<'a> = &'a (dyn Fn(&str) -> Option<String> + Sync);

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
    fn served(&self, _path: &str, _env: ReadEnv<'_>) -> bool {
        true
    }
    /// What the app knows of the prerendered page at `address`, before its file is sent: `None`, and the app answers.
    fn page(&self, _request: &http::request::Parts, address: &str, env: ReadEnv<'_>) -> Option<PageFile> {
        self.served(address, env).then(|| PageFile { path: address.to_string(), ..PageFile::default() })
    }
    /// `onStart` of the app's plugins and hooks (RFC 0031 §5): run before the server accepts connections.
    fn on_start(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(async { Ok(()) })
    }
    /// `onStop`, last first: run once the server has stopped accepting.
    fn on_stop(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, ()> {
        Box::pin(async {})
    }
    /// The app's jobs (`src/jobs`): the server runs them.
    fn jobs(&self) -> Option<Arc<fyrqo::jobs::Jobs>> {
        None
    }
    /// Ends the connections to the app's channels, each with its `leave`: a stop begins with it.
    fn close_channels(&self) -> BoxFuture<'_, ()> {
        Box::pin(async {})
    }
}

/// What the app's hooks get as `env`: the server's own over the variables of the process.
fn env_value(env: &HashMap<String, String>) -> fyrqo::Value {
    let own = env.iter().map(|(name, value)| (name.clone(), fyrqo::Value::str(value.as_str())));
    fyrqo::Value::object(fyrqo::platform::process_env().chain(own))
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
        Box::pin(fyrqo::App::init(self, env_value(env)))
    }
    fn served(&self, path: &str, env: ReadEnv<'_>) -> bool {
        self.served_with(path, env)
    }
    fn page(&self, request: &http::request::Parts, address: &str, env: ReadEnv<'_>) -> Option<PageFile> {
        self.page_file(request, address, env)
    }
    fn on_start(&self, env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        Box::pin(fyrqo::App::start(self, env_value(env)))
    }
    fn on_stop(&self, env: &HashMap<String, String>) -> BoxFuture<'static, ()> {
        let app = self.clone();
        let env = env_value(env);
        Box::pin(async move { app.stop(env).await })
    }
    fn jobs(&self) -> Option<Arc<fyrqo::jobs::Jobs>> {
        fyrqo::App::jobs(self).cloned()
    }
    fn close_channels(&self) -> BoxFuture<'_, ()> {
        Box::pin(fyrqo::App::close_channels(self))
    }
}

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

pub use crate::observe::redact_query;

pub struct Server {
    pub(crate) app: Arc<dyn Fetch>,
    pub(crate) options: ServeOptions,
    pub(crate) env: Arc<HashMap<String, String>>,
    /// What the `static` folder held at the start.
    names: Names,
    limit: u64,
    trust: Trust,
    /// A forwarded host that is not used is told once.
    told_host: std::sync::Once,
    #[cfg(feature = "compression")]
    compressor: Option<Compressor>,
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
    /// `server.admin`: the internal endpoints move to the admin listener.
    admin: bool,
    /// `reserve` and `queue` (RFC 0026): admission before the app; `None` with `reserve: 0`.
    capacity: Option<Arc<crate::capacity::Capacity>>,
    /// `telemetry`: the exporter, the share of new traces recorded, the send interval, and when counting began.
    pub(crate) telemetry: Option<Arc<Telemetry>>,
    /// Where the app's `init` stands.
    init: init::Init,
    /// `onStart` (RFC 0031 §5) is running: readiness says `starting`, and requests wait for `life_done`.
    life_starting: AtomicBool,
    life_done: tokio::sync::Notify,
    /// The client every request's `fetch` shares (RFC 0025).
    pub(crate) outbound: Arc<crate::outbound::Client>,
    logs: Option<LogWriter>,
    /// Whether the log is JSON: errors are lines of it too.
    json_log: bool,
    /// Where slow-request lines go (`profile.slow`): stderr by default.
    slow_log: crate::observe::SlowWriter,
    /// Query parameters whose values the access log never writes, lowercased.
    redact: Vec<String>,
    draining: AtomicBool,
    inflight: AtomicUsize,
    pub(crate) tasks: TaskTracker,
    sending: Arc<Sending>,
    /// The WebSockets, until the network has the last of each.
    pub(crate) sockets: TaskTracker,
    /// `FYRQO_TEST_KEY`: the test kit started this server, and its hooks answer this key.
    #[cfg(feature = "test")]
    pub(crate) test_key: Option<String>,
}

/// Whether an answer may never end, so that nothing waits for its end.
fn is_event_stream(response: &Response) -> bool {
    response.headers().get(header::CONTENT_TYPE).is_some_and(|t| t.as_bytes().starts_with(b"text/event-stream"))
}

/// Cancelling a request must make the same progress toward shutdown as answering it.
struct Inflight<'a>(&'a Server);

impl Drop for Inflight<'_> {
    fn drop(&mut self) {
        if self.0.inflight.fetch_sub(1, Ordering::SeqCst) == 1 {
            self.0.sending.less.notify_waiters();
        }
    }
}

/// The answers that are still made while they go out.
#[derive(Default)]
struct Sending {
    count: AtomicUsize,
    /// This count or the one of the requests in flight has reached 0.
    less: tokio::sync::Notify,
}

/// One of [`Sending`]: its body has it, and drops it at its end or when the client leaves.
struct Unsent(Arc<Sending>);

impl Unsent {
    fn new(sending: &Arc<Sending>) -> Unsent {
        sending.count.fetch_add(1, Ordering::SeqCst);
        Unsent(sending.clone())
    }
}

impl Drop for Unsent {
    fn drop(&mut self) {
        if self.0.count.fetch_sub(1, Ordering::SeqCst) == 1 {
            self.0.less.notify_waiters();
        }
    }
}

/// `telemetry` as the server runs it.
pub struct Telemetry {
    pub exporter: Arc<crate::otlp::Exporter>,
    pub sample: f64,
    pub interval: std::time::Duration,
    pub stop_timeout: std::time::Duration,
    pub since: u128,
}

/// A variable from the server's `env` bindings or the process, when set and not empty.
fn setting(options: &ServeOptions, name: &str) -> Option<String> {
    options.env.get(name).cloned().or_else(|| std::env::var(name).ok()).filter(|v| !v.is_empty())
}

/// `telemetry` from the options and the OpenTelemetry environment variables; `Err` when it can't run.
pub fn telemetry_of(options: &ServeOptions) -> Result<Option<Telemetry>, String> {
    if !cfg!(feature = "telemetry") {
        return Ok(None);
    }
    let Some(o) = feature(options.telemetry.as_ref()) else { return Ok(None) };
    let text = |k: &str| o.get(k).and_then(|v| v.as_str()).map(str::to_string);
    let endpoint = setting(options, d::OTEL_ENDPOINT_ENV)
        .or_else(|| text("endpoint"))
        .unwrap_or_else(|| d::OTLP_ENDPOINT.to_string());
    let given = crate::otlp::otel_headers(setting(options, d::OTEL_RESOURCE_ATTRIBUTES_ENV).as_deref());
    let service = setting(options, d::OTEL_SERVICE_NAME_ENV)
        .or_else(|| given.iter().rfind(|(key, name)| key == "service.name" && !name.is_empty()).map(|(_, n)| n.clone()))
        .or_else(|| text("serviceName"))
        .unwrap_or_else(|| d::TELEMETRY_SERVICE_NAME.to_string());
    let mut headers: Vec<(String, String)> = o
        .get("headers")
        .and_then(|v| v.as_object())
        .map(|h| h.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect())
        .unwrap_or_default();
    headers.extend(crate::otlp::otel_headers(setting(options, d::OTEL_HEADERS_ENV).as_deref()));
    let count = |k: &str, default: u64| o.get(k).and_then(serde_json::Value::as_u64).unwrap_or(default);
    Ok(Some(Telemetry {
        exporter: Arc::new(
            crate::otlp::Exporter::new(
                &endpoint,
                service.clone(),
                headers,
                count("batch", d::OTLP_BATCH),
                count("queue", d::OTLP_QUEUE),
            )?
            .named(&service, &given),
        ),
        sample: o.get("sample").and_then(serde_json::Value::as_f64).unwrap_or(d::TELEMETRY_SAMPLE as f64),
        interval: std::time::Duration::from_millis(count("interval", d::OTLP_INTERVAL)),
        stop_timeout: std::time::Duration::from_millis(count("stopTimeout", d::OTLP_STOP_TIMEOUT)),
        since: crate::otlp::now_nanos(),
    }))
}

fn too_large(limit: u64) -> Response {
    let mut r = fyrqo::schema::error_json(413, &format!("Request body is larger than {limit} bytes"));
    r.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
    r
}

impl Server {
    pub fn new(app: Arc<dyn Fetch>, options: ServeOptions) -> Server {
        let id_header = match options.request_id.as_ref().filter(|_| cfg!(feature = "request-id")) {
            Some(serde_json::Value::Bool(true)) => Some(d::REQUEST_ID_HEADER.to_string()),
            Some(serde_json::Value::Object(o)) => {
                Some(o.get("header").and_then(|v| v.as_str()).unwrap_or(d::REQUEST_ID_HEADER).to_string())
            }
            _ => None,
        };
        let health = feature(options.health.as_ref().filter(|_| cfg!(feature = "health")));
        let health_path =
            health.as_ref().map(|o| o.get("path").and_then(|v| v.as_str()).unwrap_or(d::HEALTH_PATH).to_string());
        let ready_path =
            health.as_ref().map(|o| o.get("readyPath").and_then(|v| v.as_str()).unwrap_or(d::READY_PATH).to_string());
        let metrics_option = feature(options.metrics.as_ref().filter(|_| cfg!(feature = "metrics")));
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
        let profile = feature(options.profile.as_ref().filter(|_| cfg!(feature = "profile"))).map(|o| {
            let token = setting(&options, d::PROFILE_TOKEN_ENV);
            let open = token.is_some() || crate::options::stage() == "dev";
            crate::profile::Profile {
                path: o.get("path").and_then(|v| v.as_str()).unwrap_or(d::PROFILE_PATH).to_string(),
                heap: open,
                cpu: open,
                cpu_max: o
                    .get("cpuMaxSeconds")
                    .and_then(serde_json::Value::as_u64)
                    .unwrap_or(d::PROFILE_CPU_MAX_SECONDS),
                timing: open,
                slow: o.get("slow").and_then(serde_json::Value::as_f64),
                token,
            }
        });
        let init = init::Init::new(app.has_init());
        let mut redact: Vec<String> = d::LOG_REDACT.iter().map(|n| n.to_ascii_lowercase()).collect();
        if let Some(extra) = feature(options.logs.as_ref().filter(|_| cfg!(feature = "logs")))
            .and_then(|o| o.get("redact").and_then(|v| v.as_array()).cloned())
        {
            redact.extend(extra.iter().filter_map(|v| v.as_str()).map(str::to_lowercase));
        }
        let mut json_log = false;
        let logs: Option<LogWriter> = feature(options.logs.as_ref().filter(|_| cfg!(feature = "logs"))).map(|o| {
            let text = o.get("format").and_then(|v| v.as_str()) == Some("text");
            json_log = !text;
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
        #[cfg(not(feature = "compression"))]
        if options.compression().is_some() {
            eprintln!(
                "[fyrqo] `server.compression` is set, but this server was built without the compression() plugin's Cargo feature: answers are not compressed"
            );
        }
        Server {
            #[cfg(feature = "test")]
            test_key: crate::test_hooks::start(&options, &app),
            app,
            env: Arc::new(options.env.clone()),
            names: options
                .r#static
                .as_ref()
                .and_then(|s| s.dir.as_ref())
                .map(|dir| Names::read(dir.as_ref()))
                .unwrap_or_default(),
            limit: options.limits.body_bytes.unwrap_or(d::BODY_LIMIT),
            trust: Trust::from_option(options.trust_proxy.as_ref()),
            told_host: std::sync::Once::new(),
            #[cfg(feature = "compression")]
            compressor: options.compression().map(|c| Compressor::new(&c)),
            id_header,
            health_path,
            ready_path,
            metrics,
            metrics_path,
            profile,
            admin: options.admin.is_some(),
            capacity: crate::capacity::Capacity::from_options(&options).map(Arc::new),
            telemetry: telemetry.map(Arc::new),
            init,
            life_starting: AtomicBool::new(false),
            life_done: tokio::sync::Notify::new(),
            outbound: Arc::new(crate::outbound::Client::new(options.fetch.as_ref())),
            logs,
            json_log,
            slow_log: crate::observe::stderr_writer(),
            redact,
            options,
            draining: AtomicBool::new(false),
            inflight: AtomicUsize::new(0),
            tasks: TaskTracker::new(),
            sending: Arc::default(),
            sockets: TaskTracker::new(),
        }
    }

    /// Replaces the log writer (tests, custom sinks).
    pub fn with_logs(mut self, write: impl Fn(&LogEntry) + Send + Sync + 'static) -> Server {
        self.logs = Some(Arc::new(write));
        self.json_log = false;
        self
    }

    /// Replaces where slow-request lines go (tests, custom sinks).
    pub fn with_slow_log(mut self, write: impl Fn(&crate::observe::SlowEntry) + Send + Sync + 'static) -> Server {
        self.slow_log = Arc::new(write);
        self
    }

    /// Runs the app's `onStart` (RFC 0031 §5): servers await it once every listener is open, and readiness says
    /// `starting` meanwhile; an `Err` stops the start.
    ///
    /// The app's one start is made now, with the server's `env`: a request the listeners take before the returned
    /// future runs awaits this start, never one of its own.
    pub fn on_start(&self) -> impl Future<Output = Result<(), String>> + '_ {
        fyrqo::platform::set_current(Arc::new(self.background()));
        self.life_starting.store(true, Ordering::SeqCst);
        let started = self.app.on_start(&self.env);
        async move {
            let started = started.await;
            self.life_starting.store(false, Ordering::SeqCst);
            self.life_done.notify_waiters();
            started
        }
    }

    /// Waits while `onStart` runs.
    async fn started(&self) {
        loop {
            let done = self.life_done.notified();
            if !self.life_starting.load(Ordering::SeqCst) {
                return;
            }
            done.await;
        }
    }

    /// Runs the app's `onStop`, last first: once the server is idle, before the open connections close.
    pub async fn on_stop(&self) {
        self.app.on_stop(&self.env).await;
    }

    /// The platform of work outside a request: `init`, and what a request's platform starts from.
    fn background(&self) -> ServerPlatform {
        let platform = ServerPlatform::background(self.env.clone(), self.tasks.clone(), self.outbound.clone());
        ServerPlatform { json_log: self.json_log, ..platform }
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
    /// Resolves when no request is in flight, no answer but an event stream is still made, and background tasks have
    /// finished.
    pub async fn idle(&self) {
        loop {
            let notified = self.sending.less.notified();
            if self.inflight() == 0 && self.sending.count.load(Ordering::SeqCst) == 0 {
                break;
            }
            notified.await;
        }
        self.tasks.close();
        self.tasks.wait().await;
    }

    /// Ends the connections to the app's channels, each with its `leave`.
    pub(crate) async fn close_channels(&self) {
        self.app.close_channels().await;
    }

    /// Sends the queued spans and the metrics to the collector (`telemetry`); nothing without it.
    pub async fn flush_telemetry(&self) {
        if let Some(t) = &self.telemetry {
            t.exporter.flush(self.counts(t)).await;
        }
    }

    /// The last send, once `onStop` has run: at most `telemetry.stopTimeout`, and no more than is `left` for the stop.
    pub async fn stop_telemetry(&self, left: std::time::Duration) {
        if let Some(t) = &self.telemetry {
            t.exporter.stop(left.min(t.stop_timeout), self.counts(t)).await;
        }
    }

    fn counts(&self, t: &Telemetry) -> Option<crate::otlp::Counts> {
        self.metrics.as_ref().map(|m| (m.snapshot(), self.inflight(), t.since))
    }

    /// How often `flush_telemetry` runs, when `telemetry` is on.
    pub fn telemetry_interval(&self) -> Option<std::time::Duration> {
        self.telemetry.as_ref().map(|t| t.interval)
    }

    /// Handles one request. `remote`: the socket peer address.
    pub async fn fetch(&self, request: Request, remote: Option<String>) -> Response {
        self.fetch_on(request, Conn { remote, ..Conn::default() }).await
    }

    /// Handles one request that came on `conn`.
    pub async fn fetch_on(&self, request: Request, conn: Conn) -> Response {
        let started = std::time::Instant::now();
        self.inflight.fetch_add(1, Ordering::SeqCst);
        let _inflight = Inflight(self);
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
            self.handle(request, conn, trace.as_ref().map(|t| t.trace_id.clone()), observe).await;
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
            t.exporter.record(crate::otlp::ServerSpan {
                trace: tr.clone(),
                // OpenTelemetry's HTTP conventions: `{method} {route}` when a route matched.
                name: if route.is_empty() { method.to_string() } else { format!("{method} {route}") },
                start: span_start,
                end: crate::otlp::now_nanos(),
                attributes,
                error: status >= 500,
            });
        }
        #[cfg(feature = "compression")]
        if let Some(c) = &self.compressor {
            response = c.compress(&method, &req_headers, response).await;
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
        if matches!(response.body(), Body::Stream(_)) && !is_event_stream(&response) {
            let unsent = Unsent::new(&self.sending);
            response = response.map(|body| match body {
                Body::Stream(chunks) => Body::stream(chunks.inspect(move |_| {
                    let _ = &unsent;
                })),
                body => body,
            });
        }
        response
    }

    /// A request's path and query as the logs write it: the query's secrets redacted.
    fn log_path(&self, path: &str) -> String {
        redact_query(path, &self.redact)
    }

    async fn handle(
        &self,
        request: Request,
        conn: Conn,
        trace_id: Option<String>,
        observe: fyrqo::timing::Observe,
    ) -> (Response, Option<String>, Option<String>, String) {
        let (mut parts, body) = request.into_parts();
        let remote = conn.remote.clone();
        let mut ip = remote.clone();
        let mut scheme = parts.uri.scheme_str().unwrap_or("http").to_string();
        let mut host = parts
            .uri
            .authority()
            .map(|a| a.to_string())
            .or_else(|| parts.headers.get(header::HOST).map(|h| h.to_str().unwrap_or_default().to_string()))
            .unwrap_or_else(|| "localhost".into());
        if self.trust != Trust::None {
            let standard = self.options.forwarded_headers.as_ref().is_some_and(|mode| mode.as_str() == "forwarded");
            let fwd = trusted_forwarded(&parts.headers, self.trust, standard);
            ip = client_address(&fwd, remote.as_deref(), self.trust);
            if let Some(p) = fwd.proto.filter(|p| p == "http" || p == "https") {
                scheme = p;
            }
            // An entry of `Forwarded` is the proxy's as a whole. `X-Forwarded-Host` passes through one that does not
            // know it.
            let asked = self.options.forwarded_host;
            if let Some(h) = fwd.host.filter(|h| valid_host(h)) {
                if standard || asked.unwrap_or(fyrqo::defaults::FORWARDED_HOST) {
                    host = h;
                } else if asked.is_none() && h != host {
                    self.told_host.call_once(|| {
                        eprintln!("[fyrqo] X-Forwarded-Host is {h} and Host is {host}: the server goes by Host, as a visitor can send the other one too. Set `server.forwardedHost: true` when your proxy writes it, or `false` to end this message.");
                    });
                }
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
        #[cfg(feature = "test")]
        if crate::test_hooks::claims(self, &path, &parts.headers) {
            return (crate::test_hooks::answer(self, &parts.method, &path, body).await, id, ip, log_path);
        }
        let read = parts.method == http::Method::GET || parts.method == http::Method::HEAD;
        // With an admin listener (`server.admin`), the internal endpoints answer there only, and nothing else does.
        if read
            && (!self.admin || conn.admin)
            && let Some(r) = self.internal(&parts, &path).await
        {
            return (r, id, ip, log_path);
        }
        if conn.admin {
            return (fyrqo::text("Not Found", 404), id, ip, log_path);
        }
        // Its channels are closed. The client tries again, and another server answers.
        if self.draining() && parts.method == http::Method::GET && path.starts_with(d::CHANNEL_PREFIX) {
            return (crate::capacity::busy(d::START_RETRY_AFTER), id, ip, log_path);
        }
        let gone = parts.extensions.remove::<Gone>().map(|visitor| visitor.0);
        // Past the internal endpoints, which answer at once: the reserve (RFC 0026). The permit is held until the
        // response is ready.
        let _permit = match &self.capacity {
            Some(c) => match while_here(gone.as_ref(), c.admit()).await {
                Some(Some(p)) => Some(p),
                Some(None) => {
                    let retry_after = self.options.retry_after.unwrap_or(d::CAPACITY_RETRY_AFTER);
                    return (crate::capacity::busy(retry_after), id, ip, log_path);
                }
                None => return (fyrqo::response::empty(499), id, ip, log_path),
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
            && let Some(file) = serve_file(
                &parts.method,
                &path,
                &search_of(&parts.uri),
                &parts.headers,
                (s, Some(&self.names)),
                &|address| {
                    let env = |name: &str| self.env.get(name).cloned().or_else(|| std::env::var(name).ok());
                    self.app.page(&parts, address, &env)
                },
            )
            .await
        {
            return (file, id, ip, log_path);
        }
        // `onStart` (RFC 0031 §5) and `init`: a request that comes in while they run waits. An `init` that failed keeps
        // the instance out of rotation until a later try works.
        let ready = async {
            self.started().await;
            self.ready().await
        };
        match while_here(gone.as_ref(), ready).await {
            Some(true) => {}
            Some(false) => {
                let mut r = fyrqo::schema::error_json(503, "Service Unavailable");
                r.headers_mut().insert(header::RETRY_AFTER, d::START_RETRY_AFTER.into());
                return (r, id, ip, log_path);
            }
            None => return (fyrqo::response::empty(499), id, ip, log_path),
        }
        let platform: Arc<dyn Platform> = Arc::new(ServerPlatform {
            client: ip.clone(),
            request_id: id.clone(),
            trace_id,
            observe,
            peer: conn.peer,
            gone,
            ..self.background()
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

/// The request's query string as `url.search` has it: `?a=1`, or empty.
fn search_of(uri: &http::Uri) -> String {
    uri.query().map_or(String::new(), |q| format!("?{q}"))
}
