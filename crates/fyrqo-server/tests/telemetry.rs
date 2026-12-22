//! `server.telemetry`: a span per request, continued from `traceparent`, and the metrics, sent as OTLP JSON. The
//! same cases as `packages/fyrqo/test/serve/telemetry.test.ts`, against a collector on a local port.

use fyrqo::{App, Body, PageModule, Request, Route, Value};
use fyrqo_server::{ServeOptions, Server};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const PARENT: &str = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

type Sent = Arc<Mutex<Vec<(String, String)>>>;

/// A collector that keeps the request line, headers and body of what it was sent.
async fn collector() -> (String, Sent) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let sent: Sent = Arc::default();
    let keep = sent.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut stream, _)) = listener.accept().await else { return };
            let keep = keep.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 8192];
                loop {
                    let n = stream.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&buf).to_string();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let len = head
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().to_string())
                            })
                            .and_then(|v| v.parse::<usize>().ok())
                            .unwrap_or(0);
                        if body.len() >= len {
                            keep.lock().unwrap().push((head.to_string(), body.to_string()));
                            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}").await;
                            return;
                        }
                    }
                }
            });
        }
    });
    (format!("http://{addr}"), sent)
}

fn app() -> App {
    let mut cart = Route::new("/cart");
    cart.page = Some(PageModule::new(Arc::new(|_r, _p| Box::pin(async { Ok(Value::html("CART".to_string())) }))));
    App::builder().route(cart).build().unwrap()
}

fn get(target: &str, headers: &[(&str, &str)]) -> Request {
    let mut b = http::Request::builder().uri(target).header("host", "shop.test").header("accept", "text/html");
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::Empty).unwrap()
}

