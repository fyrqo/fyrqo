//! The server pipeline, independent of sockets: the same steps as `@fyrqo/serve`'s
//! `createServer` — forwarded headers, request ids, health, body limit, static files, the app,
//! compression, logs, and drain state for graceful shutdown.

#[cfg(feature = "compression")]
use crate::compress::Compressor;
use crate::files::Names;
use crate::options::{ServeOptions, feature};
pub use crate::platform::ServerPlatform;
use crate::proxy::Trust;
use futures_util::StreamExt;
use fyrqo::defaults as d;
use fyrqo::{Body, Response};
use http::{HeaderValue, header};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

mod answer;
mod check;
mod fetch;
mod init;
mod internal;
mod job_metrics;
mod programs;
mod straight;
pub(crate) use straight::To;
mod telemetry;
pub use fetch::{Fetch, FetchFn};
pub(crate) use job_metrics::{JobMetrics, JobsSnapshot};
pub use telemetry::{Telemetry, telemetry_of};

/// What the listener knows of a request's connection.
#[derive(Clone, Debug, Default)]
pub struct Conn {
    /// The client's address: the socket's peer, or what its PROXY protocol header named.
    pub remote: Option<String>,
    /// A mutual-TLS connection's verified client certificate (`ctx.tls.peer`).
    pub peer: Option<Arc<fyrqo::spec::TlsPeer>>,
    /// The request came to the admin listener (`server.admin`): only the internal endpoints answer there.
    pub admin: bool,
    /// The server in Duoryn in front opened it: each request says who asks ([`d::PEER_HEADER`]).
    pub(crate) behind: bool,
    /// The host its requests name.
    pub(crate) known: answer::Known,
    /// It is above `limits.connections`: only the internal endpoints answer, and the connection closes after it.
    pub over: bool,
    /// Of one request that goes on without its visitor: cancelled when they have left.
    pub(crate) gone: Option<CancellationToken>,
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
    /// Small files of it that were asked for.
    files: crate::files::Kept,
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
    /// The folder of a server in front, which has counted the requests that it answers itself.
    front: Option<std::path::PathBuf>,
    /// `metrics`: where a scraper reads them, and `FYRQO_METRICS_TOKEN` when set.
    metrics_path: Option<(String, Option<String>)>,
    /// The background jobs in them.
    job_metrics: Option<JobMetrics>,
    /// `ready` in `src/hooks.ts`, as the readiness check asks it.
    ready_check: Option<check::Check<()>>,
    /// `profile`: memory readings and heap profiles.
    profile: Option<crate::profile::Profile>,
    /// `server.admin`: the internal endpoints move to the admin listener.
    admin: bool,
    /// `reserve`, `queue` and `limits.requests` (RFC 0026): admission before the app; `None` without a limit.
    capacity: Option<Arc<crate::capacity::Capacity>>,
    /// `telemetry`: the exporter, the share of new traces recorded, the send interval, and when counting began.
    pub(crate) telemetry: Option<Arc<Telemetry>>,
    /// Where the app's `init` stands.
    init: init::Init,
    /// The JavaScript of the app that runs beside it.
    pub(crate) beside: Option<Arc<crate::beside::Beside>>,
    /// The program with its functions of another language.
    pub(crate) program: Option<Arc<crate::beside::Turns>>,
    pub(crate) apart: Arc<crate::apart::Apart>,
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
    /// What the platform of each request has of this server, made with the first one.
    hosts: std::sync::OnceLock<fyrqo::near::Near<crate::platform::Host>>,
    /// Query parameters whose values the access log never writes, lowercased.
    redact: Vec<String>,
    draining: AtomicBool,
    inflight: Requests,
    /// The routes whose requests go straight to them.
    straight: std::sync::OnceLock<straight::Known>,
    #[cfg(test)]
    ways: straight::Ways,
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

/// The requests in flight. Each thread counts those it begins: with one number for all, two that begin at once would
/// wait for each other.
struct Requests {
    counts: Box<[Alone]>,
    sending: Arc<Sending>,
}

/// A count in memory of its own: processors hand it on in pieces of this size.
#[derive(Default)]
#[repr(align(128))]
struct Alone(AtomicUsize);

/// A request in flight. Cancelling it must make the same progress toward shutdown as answering it.
struct Inflight<'a> {
    count: &'a AtomicUsize,
    sending: &'a Sending,
}

impl Requests {
    fn new(sending: Arc<Sending>) -> Requests {
        let counts = std::iter::repeat_with(Alone::default).take(fyrqo::near::copies()).collect();
        Requests { counts, sending }
    }

