//! The OTLP/HTTP exporter for `server.telemetry` (RFC 0018): spans and metrics as OTLP JSON
//! (<https://opentelemetry.io/docs/specs/otlp/>), the same JSON `fyrqo/serve` sends. Plain HTTP to a collector
//! (the usual sidecar or node agent); the collector forwards over TLS. No OpenTelemetry crate.

use crate::metrics::Snapshot;
use crate::trace::TraceContext;
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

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

fn attributes(a: &[(&str, Value)]) -> Value {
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

/// Buffers spans and sends them, and the metrics, on `flush()`.
pub struct Exporter {
    endpoint: Endpoint,
    url: String,
    service: String,
    headers: Vec<(String, String)>,
    /// `telemetry.batch`: spans per request to the collector.
    batch: usize,
    /// `telemetry.queue`: spans held while the collector is slow or away; past it the oldest go.
    bound: usize,
    queue: Mutex<VecDeque<ServerSpan>>,
    /// Spans dropped because the collector could not keep up (the queue is bounded).
    pub dropped: AtomicU64,
    failing: AtomicBool,
    sending: std::sync::Arc<tokio::sync::Mutex<()>>,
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
            url: url.to_string(),
            service,
            headers,
            batch: size(batch),
            bound: size(queue),
            queue: Mutex::new(VecDeque::new()),
            dropped: AtomicU64::new(0),
            failing: AtomicBool::new(false),
            sending: std::sync::Arc::default(),
        })
    }

    fn resource(&self) -> Value {
        json!({ "attributes": attributes(&[
            ("service.name", Value::String(self.service.clone())),
            ("telemetry.sdk.name", json!("fyrqo")),
            ("telemetry.sdk.language", json!("rust")),
        ]) })
    }

    /// Adds a finished span; the oldest go when the queue is full. Returns whether a batch is ready to send.
    pub fn record(&self, span: ServerSpan) -> bool {
        if !span.trace.sampled {
            return false;
        }
        let mut q = self.queue.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        q.push_back(span);
        if q.len() > self.bound {
            q.pop_front();
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
        q.len() >= self.batch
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
        json!({ "resourceSpans": [{ "resource": self.resource(), "scopeSpans": [{ "scope": { "name": "fyrqo" }, "spans": spans }] }] })
    }

    /// The OTLP JSON for the metrics as they are now (cumulative, from `start`).
    pub fn metrics_body(&self, s: &Snapshot, inflight: usize, start: u128) -> Value {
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
        json!({ "resourceMetrics": [{ "resource": self.resource(), "scopeMetrics": [{ "scope": { "name": "fyrqo" }, "metrics": [
            { "name": "fyrqo.requests", "description": "Requests answered, by method, route and status.", "unit": "{request}",
              "sum": { "aggregationTemporality": 2, "isMonotonic": true, "dataPoints": requests } },
            { "name": "fyrqo.request.duration", "description": "Time to answer a request.", "unit": "s",
              "histogram": { "aggregationTemporality": 2, "dataPoints": [{ "startTimeUnixNano": start, "timeUnixNano": now,
                "count": s.total.to_string(), "sum": s.sum, "bucketCounts": per, "explicitBounds": s.buckets }] } },
            { "name": "fyrqo.requests.in_flight", "description": "Requests being answered now.", "unit": "{request}",
              "gauge": { "dataPoints": [{ "timeUnixNano": now, "asInt": inflight.to_string() }] } },
            { "name": "fyrqo.isr", "description": "Pages with `revalidate` answered, by cache state.", "unit": "{response}",
              "sum": { "aggregationTemporality": 2, "isMonotonic": true, "dataPoints": isr } }
        ] }] }] })
    }

    async fn post(&self, path: &str, body: &Value) {
        let timeout = std::time::Duration::from_millis(fyrqo::defaults::OTLP_SEND_TIMEOUT);
        let result = tokio::time::timeout(timeout, self.send(path, body.to_string()))
            .await
            .unwrap_or_else(|_| Err("collector timed out".to_string()));
        match result {
            Ok(()) => self.failing.store(false, Ordering::SeqCst),
            Err(e) => {
                if !self.failing.swap(true, Ordering::SeqCst) {
                    eprintln!("[fyrqo] telemetry: sending to {} failed: {e}", self.url);
                }
            }
        }
    }

    async fn send(&self, path: &str, body: String) -> Result<(), String> {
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
            let mut body = res.into_body();
            while let Some(chunk) = body.frame().await {
                chunk.map_err(|err| err.to_string())?;
            }
            if status.is_success() { Ok(()) } else { Err(status.to_string()) }
        };
        tokio::pin!(exchange);
        tokio::select! {
            result = &mut exchange => result,
            _ = conn => exchange.await,
        }
    }

    /// Sends what is queued and, given `metrics`, the metrics. One send at a time: a flush waits for the one before.
    pub async fn flush(&self, metrics: Option<(Snapshot, usize, u128)>) {
        let _one = self.sending.lock().await;
        self.send_queued().await;
        if let Some((s, inflight, start)) = metrics {
            self.post("/v1/metrics", &self.metrics_body(&s, inflight, start)).await;
        }
    }

    pub(crate) fn try_send(&self) -> Option<tokio::sync::OwnedMutexGuard<()>> {
        self.sending.clone().try_lock_owned().ok()
    }

    pub(crate) async fn send_queued(&self) {
        // A busy producer never extends a single flush indefinitely.
        let mut left = self.queue.lock().unwrap_or_else(std::sync::PoisonError::into_inner).len();
        while left > 0 {
            let batch: Vec<ServerSpan> = {
                let mut q = self.queue.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                let n = q.len().min(self.batch).min(left);
                q.drain(..n).collect()
            };
            if batch.is_empty() {
                break;
            }
            left -= batch.len();
            self.post("/v1/traces", &self.traces_body(&batch)).await;
            if self.failing.load(Ordering::SeqCst) {
                let mut queue = self.queue.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                let skip = (batch.len() + queue.len()).saturating_sub(self.bound);
                self.dropped.fetch_add(skip as u64, Ordering::Relaxed);
                for span in batch.into_iter().skip(skip).rev() {
                    queue.push_front(span);
                }
                break;
            }
        }
    }
}

/// `OTEL_EXPORTER_OTLP_HEADERS`: `k=v,k2=v2`, values percent-encoded, as the OpenTelemetry specification writes it.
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
    fn otel_headers_are_split_and_decoded() {
        assert_eq!(
            otel_headers(Some("api-key=a%20b, x=1,bad")),
            vec![("api-key".to_string(), "a b".to_string()), ("x".to_string(), "1".to_string())]
        );
    }
}
