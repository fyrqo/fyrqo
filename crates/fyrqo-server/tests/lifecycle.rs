//! `onStart` and `onStop` on the Rust server (RFC 0031 §5), with `server.listen` and the admin port (§4): the same
//! order as `packages/fyrqo/test/serve/hosts.test.ts` on Bun and Node. `onStart` runs once every listener is open,
//! readiness says `starting` meanwhile, and a request that comes then waits for it; a failed start closes the
//! listeners; `onStop` runs at the stop.

use bytes::Bytes;
use fyrqo::{BoxFuture, Platform, Request, Response};
use fyrqo_server::{Fetch, ServeOptions};
use http_body_util::{BodyExt, Empty};
use hyper_util::rt::TokioIo;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

type Seen = Arc<Mutex<Vec<String>>>;

/// An app whose `onStart` waits for `gate` (and fails with `fail`), recording into `seen`; it answers with `seen`.
struct Lifecycle {
    seen: Seen,
    gate: Arc<tokio::sync::Notify>,
    fail: bool,
}

impl Fetch for Lifecycle {
    fn fetch(&self, _request: Request, _platform: Arc<dyn Platform>) -> BoxFuture<'static, Response> {
        let body = self.seen.lock().unwrap().join(",");
        Box::pin(async move { fyrqo::text(body, 200) })
    }
    fn on_start(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, Result<(), String>> {
        let (seen, gate, fail) = (self.seen.clone(), self.gate.clone(), self.fail);
        seen.lock().unwrap().push("start".into());
        Box::pin(async move {
            gate.notified().await;
            if fail {
                return Err("[fyrqo] onStart of src/hooks.ts failed: no database".into());
            }
            seen.lock().unwrap().push("started".into());
            Ok(())
        })
    }
    fn on_stop(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, ()> {
        let seen = self.seen.clone();
        Box::pin(async move { seen.lock().unwrap().push("stop".into()) })
    }
}

/// Hold both reservations until the OS has picked distinct ports. The test connects before
/// `serve` returns its running handle, so it needs both addresses in advance.
fn free_ports() -> (u16, u16) {
    let main = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let admin = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    (main.local_addr().unwrap().port(), admin.local_addr().unwrap().port())
}

async fn get(port: u16, path: &str) -> Option<(u16, String)> {
    let io = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.ok()?;
    let (mut send, conn) = hyper::client::conn::http1::handshake(TokioIo::new(io)).await.ok()?;
    tokio::spawn(conn);
    let req = http::Request::get(path).header("host", "localhost").body(Empty::<Bytes>::new()).unwrap();
    let res = send.send_request(req).await.ok()?;
    let status = res.status().as_u16();
    let body = res.into_body().collect().await.ok()?.to_bytes();
    Some((status, String::from_utf8_lossy(&body).into_owned()))
}

fn options(port: u16, admin: u16) -> ServeOptions {
    let json = serde_json::json!({
        "listen": [format!("127.0.0.1:{port}")],
        "admin": { "port": admin, "host": "127.0.0.1" },
        "health": true,
        "shutdown": { "signals": false },
    });
    ServeOptions::from_json(&json.to_string()).unwrap()
}

#[tokio::test]
async fn on_start_runs_once_every_listener_is_open_and_a_request_meanwhile_waits_for_it() {
    tokio::time::timeout(std::time::Duration::from_secs(30), check_startup())
        .await
        .expect("server lifecycle stalled during startup, request handling or shutdown");
}

async fn check_startup() {
    let seen: Seen = Arc::default();
    let gate = Arc::new(tokio::sync::Notify::new());
    let app = Arc::new(Lifecycle { seen: seen.clone(), gate: gate.clone(), fail: false });
    let (port, admin) = free_ports();
    let starting = tokio::spawn(fyrqo_server::serve(app, options(port, admin), Vec::new()));
    while seen.lock().unwrap().is_empty() {
        if starting.is_finished() {
            match starting.await.unwrap() {
                Err(error) => panic!("listener startup failed before on_start: {error}"),
                Ok(_) => panic!("server started without waiting for on_start"),
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    // onStart runs: the admin listener answers, and readiness says `starting`.
    let ready = get(admin, "/_fyrqo/ready").await.unwrap();
    assert_eq!(ready, (503, r#"{"status":"starting"}"#.to_string()));
    let early = tokio::spawn(get(port, "/"));
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    assert!(!early.is_finished(), "a request during onStart waits for it");
    gate.notify_one();
    let running = starting.await.unwrap().unwrap();
    assert_eq!(early.await.unwrap(), Some((200, "start,started".to_string())));
    assert_eq!(get(admin, "/_fyrqo/ready").await.map(|r| r.0), Some(200));
    running.stop().await;
    assert_eq!(*seen.lock().unwrap(), ["start", "started", "stop"]);
}

#[tokio::test]
async fn a_failed_on_start_closes_the_listeners_and_stops_the_start() {
    let gate = Arc::new(tokio::sync::Notify::new());
    gate.notify_one();
    let app = Arc::new(Lifecycle { seen: Arc::default(), gate, fail: true });
    let (port, admin) = free_ports();
    let err = fyrqo_server::serve(app, options(port, admin), Vec::new()).await.err().unwrap();
    assert!(err.to_string().contains("no database"), "{err}");
    // Nothing stays running: both ports are free again.
    std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    std::net::TcpListener::bind(("127.0.0.1", admin)).unwrap();
}

#[tokio::test]
async fn a_disconnected_mutation_finishes_and_the_retry_gets_its_result() {
    use fyrqo::app::{EndpointModule, handler_fn};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let calls = Arc::new(AtomicUsize::new(0));
    let gate = Arc::new(tokio::sync::Notify::new());
    let started = Arc::new(tokio::sync::Notify::new());
    let mut module = EndpointModule { idempotent: Some(60), ..Default::default() };
    let state = (calls.clone(), started.clone(), gate.clone());
    module.handlers.insert(
        "POST".into(),
        handler_fn(move |_| {
            let (calls, started, gate) = state.clone();
            async move {
                if calls.fetch_add(1, Ordering::SeqCst) == 0 {
                    started.notify_one();
                    gate.notified().await;
                }
                Ok(fyrqo::text("saved", 200))
            }
        }),
    );
    let mut route = fyrqo::Route::new("/save");
    route.endpoint = Some(module);
    let app = fyrqo::App::builder().route(route).build().unwrap();
    let opts = ServeOptions::from_json(
        r#"{"shutdown":{"signals":false},"limits":{"keepAliveTimeout":1,"headersTimeout":15000}}"#,
    )
    .unwrap();
    let args = ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec();
    let server = fyrqo_server::serve(Arc::new(app), opts, args).await.unwrap();
    let request = b"POST /save HTTP/1.1\r\nHost: localhost\r\nIdempotency-Key: save-1\r\nContent-Length: 0\r\n\r\n";
    let wait = Duration::from_secs(5);
    let mut socket = tokio::net::TcpStream::connect(server.addr).await.unwrap();
    socket.write_all(request).await.unwrap();
    tokio::time::timeout(wait, started.notified()).await.unwrap();
    drop(socket);
    tokio::time::sleep(Duration::from_millis(100)).await;
    gate.notify_one();
    tokio::time::timeout(wait, async {
        while server.server.inflight() != 0 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let mut retry = tokio::net::TcpStream::connect(server.addr).await.unwrap();
    retry.write_all(request).await.unwrap();
    let mut reply = String::new();
    // The server itself must close this reused connection on its keep-alive deadline.
    tokio::time::timeout(wait, retry.read_to_string(&mut reply))
        .await
        .expect("idle connection ignored keepAliveTimeout")
        .unwrap();
    assert!(reply.starts_with("HTTP/1.1 200") && reply.contains("saved"), "{reply}");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    server.stop().await;
}