    fn begin(&self) -> Inflight<'_> {
        let count = &self.counts[fyrqo::near::place() % self.counts.len()].0;
        count.fetch_add(1, Ordering::SeqCst);
        Inflight { count, sending: &self.sending }
    }

    /// Each ends in the count that it began in: 0 of all is 0 of each.
    fn now(&self) -> usize {
        self.counts.iter().map(|count| count.0.load(Ordering::SeqCst)).sum()
    }
}

impl Drop for Inflight<'_> {
    fn drop(&mut self) {
        // Who waits says so before it counts.
        if self.count.fetch_sub(1, Ordering::SeqCst) == 1 && self.sending.awaited.load(Ordering::SeqCst) {
            self.sending.less.notify_waiters();
        }
    }
}

/// The answers that are still made while they go out.
#[derive(Default)]
struct Sending {
    count: AtomicUsize,
    /// The server has begun to wait until nothing is left.
    awaited: AtomicBool,
    /// This count or one of the requests in flight has reached 0.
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

/// A variable from the server's `env` bindings or the process, when set and not empty.
fn setting(options: &ServeOptions, name: &str) -> Option<String> {
    options.env.get(name).cloned().or_else(|| std::env::var(name).ok()).filter(|v| !v.is_empty())
}

/// Writes the line of each request to stdout: as text, or as JSON.
fn log_writer(text: bool) -> LogWriter {
    Arc::new(move |e: &LogEntry| {
        if text {
            let id = e.id.as_ref().map(|id| format!(" {id}")).unwrap_or_default();
            println!("{} {} {} {}ms{id}", e.method, e.path, e.status, e.ms);
        } else {
            println!("{}", serde_json::to_string(e).unwrap_or_default());
        }
    })
}

fn too_large(limit: u64) -> Response {
    let mut r = fyrqo::schema::error_json(413, &format!("Request body is larger than {limit} bytes"));
    r.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
    r
}

/// The names whose values a log does not show, in lower case: ours, and those of the app.
pub(crate) fn redacted(options: &ServeOptions) -> Vec<String> {
    let mut redact: Vec<String> = d::LOG_REDACT.iter().map(|n| n.to_ascii_lowercase()).collect();
    if let Some(extra) = feature(options.logs.as_ref().filter(|_| cfg!(feature = "logs")))
        .and_then(|o| o.get("redact").and_then(|v| v.as_array()).cloned())
    {
        redact.extend(extra.iter().filter_map(|v| v.as_str()).map(str::to_lowercase));
    }
    redact
}

impl Server {
    /// Puts the compressed copies of its files where a server in front finds them, to send them itself, and reads there
    /// what that has counted.
    pub(crate) fn behind(mut self, front: Option<&crate::beside::front::Front>) -> Server {
        #[cfg(feature = "compression")]
        if let (Some(front), Some(compressor)) = (front, &mut self.compressor)
            && let Some(files) = self.options.r#static.as_ref().and_then(|files| files.dir.as_ref())
        {
            compressor.share(files.into(), front.copies());
        }
        self.front = front.map(|front| front.folder().to_path_buf());
        self
    }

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
        let (beside, program) = programs::beside_of(&*app, &options);
        let as_text = feature(options.logs.as_ref().filter(|_| cfg!(feature = "logs")))
            .map(|o| o.get("format").and_then(|v| v.as_str()) == Some("text"));
        let json_log = as_text == Some(false);
        let job_metrics = metrics
            .as_ref()
            .and(app.jobs())
            .map(|jobs| JobMetrics::new(jobs, move |what, why| crate::observe::log_failure(json_log, what, why)));
        let ready_check = health.filter(|_| app.has_ready()).map(|o| internal::ready_check(&o, json_log));
        let redact = redacted(&options);
        let sending: Arc<Sending> = Arc::default();
        let logs = as_text.map(log_writer);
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
            names: Names::of(options.r#static.as_ref()),
            files: crate::files::Kept::default(),
            limit: options.limits.body_bytes.unwrap_or(d::BODY_LIMIT),
            trust: Trust::from_option(options.trust_proxy.as_ref()),
            told_host: std::sync::Once::new(),
            #[cfg(feature = "compression")]
            compressor: options.compression().map(|c| Compressor::new(&c)),
            id_header,
            health_path,
            ready_path,
            metrics,
            front: None,
            metrics_path,
            job_metrics,
            ready_check,
            profile,
            admin: options.admin.is_some(),
            capacity: crate::capacity::Capacity::from_options(&options).map(Arc::new),
            telemetry: telemetry.map(Arc::new),
            init,
            beside,
            program,
            apart: Arc::new(crate::apart::Apart::new(&options)),
            life_starting: AtomicBool::new(false),
            life_done: tokio::sync::Notify::new(),
            outbound: Arc::new(crate::outbound::Client::new(options.fetch.as_ref())),
            logs,
            json_log,
            slow_log: crate::observe::stderr_writer(),
            hosts: std::sync::OnceLock::new(),
            redact,
            options,
            draining: AtomicBool::new(false),
            inflight: Requests::new(sending.clone()),
            straight: std::sync::OnceLock::new(),
            #[cfg(test)]
            ways: straight::Ways::default(),
            tasks: TaskTracker::new(),
            sending,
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

    /// Starts what runs beside the app, if it has some, and runs its `onStart` (RFC 0031 §5): servers await it once
    /// every listener is open, and readiness says `starting` meanwhile; an `Err` stops the start.
    ///
    /// The app's one start is made now, with the server's `env`: a request the listeners take before the returned
    /// future runs awaits this start, never one of its own.
    pub fn on_start(&self) -> impl Future<Output = Result<(), String>> + '_ {
        fyrqo::platform::set_current(Arc::new(self.background()));
        self.life_starting.store(true, Ordering::SeqCst);
        let started = self.app.on_start(&self.env);
        async move {
            let started = async {
                if let Some(program) = &self.program {
                    program.start().await?;
                }
                if let Some(beside) = &self.beside {
                    beside.start().await?;
                }
                started.await
            };
            let started = started.await;
            self.life_starting.store(false, Ordering::SeqCst);
            self.life_done.notify_waiters();
            started
        }
    }

