//! `onStart` and `onStop` on the Rust server (RFC 0031 §5), with `server.listen` and the admin port (§4): the same
//! order as `packages/fyrqo/test/serve/hosts.test.ts` on Bun and Node. `onStart` runs once every listener is open,
//! readiness says `starting` meanwhile, and a request that comes then waits for it; a failed start closes the
//! listeners; `onStop` runs at the stop. Also what becomes of a request whose visitor leaves.

use bytes::Bytes;
use futures_util::FutureExt;
use fyrqo::app::{EndpointModule, error_fn, handler_fn};
use fyrqo::schema::Operation;
use fyrqo::{BoxFuture, Platform, Request, Response};
use fyrqo_server::{Fetch, FetchFn, Running, ServeOptions};
use http_body_util::{BodyExt, Empty};
use hyper_util::rt::{TokioExecutor, TokioIo};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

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

/// Answers `/events` with an event stream without an end, and everything else with one that takes 300 ms.
struct Streams(Seen);

impl Fetch for Streams {
    fn fetch(&self, request: Request, _platform: Arc<dyn Platform>) -> BoxFuture<'static, Response> {
        let events = request.uri().path() == "/events";
        let seen = self.0.clone();
        let chunks = futures_util::stream::unfold(0, move |i| {
            let seen = seen.clone();
            async move {
                tokio::time::sleep(Duration::from_millis(30)).await;
                if i == 10 && !events {
                    seen.lock().unwrap().push("sent".into());
                    return None;
                }
                Some((Ok(Bytes::from(format!("line {i}\n"))), i + 1))
            }
        });
        let kind = if events { "text/event-stream" } else { "text/plain" };
        let answer = http::Response::builder().header("content-type", kind).body(fyrqo::Body::stream(chunks)).unwrap();
        Box::pin(async move { answer })
    }
    fn on_stop(&self, _env: &HashMap<String, String>) -> BoxFuture<'static, ()> {
        let seen = self.0.clone();
        Box::pin(async move { seen.lock().unwrap().push("stop".into()) })
    }
}

#[tokio::test]
async fn on_stop_waits_for_an_answer_that_is_still_made_not_for_an_event_stream() {
    let seen: Seen = Arc::default();
    let options = serde_json::json!({ "listen": ["127.0.0.1:0"], "shutdown": { "signals": false, "timeout": 2000 } });
    let options = ServeOptions::from_json(&options.to_string()).unwrap();
    let running = fyrqo_server::serve(Arc::new(Streams(seen.clone())), options, Vec::new()).await.unwrap();
    let port = running.addr.port();
    let answer = tokio::spawn(get(port, "/"));
    let events = tokio::spawn(get(port, "/events"));
    tokio::time::sleep(Duration::from_millis(100)).await;
    let stop = tokio::spawn(running.stop());
    let (seen_at, at) = (seen.clone(), std::time::Instant::now());
    until(move || seen_at.lock().unwrap().iter().any(|line| line == "stop")).await;
    assert!(at.elapsed() < Duration::from_millis(900), "onStop waited for the event stream");
    assert_eq!(*seen.lock().unwrap(), ["sent", "stop"]);
    let (status, text) = answer.await.unwrap().unwrap();
    assert_eq!((status, text.lines().count()), (200, 10));
    events.abort();
    stop.await.unwrap();
}

