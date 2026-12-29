//! The OTLP/HTTP exporter for `server.telemetry` (RFC 0018): spans and metrics as OTLP JSON
//! (<https://opentelemetry.io/docs/specs/otlp/>), the same JSON `fyrqo/serve` sends. Plain HTTP to a collector
//! (the usual sidecar or node agent); the collector forwards over TLS. No OpenTelemetry crate.

use crate::metrics::Snapshot;
use crate::trace::TraceContext;
use fyrqo::defaults as d;
use serde_json::{Value, json};
use std::collections::{BTreeSet, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// One finished server span.
pub struct ServerSpan {
    pub trace: TraceContext,
    pub name: String,
    /// Unix time in nanoseconds.
    pub start: u128,
    pub end: u128,
    /// String or integer attributes, in order.
    pub attributes: Vec<(&'static str, Value)>,
    /// 500 and over: the span's status is ERROR.
    pub error: bool,
}

/// Now as Unix nanoseconds.
pub fn now_nanos() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos())
}

pub(crate) fn attributes(a: &[(&str, Value)]) -> Value {
    Value::Array(
        a.iter()
            .map(|(k, v)| match v {
                Value::Number(n) => json!({ "key": k, "value": { "intValue": n.as_i64().unwrap_or(0).to_string() } }),
                other => json!({ "key": k, "value": { "stringValue": other.as_str().unwrap_or_default() } }),
            })
            .collect(),
    )
}

/// Where the collector is: `http://host:port/prefix`.
#[derive(Debug)]
struct Endpoint {
    host: String,
    port: u16,
    prefix: String,
}

impl Endpoint {
    fn parse(url: &str) -> Result<Endpoint, String> {
        let Some(rest) = url.strip_prefix("http://") else {
            return Err(format!(
                "telemetry: the Rust server sends to a collector over plain HTTP (a sidecar or node agent forwards over TLS); `{url}` is not http://"
            ));
        };
        let (authority, path) = rest.split_once('/').map_or((rest, ""), |(a, p)| (a, p));
        let (host, port) = match authority.rsplit_once(':') {
            Some((h, p)) if !h.ends_with(']') || h.starts_with('[') => {
                (h.to_string(), p.parse::<u16>().map_err(|_| format!("telemetry: bad port in `{url}`"))?)
            }
            _ => (authority.to_string(), 80),
        };
        let prefix = path.trim_end_matches('/');
        Ok(Endpoint { host, port, prefix: if prefix.is_empty() { String::new() } else { format!("/{prefix}") } })
    }
}

/// What came of one post: the collector has it, it refused it (sending it again would not help), it is too large in one
/// piece, or try again later.
enum Outcome {
    Taken,
    Refused,
    Large,
    Retry,
}

/// How the last posts went: how many failed in a row, and the paths whose last one failed (a failure is said once, not
/// on every send).
#[derive(Default)]
struct Trouble {
    failures: u32,
    paths: BTreeSet<&'static str>,
}

/// The metrics to send.
pub struct Counts {
    pub requests: Snapshot,
    pub inflight: usize,
    /// When counting began.
    pub start: u128,
    /// Those of the jobs, when the app has any.
    pub jobs: Option<crate::server::JobsSnapshot>,
}

/// The attributes of a span, as `serve/finishing.ts` names them.
#[cfg_attr(not(all(unix, feature = "beside")), allow(dead_code))]
const TOLD: [&str; 8] = [
    "http.request.method",
    "http.route",
    "url.path",
    "url.scheme",
    "server.address",
    "http.response.status_code",
    "client.address",
    "user_agent.original",
];