#[tokio::test]
async fn a_span_per_request_with_the_metrics_and_the_trace_in_the_logs() {
    let (endpoint, sent) = collector().await;
    let logs: Arc<Mutex<Vec<String>>> = Arc::default();
    let keep = logs.clone();
    let options = ServeOptions::from_json(
        &serde_json::json!({
            "telemetry": { "endpoint": format!("{endpoint}/"), "serviceName": "shop", "headers": { "x-key": "k" } },
            "logs": true
        })
        .to_string(),
    )
    .unwrap();
    let s = Server::new(Arc::new(app()), options)
        .with_logs(move |e| keep.lock().unwrap().push(serde_json::to_string(e).unwrap()));
    s.fetch(get("/cart?id=1", &[("traceparent", PARENT)]), None).await;
    s.fetch(get("/missing", &[]), None).await;
    assert!(logs.lock().unwrap()[0].contains(r#""traceId":"4bf92f3577b34da6a3ce929d0e0e4736","spanId":""#));
    // The matched route's pattern, and none for a URL no route matched.
    assert!(logs.lock().unwrap()[0].contains(r#""path":"/cart?id=1","route":"/cart","status":200"#));
    assert!(!logs.lock().unwrap()[1].contains(r#""route""#));
    s.flush_telemetry().await;
    let sent = sent.lock().unwrap().clone();
    let traces = sent.iter().find(|(h, _)| h.starts_with("POST /v1/traces ")).expect("traces sent");
    let metrics = sent.iter().find(|(h, _)| h.starts_with("POST /v1/metrics ")).expect("metrics sent");
    assert!(traces.0.to_ascii_lowercase().contains("x-key: k"), "{}", traces.0);
    assert!(traces.0.to_ascii_lowercase().contains("content-type: application/json"));
    for part in [
        r#""stringValue":"shop""#,
        r#""traceId":"4bf92f3577b34da6a3ce929d0e0e4736""#,
        r#""parentSpanId":"00f067aa0ba902b7""#,
        r#"{"key":"url.path","value":{"stringValue":"/cart"}}"#,
        r#"{"key":"http.response.status_code","value":{"intValue":"404"}}"#,
        // OpenTelemetry's HTTP conventions: `{method} {route}`, and the method alone when no route matched.
        r#""name":"GET /cart""#,
        r#"{"key":"http.route","value":{"stringValue":"/cart"}}"#,
        r#""name":"GET","kind":2"#,
    ] {
        assert!(traces.1.contains(part), "{part} in {}", traces.1);
    }
    for part in [
        r#""name":"fyrqo.requests""#,
        r#""name":"fyrqo.request.duration""#,
        r#""count":"2""#,
        r#"{"key":"http.route","value":{"stringValue":"/cart"}}"#,
    ] {
        assert!(metrics.1.contains(part), "{part} in {}", metrics.1);
    }
}

#[tokio::test]
async fn the_opentelemetry_variables_win_and_an_unsampled_trace_is_not_sent() {
    let (endpoint, sent) = collector().await;
    let options = ServeOptions::from_json(
        &serde_json::json!({
            "telemetry": { "endpoint": "http://config.invalid:4318", "sample": 0 },
            "env": { "OTEL_EXPORTER_OTLP_ENDPOINT": endpoint, "OTEL_SERVICE_NAME": "from-env", "OTEL_EXPORTER_OTLP_HEADERS": "api-key=a%20b" }
        })
        .to_string(),
    )
    .unwrap();
    let s = Server::new(Arc::new(app()), options);
    s.fetch(get("/cart", &[]), None).await;
    s.flush_telemetry().await;
    let sent = sent.lock().unwrap().clone();
    assert_eq!(sent.len(), 1);
    assert!(sent[0].0.starts_with("POST /v1/metrics "));
    assert!(sent[0].0.to_ascii_lowercase().contains("api-key: a b"));
    assert!(sent[0].1.contains(r#""stringValue":"from-env""#));
}

#[tokio::test]
async fn an_https_collector_stops_the_start() {
    let options = ServeOptions::from_json(
        &serde_json::json!({ "telemetry": { "endpoint": "https://vendor.example" } }).to_string(),
    )
    .unwrap();
    let Err(e) = fyrqo_server::serve(
        Arc::new(app()),
        options,
        ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec(),
    )
    .await
    else {
        panic!("started")
    };
    assert!(e.to_string().contains("plain HTTP"), "{e}");
}

#[tokio::test]
async fn audit_events_carry_the_trace_id() {
    let events: Arc<Mutex<Vec<String>>> = Arc::default();
    let keep = events.clone();
    let app = App::builder()
        .hooks(fyrqo::app::hook_fn(|ctx: Arc<fyrqo::Ctx>, next: fyrqo::app::Next| async move {
            ctx.audit("looked", Value::object::<_, String>([]));
            Ok(next.resolve(ctx).await)
        }))
        .audit(Arc::new(move |e: Value| {
            keep.lock().unwrap().push(e.to_json().unwrap_or_default());
            Box::pin(async { Ok(Value::Undefined) })
        }))
        .build()
        .unwrap();
    let options = ServeOptions::from_json(&serde_json::json!({ "telemetry": true }).to_string()).unwrap();
    let s = Server::new(Arc::new(app), options);
    s.fetch(get("/", &[("traceparent", PARENT)]), None).await;
    let events = events.lock().unwrap().clone();
    assert_eq!(events.len(), 1);
    assert!(
        events[0].contains(r#""event":"looked""#)
            && events[0].contains(r#""traceId":"4bf92f3577b34da6a3ce929d0e0e4736""#),
        "{}",
        events[0]
    );
}

/// The spans in each send to `/v1/traces`, in order.
fn spans_per_send(sent: &Sent) -> Vec<usize> {
    let sent = sent.lock().unwrap();
    sent.iter()
        .filter(|(head, _)| head.starts_with("POST /v1/traces "))
        .map(|(_, b)| b.matches("\"spanId\"").count())
        .collect()
}

#[tokio::test]
async fn batch_and_queue_bound_the_spans_per_send_and_held() {
    // `batch: 1`: each span is sent on its own, as soon as it ends.
    let (endpoint, sent) = collector().await;
    let options =
        ServeOptions::from_json(&serde_json::json!({ "telemetry": { "endpoint": endpoint, "batch": 1 } }).to_string())
            .unwrap();
    let s = Server::new(Arc::new(app()), options);
    for _ in 0..2 {
        s.fetch(get("/cart", &[("traceparent", PARENT)]), None).await;
    }
    // Export is asynchronous. Wait for the collector only where this test inspects its requests.
    s.flush_telemetry().await;
    assert_eq!(spans_per_send(&sent), [1, 1]);
    // `queue: 1`: while nothing is sent, only the newest span is held.
    let (endpoint, sent) = collector().await;
    let options = ServeOptions::from_json(
        &serde_json::json!({ "telemetry": { "endpoint": endpoint, "batch": 10, "queue": 1 } }).to_string(),
    )
    .unwrap();
    let s = Server::new(Arc::new(app()), options);
    for _ in 0..3 {
        s.fetch(get("/cart", &[("traceparent", PARENT)]), None).await;
    }
    s.flush_telemetry().await;
    assert_eq!(spans_per_send(&sent), [1]);
}

#[tokio::test]
async fn a_stalled_collector_never_holds_the_request() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let options =
        ServeOptions::from_json(&serde_json::json!({"telemetry":{"endpoint":endpoint,"batch":1}}).to_string()).unwrap();
    let s = Server::new(Arc::new(app()), options);
    let wait = std::time::Duration::from_secs(2);
    tokio::time::timeout(wait, s.fetch(get("/cart", &[("traceparent", PARENT)]), None))
        .await
        .expect("send waited for collector");
    let (_held, _) = tokio::time::timeout(wait, listener.accept()).await.unwrap().unwrap();
    tokio::time::timeout(wait, s.fetch(get("/cart", &[("traceparent", PARENT)]), None))
        .await
        .expect("next request waited for collector");
    assert_eq!(s.inflight(), 0);
}