#[tokio::test]
async fn a_stop_ends_the_channels_each_with_its_leave() {
    use futures_util::{SinkExt, StreamExt};
    use fyrqo::realtime::{Channel, handler_fn};
    use tokio_tungstenite::tungstenite::Message;
    let seen: Seen = Arc::default();
    let note = |line: &'static str, ms: u64| {
        let seen = seen.clone();
        handler_fn(move |_, _| {
            let seen = seen.clone();
            async move {
                tokio::time::sleep(Duration::from_millis(ms)).await;
                seen.lock().unwrap().push(line.into());
                Ok(fyrqo::Value::Undefined)
            }
        })
    };
    let stops = seen.clone();
    let app = fyrqo::App::builder()
        .channel(Channel::new("chat").handler("save", note("saved", 200)).handler("leave", note("left", 100)))
        .on_stop(Arc::new(move |_| {
            stops.lock().unwrap().push("stop".into());
            Box::pin(async { Ok(fyrqo::Value::Undefined) })
        }))
        .build()
        .unwrap();
    let options = ServeOptions::from_json(r#"{"listen":["127.0.0.1:0"],"shutdown":{"signals":false}}"#).unwrap();
    let running = fyrqo_server::serve(Arc::new(app), options, Vec::new()).await.unwrap();
    let port = running.addr.port();
    let mut sockets = Vec::new();
    let mut streams = Vec::new();
    for _ in 0..3 {
        let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let url = format!("ws://127.0.0.1:{port}/_fyrqo/ch/chat");
        let (mut socket, _) = tokio_tungstenite::client_async(url.as_str(), tcp).await.unwrap();
        assert!(socket.next().await.unwrap().unwrap().into_text().unwrap().contains("hello"));
        sockets.push(socket);
        streams.push(tokio::spawn(get(port, "/_fyrqo/ch/chat")));
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    sockets[0].send(Message::text(r#"{"t":"emit","e":"save"}"#)).await.unwrap();
    tokio::time::sleep(Duration::from_millis(50)).await;
    let clients = async {
        for mut socket in sockets {
            let Some(Ok(Message::Close(Some(why)))) = socket.next().await else { panic!("ended without a reason") };
            assert_eq!((u16::from(why.code), why.reason.as_str()), (1001, "Going away"));
            // The client's own side of the end.
            let _ = socket.next().await;
        }
        for stream in streams {
            let (status, text) = stream.await.unwrap().expect("the whole stream");
            assert!(status == 200 && text.starts_with(r#"data: {"t":"hello""#), "{text}");
        }
    };
    let stop = async { tokio::join!(running.stop(), clients) };
    tokio::time::timeout(Duration::from_secs(3), stop).await.expect("long before the timeout");
    let mut seen = seen.lock().unwrap().clone();
    assert_eq!(seen.pop().as_deref(), Some("stop"));
    seen.sort();
    assert_eq!(seen, ["left", "left", "left", "left", "left", "left", "saved"]);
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

#[cfg(unix)]
#[tokio::test]
async fn a_signal_while_on_start_works_ends_the_server_and_waits_for_nothing() {
    // The tests hear it too, so that it never ends them.
    let _heard = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::hangup()).unwrap();
    for args in [vec![], vec!["--jobs".to_string(), "only".to_string()]] {
        let seen: Seen = Arc::default();
        // Nobody opens its gate: a database that does not come.
        let app = Arc::new(Lifecycle { seen: seen.clone(), gate: Arc::default(), fail: false });
        let (port, admin) = free_ports();
        let mut options = options(port, admin);
        options.shutdown.signals = Some(fyrqo::spec::Toggle::On(vec!["SIGHUP".into()]));
        let mut serving = tokio::spawn(fyrqo_server::serve(app, options, args.clone()));
        while seen.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        let own = std::process::id().to_string();
        assert!(std::process::Command::new("kill").args(["-HUP", &own]).status().unwrap().success());
        let ended = tokio::time::timeout(Duration::from_secs(5), &mut serving).await;
        ended.unwrap_or_else(|_| panic!("still waits for onStart {args:?}")).unwrap().unwrap().wait().await;
        assert_eq!(*seen.lock().unwrap(), ["start", "stop"], "{args:?}");
    }
}

#[tokio::test]
async fn an_init_that_fails_is_tried_again_until_it_works() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    let runs = Arc::new(AtomicUsize::new(0));
    let counted = runs.clone();
    let app = fyrqo::App::builder()
        .init(Arc::new(move |_| {
            let run = counted.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move {
                match run {
                    0 => Err(fyrqo::Error::Other("no database".into())),
                    1 => panic!("no database, and a native hook that panics"),
                    _ => Ok(fyrqo::Value::Undefined),
                }
            })
        }))
        .build()
        .unwrap();
    let json = serde_json::json!({
        "listen": ["127.0.0.1:0"],
        "health": true,
        "restartDelay": 300,
        "shutdown": { "signals": false },
    });
    let options = ServeOptions::from_json(&json.to_string()).unwrap();
    let running = fyrqo_server::serve(Arc::new(app), options, Vec::new()).await.unwrap();
    let port = running.addr.port();
    let ready = async |status: u16, body: &str| {
        let wanted = Some((status, format!(r#"{{"status":"{body}"}}"#)));
        for _ in 0..400 {
            if get(port, "/_fyrqo/ready").await == wanted {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("readiness never said {body}");
    };
    ready(503, "failed").await;
    // Between the tries a request waits for nothing, and starts nothing.
    let unavailable = r#"{"type":"about:blank","title":"Service Unavailable","status":503,"detail":"Service Unavailable","message":"Service Unavailable"}"#.to_string();
    assert_eq!(get(port, "/").await, Some((503, unavailable)));
    assert_eq!(runs.load(Ordering::SeqCst), 1);
    ready(200, "ready").await;
    assert_eq!(runs.load(Ordering::SeqCst), 3);
    assert_eq!(get(port, "/").await.map(|r| r.0), Some(404));
    running.stop().await;
}

#[tokio::test]
async fn a_disconnected_mutation_finishes_and_the_retry_gets_its_result() {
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
    let server = fyrqo_server::serve(Arc::new(app), opts, local()).await.unwrap();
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

/// Waits for `so`, on a busy machine too.
async fn until(so: impl Fn() -> bool) {
    let waiting = async {
        while !so() {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), waiting).await.expect("it never came to that");
}

/// An app that writes twice with 300 ms between, as an order does around a payment. It counts both writes, and the
/// visitors who had gone in between.
#[derive(Default)]
struct Orders {
    first: AtomicUsize,
    second: AtomicUsize,
    gone: AtomicUsize,
}

impl Orders {
    fn app(self: &Arc<Self>) -> Arc<dyn Fetch> {
        let orders = self.clone();
        Arc::new(FetchFn(move |_: Request, platform: Arc<dyn Platform>| {
            let orders = orders.clone();
            async move {
                orders.first.fetch_add(1, Ordering::SeqCst);
                let gone = platform.gone();
                tokio::time::sleep(Duration::from_millis(300)).await;
                orders.gone.fetch_add(usize::from(gone.now_or_never().is_some()), Ordering::SeqCst);
                orders.second.fetch_add(1, Ordering::SeqCst);
                fyrqo::text("ordered", 200)
            }
        }))
    }
    async fn serve(self: &Arc<Self>) -> Running {
        // The time to receive a request is shorter than the app needs to answer it. Tests set the queue's limit.
        let options =
            r#"{ "shutdown": { "signals": false }, "limits": { "requestTimeout": 100 }, "reserveInterval": 60000 }"#;
        fyrqo_server::serve(self.app(), ServeOptions::from_json(options).unwrap(), local()).await.unwrap()
    }
    fn seen(&self) -> [usize; 3] {
        [&self.first, &self.second, &self.gone].map(|n| n.load(Ordering::SeqCst))
    }
    /// Drops `request` between its two writes, as a server does when the visitor leaves.
    async fn left<T>(&self, request: impl Future<Output = T>) {
        let before = self.seen()[0];
        tokio::select! {
            _ = request => panic!("answered before its visitor left"),
            () = until(|| self.seen()[0] > before) => {}
        }
    }
}

fn local() -> Vec<String> {
    ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec()
}

fn order(server: &Running) -> http::Request<Empty<Bytes>> {
    http::Request::post(format!("http://{}/order", server.addr)).body(Empty::new()).unwrap()
}

type Http2 = hyper::client::conn::http2::SendRequest<Empty<Bytes>>;

/// An HTTP/2 connection to the server, and the task that drives it.
async fn http2(server: &Running) -> (Http2, tokio::task::JoinHandle<()>) {
    http2_with_room(server, 2 << 20).await
}

/// `room`: the bytes of an answer that the server may send before the client reads them.
async fn http2_with_room(server: &Running, room: u32) -> (Http2, tokio::task::JoinHandle<()>) {
    let io = TokioIo::new(tokio::net::TcpStream::connect(server.addr).await.unwrap());
    let mut client = hyper::client::conn::http2::Builder::new(TokioExecutor::new());
    let (send, conn) = client.initial_stream_window_size(room).handshake(io).await.unwrap();
    (send, tokio::spawn(async move { conn.await.unwrap_or_default() }))
}

#[tokio::test]
async fn a_request_that_may_change_something_runs_to_its_end_without_its_visitor() {
    let orders = Arc::new(Orders::default());
    let server = orders.serve().await;

    // HTTP/1.1: the tab closes, and its connection.
    let mut socket = tokio::net::TcpStream::connect(server.addr).await.unwrap();
    socket.write_all(b"POST /order HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n").await.unwrap();
    until(|| orders.seen() == [1, 0, 0]).await;
    drop(socket);
    until(|| orders.seen() == [1, 1, 1]).await;

    // HTTP/2: a second click ends the first request's stream, and the connection stays.
    let (mut send, _driver) = http2(&server).await;
    orders.left(send.send_request(order(&server))).await;
    let second = send.send_request(order(&server)).await.unwrap();
    assert_eq!((second.status().as_u16(), orders.seen()), (200, [3, 3, 2]));

    // HTTP/2: the connection closes. A stop waits for the request as for any other.
    let (mut send, driver) = http2(&server).await;
    orders.left(send.send_request(order(&server))).await;
    driver.abort();
    let _ = driver.await;
    server.stop().await;
    assert_eq!(orders.seen(), [4, 4, 3]);

    // In a tower stack (axum), whose server drops the service's future.
    let mut service = fyrqo_server::FetchService::new(orders.app());
    let request = http::Request::post("/order").body(Empty::<Bytes>::new()).unwrap();
    orders.left(tower_service::Service::call(&mut service, request)).await;
    until(|| orders.seen() == [5, 5, 4]).await;
}

/// Until the app runs it, a request has changed nothing: a visitor who gives up takes it out of the queue.
#[tokio::test]
async fn a_request_whose_visitor_leaves_the_queue_does_not_run() {
    let orders = Arc::new(Orders::default());
    let server = orders.serve().await;
    let capacity = server.server.capacity().expect("on by default");
    capacity.set_limit(1);
    let (mut send, _driver) = http2(&server).await;
    let first = tokio::spawn(send.send_request(order(&server)));
    until(|| orders.seen() == [1, 0, 0]).await;
    tokio::select! {
        _ = send.send_request(order(&server)) => panic!("answered before its visitor left"),
        () = until(|| capacity.waiting() == 1) => {}
    }
    assert_eq!(first.await.unwrap().unwrap().status(), 200);
    until(|| server.server.inflight() == 0).await;
    assert_eq!(orders.seen(), [1, 1, 0]);
    server.stop().await;
}

#[tokio::test]
async fn the_time_to_receive_a_request_does_not_cut_its_handler() {
    let orders = Arc::new(Orders::default());
    let server = orders.serve().await;
    let (mut send, _driver) = http2(&server).await;
    let mut request = order(&server);
    request.headers_mut().insert("idempotency-key", "order-1".parse().unwrap());
    let answer = send.send_request(request).await.unwrap();
    assert_eq!((answer.status().as_u16(), orders.seen()), (200, [1, 1, 0]));
    server.stop().await;
}

/// Part of a body is not "no body": a handler that can do without one does not run on it. Neither is it an error of
/// the app's.
#[tokio::test]
async fn a_request_whose_body_does_not_arrive_does_not_run_without_it() {
    let (runs, reads) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
    let (ran, read) = (runs.clone(), reads.clone());
    let mut typed = EndpointModule::default();
    typed.handlers.insert(
        "POST".into(),
        handler_fn(move |_| {
            ran.fetch_add(1, Ordering::SeqCst);
            async { Ok(fyrqo::text("saved", 200)) }
        }),
    );
    let mut plain = EndpointModule::default();
    plain.handlers.insert(
        "POST".into(),
        handler_fn(move |ctx| {
            read.fetch_add(1, Ordering::SeqCst);
            async move { Ok(fyrqo::text(ctx.text().await?, 200)) }
        }),
    );
    let optional =
        Operation { body: Some(serde_json::json!({ "type": "object" })), body_optional: true, ..Operation::default() };
    let [typed, plain] = [("/typed", typed), ("/plain", plain)].map(|(path, endpoint)| {
        let mut route = fyrqo::Route::new(path);
        route.endpoint = Some(endpoint);
        route
    });
    let reported: Seen = Arc::default();
    let reports = reported.clone();
    let app = fyrqo::App::builder()
        .route(typed)
        .route(plain)
        .operations(HashMap::from([("POST /typed".to_string(), optional)]))
        .on_error(error_fn(move |event: fyrqo::Value| {
            reports.lock().unwrap().push(event.get("error").get("message").to_js_string());
            async { Ok(fyrqo::Value::Undefined) }
        }))
        .build()
        .unwrap();
    let options = r#"{ "shutdown": { "signals": false }, "limits": { "requestTimeout": 200 } }"#;
    let options = ServeOptions::from_json(options).unwrap();
    let server = fyrqo_server::serve(Arc::new(app), options, local()).await.unwrap();
    let part = async |path: &str| {
        let head = format!("POST {path} HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\n");
        let mut socket = tokio::net::TcpStream::connect(server.addr).await.unwrap();
        socket.write_all(format!("{head}Content-Length: 100\r\n\r\n{{").as_bytes()).await.unwrap();
        socket
    };
    // The visitor leaves while sending it.
    for path in ["/typed", "/plain"] {
        let socket = part(path).await;
        until(|| server.server.inflight() == 1).await;
        drop(socket);
        until(|| server.server.inflight() == 0).await;
    }
    // Or is too slow.
    for path in ["/typed", "/plain"] {
        let mut answer = vec![0; 32];
        part(path).await.read_exact(&mut answer).await.unwrap();
        assert!(answer.starts_with(b"HTTP/1.1 408 "), "{path}: {}", String::from_utf8_lossy(&answer));
    }
    assert_eq!([&runs, &reads].map(|n| n.load(Ordering::SeqCst)), [0, 2]);
    assert_eq!(*reported.lock().unwrap(), Vec::<String>::new());
    server.stop().await;
}

/// Between two requests `keepAliveTimeout` holds, also when it is longer than the limit of the headers. 0 is no limit, as
/// on the TypeScript servers.
#[tokio::test]
async fn each_part_of_a_request_has_the_limit_that_is_set_for_it() {
    // The answers on one connection to a request that comes bit by bit, and to one more after a pause.
    let answers = async |limits: &str, pause: u64| {
        let app = FetchFn(|request: Request, _: Arc<dyn Platform>| async move {
            let body = request.into_body().bytes(None).await;
            fyrqo::text("", if body.is_ok() { 200 } else { 408 })
        });
        let options = format!(r#"{{ "shutdown": {{ "signals": false }}, "limits": {{ {limits} }} }}"#);
        let options = ServeOptions::from_json(&options).unwrap();
        let server = fyrqo_server::serve(Arc::new(app), options, local()).await.unwrap();
        let mut socket = tokio::net::TcpStream::connect(server.addr).await.unwrap();
        let parts = [
            ("POST / HTTP/1.1\r\nHost: localhost\r\n", 50),
            ("Content-Length: 4\r\n\r\n", 50),
            ("body", pause),
            ("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n", 0),
        ];
        for (part, after) in parts {
            let _ = socket.write_all(part.as_bytes()).await;
            tokio::time::sleep(Duration::from_millis(after)).await;
        }
        let mut told = Vec::new();
        let _ = socket.read_to_end(&mut told).await;
        server.stop().await;
        String::from_utf8_lossy(&told).matches("HTTP/1.1 200 ").count()
    };
    let counts = tokio::join!(
        answers(r#""headersTimeout": 1000, "keepAliveTimeout": 5"#, 1500),
        answers(r#""headersTimeout": 0"#, 50),
        answers(r#""requestTimeout": 0"#, 50),
        answers(r#""keepAliveTimeout": 0"#, 50),
    );
    assert_eq!(counts, (2, 2, 2, 2));
}

/// Serves `/large`, a text of that many bytes, and `/quiet`, a stream that says one word after three seconds. A client
/// may take nothing of an answer for one second.
async fn patient(large: usize) -> Running {
    let app = FetchFn(move |request: Request, _: Arc<dyn Platform>| async move {
        if request.uri().path() == "/large" {
            return fyrqo::text("x".repeat(large), 200);
        }
        let last = futures_util::stream::once(async {
            tokio::time::sleep(Duration::from_secs(3)).await;
            Ok(Bytes::from_static(b"last"))
        });
        http::Response::new(fyrqo::Body::stream(last))
    });
    let options = r#"{ "shutdown": { "signals": false }, "limits": { "requestTimeout": 1000 } }"#;
    let options = ServeOptions::from_json(options).unwrap();
    fyrqo_server::serve(Arc::new(app), options, local()).await.unwrap()
}

/// A client that takes nothing of an answer for `requestTimeout` loses its connection. A slow one keeps it, and so does
/// one whose answer has nothing to send for longer.
#[tokio::test]
async fn a_client_that_takes_nothing_of_an_answer_is_let_go() {
    const LARGE: usize = 30_000_000;
    let server = patient(LARGE).await;
    // Waits for `first` milliseconds, then takes a megabyte at a time with a pause of `each` after it.
    let take = async |path: &str, first: u64, each: u64| {
        let mut socket = tokio::net::TcpStream::connect(server.addr).await.unwrap();
        let request = format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
        socket.write_all(request.as_bytes()).await.unwrap();
        tokio::time::sleep(Duration::from_millis(first)).await;
        let mut got = Vec::new();
        loop {
            let before = got.len();
            // An error is the end as well: the connection was closed before everything had come.
            let _ = (&mut socket).take(1_000_000).read_to_end(&mut got).await;
            if got.len() == before {
                return got;
            }
            tokio::time::sleep(Duration::from_millis(each)).await;
        }
    };
    let (nothing, slowly, quiet) = tokio::join!(take("/large", 4000, 0), take("/large", 0, 100), take("/quiet", 0, 0));
    assert!(nothing.len() < LARGE, "{} bytes", nothing.len());
    assert!(slowly.len() > LARGE, "{} bytes", slowly.len());
    assert!(String::from_utf8_lossy(&quiet).contains("last"));
    server.stop().await;
}

/// `keepAliveTimeout` over HTTP/2: a browser answers the server's PINGs for as long as its tab is open, which is not a
/// request. The time begins when the last answer has gone out.
#[tokio::test]
async fn an_http2_connection_without_a_request_is_closed_too() {
    let app = FetchFn(|_: Request, _: Arc<dyn Platform>| async {
        // Longer than the limit before the answer, and in the middle of it.
        tokio::time::sleep(Duration::from_millis(1300)).await;
        let late = futures_util::stream::once(async {
            tokio::time::sleep(Duration::from_millis(1300)).await;
            Ok(Bytes::from_static(b"late"))
        });
        http::Response::new(fyrqo::Body::stream(late))
    });
    let options = r#"{ "shutdown": { "signals": false }, "limits": { "keepAliveTimeout": 1, "headersTimeout": 500 } }"#;
    let options = ServeOptions::from_json(options).unwrap();
    let server = fyrqo_server::serve(Arc::new(app), options, local()).await.unwrap();
    let (mut send, driver) = http2(&server).await;
    let answer = send.send_request(order(&server)).await.unwrap();
    assert_eq!(answer.into_body().collect().await.unwrap().to_bytes(), "late");
    let idle = std::time::Instant::now();
    // The client holds on to it.
    let closed = tokio::time::timeout(Duration::from_secs(5), driver).await;
    closed.expect("an idle HTTP/2 connection stays open").unwrap();
    assert!(idle.elapsed() >= Duration::from_millis(900), "closed after {:?}", idle.elapsed());
    assert!(send.is_closed());

    // Neither is one kept that never says a word.
    let mut silent = tokio::net::TcpStream::connect(server.addr).await.unwrap();
    let ended = tokio::time::timeout(Duration::from_secs(5), silent.read_to_end(&mut Vec::new())).await;
    ended.expect("a client that says nothing keeps its connection").unwrap();
    server.stop().await;
}

/// Nor is a connection idle while its client still takes an answer that the server has whole in memory: on a slow network
/// a page asks for its next files long after the server made the first ones.
#[tokio::test]
async fn an_http2_connection_stays_while_its_client_takes_an_answer() {
    const LARGE: usize = 4_000_000;
    let app = FetchFn(|_: Request, _: Arc<dyn Platform>| async { fyrqo::text("x".repeat(LARGE), 200) });
    let options = r#"{ "shutdown": { "signals": false }, "limits": { "keepAliveTimeout": 1, "headersTimeout": 500 } }"#;
    let options = ServeOptions::from_json(options).unwrap();
    let server = fyrqo_server::serve(Arc::new(app), options, local()).await.unwrap();
    let (mut send, _driver) = http2_with_room(&server, 1 << 16).await;
    let started = std::time::Instant::now();
    for _ in 0..2 {
        assert!(!send.is_closed(), "closed after {:?}", started.elapsed());
        let (mut body, mut bytes) = (send.send_request(order(&server)).await.unwrap().into_body(), 0);
        while let Some(frame) = body.frame().await {
            bytes += frame.unwrap().into_data().unwrap().len();
            tokio::time::sleep(Duration::from_millis(8)).await;
        }
        assert_eq!(bytes, LARGE);
    }
    assert!(started.elapsed() > Duration::from_secs(3), "{:?}", started.elapsed());
    server.stop().await;
}

/// Over HTTP/2 the answer ends that the client takes nothing of, and the others of the connection go on.
#[tokio::test]
async fn an_http2_answer_that_the_client_takes_nothing_of_ends_alone() {
    const LARGE: usize = 4_000_000;
    let server = patient(LARGE).await;
    let (send, _driver) = http2(&server).await;
    let ask = async |path: &str| {
        let request = hyper::Request::get(format!("http://{}{path}", server.addr)).body(Empty::new()).unwrap();
        send.clone().send_request(request).await.unwrap().into_body()
    };
    let unread = async {
        let body = ask("/large").await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        body.collect().await.map(|all| all.to_bytes().len())
    };
    let slowly = async {
        let (mut body, mut bytes) = (ask("/large").await, 0);
        while let Some(frame) = body.frame().await {
            bytes += frame.unwrap().into_data().unwrap().len();
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        bytes
    };
    let quiet = async { ask("/quiet").await.collect().await.unwrap().to_bytes() };
    let (unread, slowly, quiet) = tokio::join!(unread, slowly, quiet);
    assert!(unread.is_err(), "{unread:?}");
    assert_eq!((slowly, quiet), (LARGE, Bytes::from_static(b"last")));
    server.stop().await;
}

/// Streams that open and close again leave their requests running: no more of them than a connection may have open.
#[tokio::test]
async fn closing_streams_starts_no_more_requests_than_a_connection_may_run() {
    let most = usize::try_from(fyrqo::defaults::CONNECTION_RUNS).unwrap();
    let (started, open) = (Arc::new(AtomicUsize::new(0)), Arc::new(tokio::sync::Semaphore::new(0)));
    let (count, gate) = (started.clone(), open.clone());
    let app = FetchFn(move |_: Request, _: Arc<dyn Platform>| {
        count.fetch_add(1, Ordering::SeqCst);
        let gate = gate.clone();
        async move {
            let _ = gate.acquire().await;
            fyrqo::text("done", 200)
        }
    });
    let options = ServeOptions::from_json(r#"{ "shutdown": { "signals": false } }"#).unwrap();
    let server = fyrqo_server::serve(Arc::new(app), options, local()).await.unwrap();
    let (mut send, _driver) = http2(&server).await;
    for n in 1..=most {
        tokio::select! {
            _ = send.send_request(order(&server)) => panic!("request {n} was answered"),
            () = until(|| started.load(Ordering::SeqCst) == n) => {}
        }
    }
    let next = tokio::spawn(send.send_request(order(&server)));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(started.load(Ordering::SeqCst), most);
    open.add_permits(1);
    let answer = tokio::time::timeout(Duration::from_secs(5), next).await.expect("a place was free again");
    assert_eq!(answer.unwrap().unwrap().status(), 200);
    server.stop().await;
}