impl ServerSpan {
    /// A span in a line of a server in Duoryn in front (`traces.duo`).
    #[cfg_attr(not(all(unix, feature = "beside")), allow(dead_code))]
    pub(crate) fn told(line: &str) -> Option<ServerSpan> {
        let told: Value = serde_json::from_str(line).ok()?;
        let text = |name: &str| told.get(name).and_then(Value::as_str).map(str::to_string);
        let all = told.get("attributes")?;
        let attributes: Vec<_> = TOLD.iter().filter_map(|name| Some((*name, all.get(*name)?.clone()))).collect();
        Some(ServerSpan {
            trace: TraceContext {
                trace_id: text("traceId")?,
                span_id: text("spanId")?,
                parent_id: text("parentId"),
                sampled: true,
            },
            name: text("name")?,
            start: text("start")?.parse().ok()?,
            end: text("end")?.parse().ok()?,
            attributes,
            error: all.get("http.response.status_code").and_then(Value::as_u64).is_some_and(|status| status >= 500),
        })
    }
}

/// Buffers spans and sends them, and the metrics: when a batch is full, every `telemetry.interval`, and once more at a
/// stop. One send at a time. After one that failed, nothing is sent until its pause is over (OTLP/HTTP: `Retry-After`,
/// else exponential backoff with jitter), so a collector that is away costs a request no more than one that is there.
pub struct Exporter {
    endpoint: Endpoint,
    url: String,
    /// What names this process on everything it sends ([`resource_of`]).
    resource: Value,
    headers: Vec<(String, String)>,
    /// Spans per request to the collector: `telemetry.batch`, or fewer once that was too large for it.
    size: AtomicUsize,
    /// `telemetry.queue`: spans held while the collector is slow or away; past it the oldest go.
    bound: usize,
    queue: Mutex<VecDeque<ServerSpan>>,
    /// Spans that never reached the collector: past the queue's limit, refused, or left at the stop.
    dropped: AtomicU64,
    sending: Arc<tokio::sync::Mutex<()>>,
    trouble: Mutex<Trouble>,
    made: Instant,
    /// Until when nothing is sent, in milliseconds since `made`.
    paused_until: AtomicU64,
    /// The server stops: this send is the last one.
    last: AtomicBool,
    /// The stop's time is over: ends the post that runs now.
    over: tokio_util::sync::CancellationToken,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The pause after `failures` in a row before this one: it doubles up to its limit, and its upper half is random, so
/// servers that lost the same collector don't come back to it together.
fn pause(failures: u32) -> u64 {
    let half = (d::OTLP_RETRY_DELAY << failures.min(32)).min(d::OTLP_RETRY_MAX_DELAY) / 2;
    let mut random = [0u8; 8];
    fyrqo::random::fill(&mut random);
    half + u64::from_le_bytes(random) % (half + 1)
}

/// What names a process of the service `name` on everything it sends, with the `given` attributes
/// (`OTEL_RESOURCE_ATTRIBUTES`). `service.instance.id` keeps the metrics of two processes apart: under one name each
/// send would replace the other's.
fn resource_of(name: &str, given: &[(String, String)]) -> Value {
    const OWN: [&str; 4] = ["service.name", "service.instance.id", "telemetry.sdk.name", "telemetry.sdk.language"];
    let id = given.iter().rfind(|(key, id)| key == OWN[1] && !id.is_empty()).map(|(_, id)| id.clone());
    let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let others = given
        .iter()
        .enumerate()
        .filter(|&(i, (key, _))| !OWN.contains(&key.as_str()) && !given[i + 1..].iter().any(|(later, _)| later == key));
    let all = [(OWN[0], name), (OWN[1], &id)]
        .into_iter()
        .chain(others.map(|(_, (key, value))| (key.as_str(), value.as_str())))
        .chain([(OWN[2], "fyrqo"), (OWN[3], "rust")])
        .map(|(key, value)| json!({ "key": key, "value": { "stringValue": value } }));
    json!({ "attributes": all.collect::<Vec<Value>>() })
}

impl Exporter {
    /// An exporter to `url` that sends `batch` spans per request and holds at most `queue` (both at least 1).
    pub fn new(
        url: &str,
        service: String,
        headers: Vec<(String, String)>,
        batch: u64,
        queue: u64,
    ) -> Result<Exporter, String> {
        let size = |n: u64| usize::try_from(n.max(1)).unwrap_or(usize::MAX);
        Ok(Exporter {
            endpoint: Endpoint::parse(url)?,
            url: url.trim_end_matches('/').to_string(),
            resource: resource_of(&service, &[]),
            headers,
            size: AtomicUsize::new(size(batch)),
            bound: size(queue),
            queue: Mutex::default(),
            dropped: AtomicU64::new(0),
            sending: Arc::default(),
            trouble: Mutex::default(),
            made: Instant::now(),
            paused_until: AtomicU64::new(0),
            last: AtomicBool::new(false),
            over: tokio_util::sync::CancellationToken::new(),
        })
    }

