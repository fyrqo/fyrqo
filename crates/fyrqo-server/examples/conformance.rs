//! The conformance app on fyrqo-server (the same endpoints as `e2e/server/js-server.ts`).

use fyrqo::{Body, Platform, Request, Response};
use fyrqo_server::{FetchFn, ServeOptions};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

/// What `/order` has written: twice for each order, with time in between.
static ORDERS: [AtomicUsize; 2] = [const { AtomicUsize::new(0) }; 2];

/// A Fyrqo app with one channel, `echo`, for the WebSocket check.
fn channels() -> &'static fyrqo::App {
    static APP: std::sync::OnceLock<fyrqo::App> = std::sync::OnceLock::new();
    APP.get_or_init(|| {
        let echo = fyrqo::realtime::Channel::new("echo")
            .handler("say", fyrqo::realtime::handler_fn(|_conn, data| async move { Ok(data) }));
        fyrqo::App::builder().channel(echo).build().expect("channel app")
    })
}

async fn app(request: Request, platform: Arc<dyn Platform>) -> Response {
    let path = request.uri().path().to_string();
    if path.starts_with("/_fyrqo/ch/") {
        return channels().fetch(request, platform).await;
    }
    match path.as_str() {
        "/echo" => {
            let method = request.method().to_string();
            match request.into_body().bytes(None).await {
                Ok(b) => fyrqo::json(&serde_json::json!({ "method": method, "body": String::from_utf8_lossy(&b) })),
                Err(e) => std::panic::panic_any(e.to_string()),
            }
        }
        "/stream" => {
            let s = futures_util::stream::unfold(0, |i| async move {
                if i == 3 {
                    return None;
                }
                tokio::time::sleep(Duration::from_millis(60)).await;
                Some((Ok::<_, fyrqo::body::BoxError>(bytes::Bytes::from(format!("chunk{i}\n"))), i + 1))
            });
            let mut r = http::Response::new(Body::stream(s));
            r.headers_mut().insert("content-type", "text/plain; charset=utf-8".parse().unwrap());
            r.headers_mut().insert("x-accel-buffering", "no".parse().unwrap());
            r
        }
        "/slow" => {
            tokio::time::sleep(Duration::from_millis(400)).await;
            fyrqo::text("done", 200)
        }
        "/order" => {
            ORDERS[0].fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(300)).await;
            ORDERS[1].fetch_add(1, Ordering::SeqCst);
            fyrqo::text("ordered", 200)
        }
        "/orders" => {
            let [first, second] = [0, 1].map(|n| ORDERS[n].load(Ordering::SeqCst));
            fyrqo::json(&serde_json::json!({ "first": first, "second": second }))
        }
        "/cookies" => {
            let mut r = fyrqo::text("c", 200);
            r.headers_mut().append("set-cookie", "a=1".parse().unwrap());
            r.headers_mut().append("set-cookie", "b=2".parse().unwrap());
            r
        }
        "/big" => {
            let mut r = fyrqo::text("a".repeat(4000), 200);
            r.headers_mut().insert("content-type", "text/plain; charset=utf-8".parse().unwrap());
            r
        }
        "/env" => fyrqo::json(&serde_json::json!({ "include": platform.env("FYRQO_ROUTES_INCLUDE") })),
        "/whoami" => {
            fyrqo::json(&serde_json::json!({ "url": request.uri().to_string(), "ip": platform.client_address() }))
        }
        // What a Fyrqo app tells the server it asks: its route, and its phases.
        "/routed" => {
            let mut r = fyrqo::text("routed", 200);
            r.headers_mut().insert(fyrqo::defaults::ROUTE_HEADER, "/items/[id]".parse().unwrap());
            if platform.observe().timing {
                r.headers_mut().insert(fyrqo::defaults::TIMING_HEADER, "handler;dur=1".parse().unwrap());
            }
            r
        }
        "/panic" => panic!("boom"),
        _ => fyrqo::text("Not found", 404),
    }
}

fn main() -> std::io::Result<()> {
    let mut options = serde_json::json!({
        "host": "127.0.0.1",
        // Compression and the static files' `ETag` are opt-in: the checks cover both.
        "static": { "dir": std::env::var("CONFORMANCE_STATIC").unwrap_or_default(), "etag": true },
        "compression": true,
        "health": true,
        "requestId": true,
        "trustProxy": 1,
        "forwardedHost": true,
        "limits": { "bodyBytes": 1000 },
        "shutdown": { "timeout": 3000 },
        "metrics": true,
        "logs": true,
        // The collector is the suite's (`OTEL_EXPORTER_OTLP_ENDPOINT`), and it is busy.
        "telemetry": { "batch": 10 },
        "profile": true,
        "env": { "FYRQO_PROFILE_TOKEN": "conformance-profile" }
    });
    // What one of the checks runs the server with.
    if let Some(serde_json::Value::Object(more)) =
        std::env::var("CONFORMANCE_OPTIONS").ok().and_then(|text| serde_json::from_str(&text).ok())
    {
        for (name, value) in more {
            options[name] = value;
        }
    }
    let options = ServeOptions::from_json(&options.to_string()).map_err(std::io::Error::other)?;
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build()?;
    rt.block_on(async move {
        let running = fyrqo_server::serve(Arc::new(FetchFn(app)), options, std::env::args().skip(1).collect()).await?;
        println!("ready {}", running.addr.port());
        running.wait().await;
        Ok(())
    })
}