    /// Whether `onStart` and `init` are done, so that a request waits for neither.
    fn has_started(&self) -> bool {
        !self.life_starting.load(Ordering::SeqCst) && self.init.is_ready()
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

    /// Ends what runs beside the app: after `onStop`, which may call it. It has half of the time until `deadline`: a
    /// process that computes without an end takes nothing from what comes after it.
    pub(crate) async fn stop_beside(&self, deadline: tokio::time::Instant) {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        let by = deadline - left / 2;
        // The JavaScript first: it has no calls for the program then.
        if let Some(beside) = &self.beside {
            beside.stop(by).await;
        }
        if let Some(program) = &self.program {
            program.stop(by).await;
        }
    }

    /// The platform of work outside a request: `init`, and what a request's platform starts from.
    fn background(&self) -> ServerPlatform {
        ServerPlatform::of(self.host().clone())
    }

    pub(crate) fn host(&self) -> &Arc<crate::platform::Host> {
        let host = || crate::platform::Host {
            json_log: self.json_log,
            beside: self.beside.clone(),
            program: self.program.clone(),
            apart: self.apart.clone(),
            capacity: self.capacity.clone(),
            ..crate::platform::Host::new(self.env.clone(), self.tasks.clone(), self.outbound.clone())
        };
        self.hosts.get_or_init(|| fyrqo::near::Near::new(host())).get()
    }

    pub fn draining(&self) -> bool {
        self.draining.load(Ordering::SeqCst)
    }
    pub fn drain(&self) {
        self.draining.store(true, Ordering::SeqCst);
        // Nobody waits for them any more.
        if let Some(check) = &self.ready_check {
            check.end();
        }
        if let Some(jobs) = &self.job_metrics {
            jobs.end();
        }
    }
    pub fn inflight(&self) -> usize {
        self.inflight.now()
    }
    /// The admission state (`reserve`, `queue`): `serve` measures the CPU into it; tests set its limit.
    pub fn capacity(&self) -> Option<&Arc<crate::capacity::Capacity>> {
        self.capacity.as_ref()
    }
    /// Resolves when no request is in flight, no answer but an event stream is still made, and background tasks have
    /// finished.
    pub async fn idle(&self) {
        self.sending.awaited.store(true, Ordering::SeqCst);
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

    /// Counts an answer in pieces until the last one is out: a stop waits for it. An event stream may have no end.
    fn until_sent(&self, response: Response) -> Response {
        if !matches!(response.body(), Body::Stream(_)) || is_event_stream(&response) {
            return response;
        }
        let unsent = Unsent::new(&self.sending);
        response.map(|body| {
            body.through(|chunks| {
                chunks.inspect(move |_| {
                    let _ = &unsent;
                })
            })
        })
    }

    /// `server.retryAfter`: when to come again after a busy 503.
    fn retry_after(&self) -> u64 {
        self.options.retry_after.unwrap_or(d::CAPACITY_RETRY_AFTER)
    }

    /// A request's path and query as the logs write it: the query's secrets redacted.
    fn log_path(&self, path: &str) -> String {
        redact_query(path, &self.redact)
    }
}

/// The request's query string as `url.search` has it: `?a=1`, or empty.
fn search_of(uri: &http::Uri) -> String {
    uri.query().map_or(String::new(), |q| format!("?{q}"))
}