    /// Adds `given` (`OTEL_RESOURCE_ATTRIBUTES`) to what names this process as one of `service`.
    #[must_use]
    pub fn named(self, service: &str, given: &[(String, String)]) -> Exporter {
        Exporter { resource: resource_of(service, given), ..self }
    }

    /// How many spans never reached the collector.
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }

    fn lose(&self, spans: usize) {
        self.dropped.fetch_add(spans as u64, Ordering::Relaxed);
    }

    /// Milliseconds since this exporter was made: the clock of its pauses.
    fn now(&self) -> u64 {
        u64::try_from(self.made.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn paused(&self) -> bool {
        self.now() < self.paused_until.load(Ordering::Relaxed)
    }

    /// Adds a finished span; the oldest go when the queue is full. A full batch is sent in the background, unless a
    /// send runs or waits.
    pub fn record(self: &Arc<Self>, mut span: ServerSpan) {
        if !span.trace.sampled {
            return;
        }
        for (_, value) in &mut span.attributes {
            if let Value::String(text) = value
                && let Some((end, _)) = text.char_indices().nth(d::OTLP_TEXT as usize)
            {
                *text = text[..end].to_string();
            }
        }
        let full = {
            let mut q = lock(&self.queue);
            q.push_back(span);
            if q.len() > self.bound {
                q.pop_front();
                self.lose(1);
            }
            q.len() >= self.size.load(Ordering::Relaxed)
        };
        if full
            && !self.paused()
            && let Ok(one) = self.sending.clone().try_lock_owned()
        {
            let this = self.clone();
            tokio::spawn(async move {
                this.send(None).await;
                drop(one);
            });
        }
    }

    /// The OTLP JSON for `spans`.
    pub fn traces_body(&self, spans: &[ServerSpan]) -> Value {
        let spans: Vec<Value> = spans
            .iter()
            .map(|s| {
                let mut span = json!({
                    "traceId": s.trace.trace_id,
                    "spanId": s.trace.span_id,
                    "name": s.name,
                    "kind": 2,
                    "startTimeUnixNano": s.start.to_string(),
                    "endTimeUnixNano": s.end.to_string(),
                    "attributes": attributes(&s.attributes),
                    "status": if s.error { json!({ "code": 2 }) } else { json!({}) },
                });
                if let (Some(p), Some(o)) = (&s.trace.parent_id, span.as_object_mut()) {
                    o.insert("parentSpanId".into(), json!(p));
                }
                span
            })
            .collect();
        json!({ "resourceSpans": [{ "resource": self.resource, "scopeSpans": [{ "scope": { "name": "fyrqo" }, "spans": spans }] }] })
    }

    /// The OTLP JSON for the metrics as they are now (cumulative, from `start`).
    pub fn metrics_body(&self, counts: &Counts) -> Value {
        let Counts { requests: s, inflight, start, jobs } = counts;
        let now = now_nanos().to_string();
        let start = start.to_string();
        // OTLP buckets count each range on its own; Prometheus' (kept here) count everything at or under.
        let mut per: Vec<String> = s
            .cumulative
            .iter()
            .enumerate()
            .map(|(i, n)| (n - if i > 0 { s.cumulative[i - 1] } else { 0 }).to_string())
            .collect();
        per.push((s.total - s.cumulative.last().copied().unwrap_or(0)).to_string());
        let requests: Vec<Value> = s
            .requests
            .iter()
            .map(|(m, route, st, n)| {
                let mut a = vec![("http.request.method", json!(m))];
                // OpenTelemetry's HTTP conventions: `http.route` only when a route matched.
                if !route.is_empty() {
                    a.push(("http.route", json!(route)));
                }
                a.push(("http.response.status_code", json!(st)));
                json!({ "startTimeUnixNano": start, "timeUnixNano": now, "asInt": n.to_string(),
                    "attributes": attributes(&a) })
            })
            .collect();
        let isr: Vec<Value> = s
            .isr
            .iter()
            .map(|(st, n)| {
                json!({ "startTimeUnixNano": start, "timeUnixNano": now, "asInt": n.to_string(),
                    "attributes": attributes(&[("state", json!(st))]) })
            })
            .collect();
        let mut metrics = vec![
            json!({ "name": "fyrqo.requests", "description": "Requests answered, by method, route and status.", "unit": "{request}",
              "sum": { "aggregationTemporality": 2, "isMonotonic": true, "dataPoints": requests } }),
            json!({ "name": "fyrqo.request.duration", "description": "Time to answer a request.", "unit": "s",
              "histogram": { "aggregationTemporality": 2, "dataPoints": [{ "startTimeUnixNano": start, "timeUnixNano": now,
                "count": s.total.to_string(), "sum": s.sum, "bucketCounts": per, "explicitBounds": s.buckets }] } }),
            json!({ "name": "fyrqo.requests.in_flight", "description": "Requests being answered now.", "unit": "{request}",
              "gauge": { "dataPoints": [{ "timeUnixNano": now, "asInt": inflight.to_string() }] } }),
            json!({ "name": "fyrqo.isr", "description": "Pages with `revalidate` answered, by cache state.", "unit": "{response}",
              "sum": { "aggregationTemporality": 2, "isMonotonic": true, "dataPoints": isr } }),
        ];
        if let Some(jobs) = jobs {
            metrics.extend(jobs.points(&start, &now));
        }
        json!({ "resourceMetrics": [{ "resource": self.resource, "scopeMetrics": [
            { "scope": { "name": "fyrqo" }, "metrics": metrics }] }] })
    }

    /// One request to the collector. What fails is said, and how long the next try waits. `parts`: it can go in smaller
    /// ones.
    async fn post(&self, path: &'static str, body: &Value, parts: bool) -> Outcome {
        let limit = Duration::from_millis(d::OTLP_SEND_TIMEOUT);
        let answer = tokio::select! {
            biased;
            () = self.over.cancelled() => Err("no answer before the server stopped".to_string()),
            answer = tokio::time::timeout(limit, self.exchange(path, body.to_string())) => answer
                .unwrap_or_else(|_| Err(format!("no answer in {} ms", d::OTLP_SEND_TIMEOUT))),
        };
        let url = &self.url;
        let mut trouble = lock(&self.trouble);
        let (why, after) = match answer {
            Ok((status, _)) if status.is_success() => {
                trouble.failures = 0;
                if trouble.paths.remove(path) {
                    let lost = self.dropped();
                    eprintln!("[fyrqo] telemetry: sending to {url}{path} works again (spans dropped so far: {lost})");
                }
                return Outcome::Taken;
            }
            Ok((http::StatusCode::PAYLOAD_TOO_LARGE, _)) if parts => return Outcome::Large,
            Ok((status, _)) if !d::OTLP_RETRY_STATUSES.contains(&u64::from(status.as_u16())) => {
                trouble.failures = 0;
                if trouble.paths.insert(path) {
                    eprintln!(
                        "[fyrqo] telemetry: sending to {url}{path} was refused ({status}): what was sent is lost"
                    );
                }
                return Outcome::Refused;
            }
            Ok((status, after)) => {
                let now = u64::try_from(now_nanos() / 1_000_000).unwrap_or(u64::MAX);
                (status.to_string(), fyrqo::http_rules::retry_after(after.as_deref(), now))
            }
            Err(e) => (e, None),
        };
        // `Retry-After: 0` too: a collector that fails is never asked again at once.
        let wait = after.filter(|ms| *ms > 0).unwrap_or_else(|| pause(trouble.failures));
        trouble.failures = trouble.failures.saturating_add(1);
        self.paused_until.store(self.now().saturating_add(wait), Ordering::Relaxed);
        if trouble.paths.insert(path) {
            let next = if self.last.load(Ordering::Relaxed) {
                String::new()
            } else {
                format!(", trying again in {} s", wait.div_ceil(1000))
            };
            eprintln!("[fyrqo] telemetry: sending to {url}{path} failed{next}: {why}");
        }
        Outcome::Retry
    }

    /// The collector's status for one request, and its `Retry-After`.
    async fn exchange(&self, path: &str, body: String) -> Result<(http::StatusCode, Option<String>), String> {
        use http_body_util::{BodyExt, Full};
        let e = &self.endpoint;
        let stream = tokio::net::TcpStream::connect((e.host.trim_start_matches('[').trim_end_matches(']'), e.port))
            .await
            .map_err(|err| err.to_string())?;
        let (mut sender, conn) = hyper::client::conn::http1::handshake(hyper_util::rt::TokioIo::new(stream))
            .await
            .map_err(|err| err.to_string())?;

        let host = if e.port == 80 { e.host.clone() } else { format!("{}:{}", e.host, e.port) };
        let mut req = http::Request::post(format!("{}{path}", e.prefix))
            .header(http::header::HOST, host)
            .header(http::header::CONTENT_TYPE, "application/json");
        for (k, v) in &self.headers {
            req = req.header(k.as_str(), v.as_str());
        }
        let req = req.body(Full::new(bytes::Bytes::from(body))).map_err(|err| err.to_string())?;
        // Keep the connection owned by this future. A timeout cancels both halves.
        let exchange = async {
            let res = sender.send_request(req).await.map_err(|err| err.to_string())?;
            let status = res.status();
            let after = res.headers().get(http::header::RETRY_AFTER).and_then(|v| v.to_str().ok()).map(str::to_string);
            let mut body = res.into_body();
            while let Some(chunk) = body.frame().await {
                chunk.map_err(|err| err.to_string())?;
            }
            Ok((status, after))
        };
        tokio::pin!(exchange);
        tokio::select! {
            result = &mut exchange => result,
            _ = conn => exchange.await,
        }
    }

    /// Sends what is queued now and, given `metrics`, the metrics. What comes meanwhile waits for the next send.
    async fn send(&self, metrics: Option<Counts>) {
        if self.paused() || self.over.is_cancelled() {
            return;
        }
        let mut left = lock(&self.queue).len();
        while left > 0 {
            let batch: Vec<ServerSpan> = {
                let mut q = lock(&self.queue);
                let n = q.len().min(self.size.load(Ordering::Relaxed)).min(left);
                q.drain(..n).collect()
            };
            if batch.is_empty() {
                break;
            }
            let spans = batch.len();
            match self.post("/v1/traces", &self.traces_body(&batch), spans > 1).await {
                Outcome::Taken => left -= spans,
                Outcome::Refused => {
                    left -= spans;
                    self.lose(spans);
                }
                Outcome::Large => {
                    let size = spans.div_ceil(2);
                    self.size.store(size, Ordering::Relaxed);
                    eprintln!(
                        "[fyrqo] telemetry: {spans} spans in one request are too large for the collector (413): sending at most {size}"
                    );
                    self.restore(batch);
                }
                Outcome::Retry => return self.restore(batch),
            }
        }
        if let Some(counts) = metrics {
            self.post("/v1/metrics", &self.metrics_body(&counts), false).await;
        }
    }

    /// Puts back what was taken, up to the queue's limit: the oldest go.
    fn restore(&self, batch: Vec<ServerSpan>) {
        let mut q = lock(&self.queue);
        let skip = (batch.len() + q.len()).saturating_sub(self.bound);
        self.lose(skip.min(batch.len()));
        for span in batch.into_iter().skip(skip).rev() {
            q.push_front(span);
        }
    }

    /// Sends what is queued and, given `metrics`, the metrics, after the send that runs now. In a pause nothing is sent.
    pub async fn flush(&self, metrics: Option<Counts>) {
        let _one = self.sending.lock().await;
        self.send(metrics).await;
    }

    /// The last send: what is queued and the metrics, once, even in a pause. It takes at most `limit`, and with none
    /// nothing is sent; the spans left then are dropped.
    pub async fn stop(&self, limit: Duration, metrics: Option<Counts>) {
        self.last.store(true, Ordering::Relaxed);
        if limit.is_zero() {
            self.over.cancel();
        }
        let everything = async {
            let _one = self.sending.lock().await;
            self.paused_until.store(0, Ordering::Relaxed);
            self.send(metrics).await;
            self.paused_until.store(u64::MAX, Ordering::Relaxed);
        };
        tokio::pin!(everything);
        tokio::select! {
            () = &mut everything => {}
            () = tokio::time::sleep(limit) => {
                // The post that runs, here or in another task, ends now, so this ends too.
                self.over.cancel();
                everything.await;
            }
        }
        let left = std::mem::take(&mut *lock(&self.queue)).len();
        if left > 0 {
            self.lose(left);
            eprintln!("[fyrqo] telemetry: spans not sent before the stop: {left}");
        }
    }
}

/// `OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_RESOURCE_ATTRIBUTES`: `k=v,k2=v2`, values percent-encoded, as the
/// OpenTelemetry specification writes them.
pub fn otel_headers(value: Option<&str>) -> Vec<(String, String)> {
    value
        .unwrap_or("")
        .split(',')
        .filter_map(|pair| {
            let (k, v) = pair.split_once('=')?;
            let k = k.trim();
            if k.is_empty() {
                return None;
            }
            let v = v.trim();
            Some((k.to_string(), fyrqo::router::decode_uri_component(v).unwrap_or_else(|_| v.to_string())))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoints_are_plain_http_with_an_optional_prefix() {
        let e = Endpoint::parse("http://collector:4318").unwrap();
        assert_eq!((e.host.as_str(), e.port, e.prefix.as_str()), ("collector", 4318, ""));
        let e = Endpoint::parse("http://localhost/otlp/").unwrap();
        assert_eq!((e.host.as_str(), e.port, e.prefix.as_str()), ("localhost", 80, "/otlp"));
        assert!(Endpoint::parse("https://vendor.example").unwrap_err().contains("plain HTTP"));
    }

    #[test]
    fn the_pause_doubles_up_to_its_limit_and_its_upper_half_is_random() {
        for (failures, most) in [(0, 1000), (1, 2000), (4, 16_000), (5, 30_000), (40, 30_000), (u32::MAX, 30_000)] {
            for _ in 0..50 {
                let ms = pause(failures);
                assert!((most / 2..=most).contains(&ms), "{ms} after {failures} failures");
            }
        }
    }

    #[test]
    fn otel_headers_are_split_and_decoded() {
        assert_eq!(
            otel_headers(Some("api-key=a%20b, x=1,bad")),
            vec![("api-key".to_string(), "a b".to_string()), ("x".to_string(), "1".to_string())]
        );
    }
}
