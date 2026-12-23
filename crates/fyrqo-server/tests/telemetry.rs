//! `server.telemetry`: a span per request, continued from `traceparent`, and the metrics, sent as OTLP JSON. The
//! same cases as `packages/fyrqo/test/serve/telemetry.test.ts`, against a collector on a local port.

use fyrqo::{App, Body, PageModule, Request, Route, Value};
use fyrqo_server::{ServeOptions, Server};
use http_body_util::BodyExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const PARENT: &str = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

type Sent = Arc<Mutex<Vec<(String, String)>>>;

const TAKEN: &str = "200 OK\r\n";

/// A collector that keeps the request line, headers and body of what it was sent.
async fn collector() -> (String, Sent) {
    collector_that(|_| Some(TAKEN)).await
}

/// A collector that answers its nth request (from 1) with this status line and headers; with `None` it never answers.
async fn collector_that(answer: fn(usize) -> Option<&'static str>) -> (String, Sent) {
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
                            let nth = {
                                let mut kept = keep.lock().unwrap();
                                kept.push((head.to_string(), body.to_string()));
                                kept.len()
                            };
                            let Some(status) = answer(nth) else { return std::future::pending().await };
                            let answer = format!("HTTP/1.1 {status}content-length: 2\r\n\r\n{{}}");
                            let _ = stream.write_all(answer.as_bytes()).await;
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

/// What names the process in everything that a server with these variables sends (`name=value` each).
async fn named(env: serde_json::Value) -> Vec<String> {
    let (endpoint, sent) = collector().await;
    let options = serde_json::json!({ "telemetry": { "endpoint": endpoint, "serviceName": "shop" }, "env": env });
    let s = Server::new(Arc::new(app()), ServeOptions::from_json(&options.to_string()).unwrap());
    s.fetch(get("/cart", &[]), None).await;
    s.flush_telemetry().await;
    let sent = sent.lock().unwrap().clone();
    let named = |(body, part): (&str, &str)| -> Vec<String> {
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        let all = body[part][0]["resource"]["attributes"].as_array().unwrap();
        all.iter()
            .map(|a| format!("{}={}", a["key"].as_str().unwrap(), a["value"]["stringValue"].as_str().unwrap()))
            .collect()
    };
    let of = |path: &str| sent.iter().find(|(head, _)| head.contains(path)).unwrap().1.as_str();
    let traces = named((of("/v1/traces"), "resourceSpans"));
    assert_eq!(traces, named((of("/v1/metrics"), "resourceMetrics")));
    traces
}

/// The same cases as `packages/fyrqo/test/serve/telemetry.test.ts`.
#[tokio::test]
async fn every_process_has_a_name_of_its_own_and_the_given_attributes() {
    let own = [named(serde_json::json!({})).await, named(serde_json::json!({})).await];
    for of in &own {
        assert_eq!(
            (of[0].as_str(), of[2].as_str(), of[3].as_str()),
            ("service.name=shop", "telemetry.sdk.name=fyrqo", "telemetry.sdk.language=rust")
        );
        assert_eq!((of.len(), of[1].len()), (4, "service.instance.id=".len() + 36), "{}", of[1]);
    }
    assert_ne!(own[0][1], own[1][1]);
    let given = "deployment.environment.name=prod, service.instance.id=web-1,service.name=till,team=a%2Cb";
    let all = named(serde_json::json!({ "OTEL_RESOURCE_ATTRIBUTES": given })).await;
    assert_eq!(
        all[..4],
        ["service.name=till", "service.instance.id=web-1", "deployment.environment.name=prod", "team=a,b"]
    );
    let all = named(serde_json::json!({ "OTEL_RESOURCE_ATTRIBUTES": given, "OTEL_SERVICE_NAME": "from-env" })).await;
    assert_eq!(all[0], "service.name=from-env");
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

/// A server that sends to `endpoint` with these `telemetry` settings, and counts what it drops at `/_fyrqo/metrics`.
fn sending_to(endpoint: &str, mut telemetry: serde_json::Value) -> Server {
    telemetry["endpoint"] = endpoint.into();
    let options = serde_json::json!({ "telemetry": telemetry, "metrics": true });
    Server::new(Arc::new(app()), ServeOptions::from_json(&options.to_string()).unwrap())
}

async fn pages(s: &Server, n: usize) {
    for _ in 0..n {
        s.fetch(get("/cart", &[("traceparent", PARENT)]), None).await;
    }
}

/// Waits for the collector's `n`th request: it is sent in the background.
async fn asked(sent: &Sent, n: usize) {
    let since = Instant::now();
    while sent.lock().unwrap().len() < n {
        assert!(since.elapsed() < Duration::from_secs(10), "asked {} times, not {n}", sent.lock().unwrap().len());
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

async fn dropped(s: &Server) -> u64 {
    let answer = s.fetch(get("/_fyrqo/metrics", &[]), None).await;
    let text = String::from_utf8(answer.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    let line = text.lines().find_map(|l| l.strip_prefix("fyrqo_telemetry_spans_dropped_total "));
    line.unwrap_or_else(|| panic!("not counted in {text}")).parse().unwrap()
}

#[tokio::test]
async fn a_collector_that_is_away_is_asked_once_whatever_the_traffic() {
    let (endpoint, sent) = collector_that(|_| Some("503 Service Unavailable\r\nretry-after: 60\r\n")).await;
    let s = sending_to(&endpoint, serde_json::json!({ "batch": 10, "queue": 50 }));
    pages(&s, 10).await;
    asked(&sent, 1).await;
    // The batch is back in the queue, and the pause has begun, once the answer is read.
    tokio::time::sleep(Duration::from_millis(200)).await;
    pages(&s, 1000).await;
    s.flush_telemetry().await;
    assert_eq!(sent.lock().unwrap().len(), 1);
    assert_eq!(dropped(&s).await, 960);
}

#[tokio::test]
async fn retry_after_is_respected_and_then_the_spans_arrive() {
    let (endpoint, sent) =
        collector_that(|nth| Some(if nth == 1 { "429 Too Many Requests\r\nretry-after: 1\r\n" } else { TAKEN })).await;
    let s = sending_to(&endpoint, serde_json::json!({ "batch": 10 }));
    pages(&s, 10).await;
    asked(&sent, 1).await;
    let since = Instant::now();
    while sent.lock().unwrap().len() == 1 {
        pages(&s, 1).await;
        tokio::time::sleep(Duration::from_millis(5)).await;
        assert!(since.elapsed() < Duration::from_secs(10), "never asked again");
    }
    assert!(since.elapsed() >= Duration::from_millis(900), "asked again after {:?}", since.elapsed());
    s.flush_telemetry().await;
    let first = spans_per_send(&sent)[0];
    assert_eq!(first, 10);
    assert_eq!(dropped(&s).await, 0);
}

#[tokio::test]
async fn a_batch_refused_for_good_is_dropped_and_the_next_ones_are_sent() {
    let (endpoint, sent) = collector_that(|nth| Some(if nth == 1 { "400 Bad Request\r\n" } else { TAKEN })).await;
    let s = sending_to(&endpoint, serde_json::json!({ "batch": 10 }));
    pages(&s, 9).await;
    s.flush_telemetry().await;
    pages(&s, 5).await;
    s.flush_telemetry().await;
    assert_eq!(spans_per_send(&sent), [9, 5]);
    assert_eq!(sent.lock().unwrap().iter().filter(|(head, _)| head.starts_with("POST /v1/metrics ")).count(), 2);
    assert_eq!(dropped(&s).await, 9);
}

#[tokio::test]
async fn a_request_too_large_for_the_collector_goes_in_halves() {
    let (endpoint, sent) = collector_that(|nth| Some(if nth < 3 { "413 Content Too Large\r\n" } else { TAKEN })).await;
    let s = sending_to(&endpoint, serde_json::json!({ "batch": 100 }));
    pages(&s, 10).await;
    s.flush_telemetry().await;
    assert_eq!(spans_per_send(&sent), [10, 5, 3, 3, 3, 1]);
    pages(&s, 2).await;
    s.flush_telemetry().await;
    assert_eq!(spans_per_send(&sent).last(), Some(&2));
    assert_eq!(dropped(&s).await, 0);
}

#[tokio::test]
async fn what_a_visitor_writes_has_a_limit_in_a_span() {
    let (endpoint, sent) = collector().await;
    let s = sending_to(&endpoint, serde_json::json!({}));
    let agent = "x".repeat(7000);
    s.fetch(get("/cart", &[("traceparent", PARENT), ("user-agent", &agent)]), None).await;
    s.flush_telemetry().await;
    let body = sent.lock().unwrap()[0].1.clone();
    assert!(body.contains(&format!("\"{}\"", "x".repeat(512))), "{body}");
}

#[tokio::test]
async fn a_silent_collector_has_one_request_at_a_time_and_the_stop_waits_its_time_only() {
    let (endpoint, sent) = collector_that(|_| None).await;
    let s = sending_to(&endpoint, serde_json::json!({ "batch": 10, "queue": 50, "stopTimeout": 100 }));
    pages(&s, 1000).await;
    asked(&sent, 1).await;
    // Background work is what `idle` waits for, not telemetry.
    tokio::time::timeout(Duration::from_secs(5), s.idle()).await.expect("idle waited for the collector");
    let since = Instant::now();
    s.stop_telemetry(Duration::from_secs(60)).await;
    assert!(since.elapsed() < Duration::from_secs(5), "{:?}", since.elapsed());
    assert_eq!(sent.lock().unwrap().len(), 1);
    assert_eq!(dropped(&s).await, 1000);
}

#[tokio::test]
async fn a_stop_without_time_for_the_collector_sends_nothing() {
    let (endpoint, sent) = collector().await;
    let s = sending_to(&endpoint, serde_json::json!({ "batch": 10, "stopTimeout": 0 }));
    pages(&s, 5).await;
    s.stop_telemetry(Duration::from_secs(60)).await;
    assert_eq!(sent.lock().unwrap().len(), 0);
    assert_eq!(dropped(&s).await, 5);
}

#[tokio::test]
async fn a_silent_collector_leaves_on_stop_its_time() {
    let (endpoint, sent) = collector_that(|_| None).await;
    let stopped = Arc::new(AtomicBool::new(false));
    let done = stopped.clone();
    let app = App::builder()
        .on_stop(Arc::new(move |_env| {
            let done = done.clone();
            Box::pin(async move {
                tokio::time::sleep(Duration::from_millis(300)).await;
                done.store(true, Ordering::SeqCst);
                Ok(Value::Undefined)
            })
        }))
        .build()
        .unwrap();
    let options = serde_json::json!({
        "port": 0, "host": "127.0.0.1", "shutdown": { "timeout": 2000 },
        "telemetry": { "endpoint": endpoint, "batch": 1 }
    });
    let options = ServeOptions::from_json(&options.to_string()).unwrap();
    let running = fyrqo_server::serve(Arc::new(app), options, Vec::new()).await.unwrap();
    running.server.fetch(get("/", &[("traceparent", PARENT)]), None).await;
    asked(&sent, 1).await;
    let since = Instant::now();
    running.stop().await;
    assert!(stopped.load(Ordering::SeqCst), "onStop had no time");
    assert!(since.elapsed() < Duration::from_secs(5), "{:?}", since.elapsed());
}
