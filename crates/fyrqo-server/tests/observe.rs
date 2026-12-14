//! `Server-Timing` and slow-request logs (RFC 0029), and the route header kept from the client: the same cases as
//! `packages/fyrqo/test/serve/observe.test.ts`.

use fyrqo::{App, Body, PageModule, Request, Response, Route, Value};
use fyrqo_server::observe::SlowEntry;
use fyrqo_server::{ServeOptions, Server};
use std::sync::{Arc, Mutex};

/// A Fyrqo app with one page with a loader, at `/blog/[slug]`.
fn app() -> App {
    let mut blog = Route::new("/blog/[slug]");
    let mut p = PageModule::new(Arc::new(|_r, _p| Box::pin(async { Ok(Value::html("post".to_string())) })));
    p.load = Some(fyrqo::app::load_fn(|_| async { Ok(Value::str("post")) }));
    blog.page = Some(p);
    App::builder().route(blog).build().unwrap()
}

fn server(options: serde_json::Value) -> Server {
    Server::new(Arc::new(app()), ServeOptions::from_json(&options.to_string()).unwrap())
}

fn get(target: &str, headers: &[(&str, &str)]) -> Request {
    let mut b = http::Request::builder().uri(target).header("host", "x").header("accept", "text/html");
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::Empty).unwrap()
}

fn header(r: &Response, name: &str) -> Option<String> {
    r.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string)
}

fn names(value: Option<String>) -> Vec<String> {
    value.unwrap_or_default().split(',').filter_map(|e| e.split(';').next().map(|n| n.trim().to_string())).collect()
}

#[tokio::test]
async fn the_route_and_phases_never_reach_the_client() {
    let s = server(serde_json::json!({ "metrics": true }));
    let r = s.fetch(get("/blog/hello", &[]), None).await;
    assert_eq!(r.status(), 200);
    assert_eq!(header(&r, fyrqo::defaults::ROUTE_HEADER), None);
    assert_eq!(header(&r, fyrqo::defaults::TIMING_HEADER), None);
}

#[tokio::test]
async fn server_timing_only_with_the_profile_token_and_none_without_a_token_outside_dev() {
    let s = server(serde_json::json!({ "profile": true, "env": { "FYRQO_PROFILE_TOKEN": "t0" } }));
    let without = s.fetch(get("/blog/hello", &[]), None).await;
    assert_eq!(header(&without, "server-timing"), None);
    assert_eq!(header(&without, fyrqo::defaults::TIMING_HEADER), None);
    let wrong = s.fetch(get("/blog/hello", &[("authorization", "Bearer nope")]), None).await;
    assert_eq!(header(&wrong, "server-timing"), None);
    let right = s.fetch(get("/blog/hello", &[("authorization", "Bearer t0")]), None).await;
    let timing = header(&right, "server-timing");
    assert_eq!(names(timing.clone()), ["load", "render", "total"]);
    assert!(timing.unwrap_or_default().contains("load;desc=\"/blog/[slug]\";dur="));
    assert_eq!(header(&right, fyrqo::defaults::TIMING_HEADER), None);
    let open = server(serde_json::json!({ "profile": true }));
    assert_eq!(header(&open.fetch(get("/blog/hello", &[]), None).await, "server-timing"), None);
}

#[tokio::test]
async fn profile_slow_logs_each_slower_request_with_its_phases_without_sending_server_timing() {
    let lines: Arc<Mutex<Vec<String>>> = Arc::default();
    let keep = lines.clone();
    let s = server(serde_json::json!({ "profile": { "slow": 0 }, "requestId": true }))
        .with_slow_log(move |e: &SlowEntry| keep.lock().unwrap().push(serde_json::to_string(e).unwrap()));
    let r = s.fetch(get("/blog/hello?code=secret", &[]), None).await;
    assert_eq!(header(&r, "server-timing"), None);
    s.fetch(get("/nope", &[]), None).await;
    let lines = lines.lock().unwrap().clone();
    assert_eq!(lines.len(), 2);
    let page: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
    assert_eq!(page["method"], "GET");
    assert_eq!(page["path"], "/blog/hello?code=[redacted]");
    assert_eq!(page["route"], "/blog/[slug]");
    assert_eq!(page["status"], 200);
    assert_eq!(page["runtime"], "rust");
    assert_eq!(page["id"].as_str(), header(&r, "x-request-id").as_deref());
    let phases: Vec<&String> = page["phases"].as_object().unwrap().keys().collect();
    assert_eq!(phases, ["load", "render"]);
    assert!(page["ms"].as_f64().unwrap() > 0.0);
    assert!(!lines[1].contains("\"route\""));
    // Off unless set.
    let none: Arc<Mutex<Vec<String>>> = Arc::default();
    let keep = none.clone();
    let off = server(serde_json::json!({ "profile": true }))
        .with_slow_log(move |e: &SlowEntry| keep.lock().unwrap().push(serde_json::to_string(e).unwrap()));
    off.fetch(get("/blog/a", &[]), None).await;
    assert!(none.lock().unwrap().is_empty());
}
