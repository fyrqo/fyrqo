//! `server.reserve` and `server.queue` (RFC 0026): at the limit, requests wait in a bounded queue; a full queue answers
//! 503 with `Retry-After`, counted in the metrics; health answers at once. The same case as
//! `packages/fyrqo/test/serve/capacity.test.ts`. Below the limit, slow code of one request holds up no other.

use bytes::Bytes;
use fyrqo::{App, Body, Method, Platform, Request, Response};
use fyrqo_server::{FetchFn, ServeOptions, Server};
use http_body_util::{BodyExt, Empty};
use hyper_util::rt::TokioIo;
use std::sync::Arc;
use std::time::{Duration, Instant};

fn get(path: &str) -> Request {
    http::Request::builder().uri(path).header("host", "x").body(Body::Empty).unwrap()
}

async fn text(r: Response) -> String {
    String::from_utf8(r.into_body().bytes(None).await.unwrap().to_vec()).unwrap()
}

#[tokio::test]
async fn a_full_queue_answers_503_with_retry_after_and_health_answers_at_once() {
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    let open = gate.clone();
    let app = FetchFn(move |_req: Request, _p: Arc<dyn Platform>| {
        let gate = gate.clone();
        async move {
            let _ = gate.acquire().await;
            fyrqo::text("done", 200)
        }
    });
    let options = ServeOptions::from_json(r#"{ "health": true, "metrics": true, "queue": 1 }"#).unwrap();
    let s = Arc::new(Server::new(Arc::new(app), options));
    s.capacity().expect("on by default").set_limit(1);
    let first = tokio::spawn({
        let s = s.clone();
        async move { s.fetch(get("/a"), None).await }
    });
    // The first runs before the second queues behind it.
    while s.capacity().unwrap().running() == 0 {
        tokio::task::yield_now().await;
    }
    let second = tokio::spawn({
        let s = s.clone();
        async move { s.fetch(get("/b"), None).await }
    });
    while s.capacity().unwrap().waiting() == 0 {
        tokio::task::yield_now().await;
    }
    let third = s.fetch(get("/c"), None).await;
    assert_eq!(third.status(), 503);
    assert_eq!(third.headers().get("retry-after").unwrap(), "1");
    assert_eq!(s.fetch(get("/_fyrqo/health"), None).await.status(), 200);
    open.add_permits(2);
    assert_eq!(text(first.await.unwrap()).await, "done");
    assert_eq!(text(second.await.unwrap()).await, "done");
    let metrics = text(s.fetch(get("/_fyrqo/metrics"), None).await).await;
    assert!(metrics.contains(r#"fyrqo_requests_total{method="GET",route="",status="503"} 1"#), "{metrics}");
    assert!(metrics.contains(r#"fyrqo_requests_total{method="GET",route="",status="200"} 2"#), "{metrics}");
}

#[test]
fn reserve_0_turns_admission_off() {
    let app = FetchFn(|_req: Request, _p: Arc<dyn Platform>| async { fyrqo::text("ok", 200) });
    let s = Server::new(Arc::new(app), ServeOptions::from_json(r#"{ "reserve": 0 }"#).unwrap());
    assert!(s.capacity().is_none());
}

/// One request on a connection of its own.
async fn ask(port: u16, path: &str) -> Option<u16> {
    let io = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.ok()?;
    let (mut send, conn) = hyper::client::conn::http1::handshake(TokioIo::new(io)).await.ok()?;
    tokio::spawn(conn);
    let req = http::Request::get(path).header("host", "localhost").body(Empty::<Bytes>::new()).unwrap();
    let res = send.send_request(req).await.ok()?;
    let status = res.status().as_u16();
    res.into_body().collect().await.ok()?;
    Some(status)
}

/// How long health checks take on a server with one worker thread, on a machine with more cores, while 60 visitors ask
/// for pages of 25 ms of work: the slowest of ten in a row, or none when that is over 300 ms for too long.
fn beside_busy_pages(first: Duration) -> Option<Duration> {
    let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let app = FetchFn(move |_: Request, _: Arc<dyn Platform>| async move {
        if !first.is_zero() {
            tokio::time::sleep(first).await;
        }
        let start = Instant::now();
        while start.elapsed() < Duration::from_millis(25) {
            std::hint::spin_loop();
        }
        fyrqo::text("page", 200)
    });
    let options = serde_json::json!({
        "listen": [format!("127.0.0.1:{port}")],
        "health": true,
        "reserveInterval": 100,
        "shutdown": { "signals": false },
    });
    let options = ServeOptions::from_json(&options.to_string()).unwrap();
    let server = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().unwrap();
    let running = server.block_on(fyrqo_server::serve(Arc::new(app), options, Vec::new())).unwrap();
    let clients = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
    let slowest = clients.block_on(async {
        for _ in 0..60 {
            tokio::spawn(async move { while ask(port, "/page").await == Some(200) {} });
        }
        // Until the first of them are being made.
        tokio::time::sleep(Duration::from_millis(300)).await;
        let (start, mut quick) = (Instant::now(), Vec::new());
        while quick.len() < 10 {
            if start.elapsed() > Duration::from_secs(15) {
                return None;
            }
            let asked = Instant::now();
            assert_eq!(ask(port, "/_fyrqo/health").await, Some(200));
            let took = asked.elapsed();
            if took < Duration::from_millis(300) {
                quick.push(took)
            } else {
                quick.clear()
            }
            // Pages that wait leave gaps, which are no proof.
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        quick.into_iter().max()
    });
    clients.shutdown_background();
    drop(running);
    server.shutdown_background();
    slowest
}

/// The slowest of ten answers to `/` while a server with this many worker threads is at work on so many requests for
/// `/slow`, which takes a second.
fn beside_slow_code<F>(workers: u32, many: usize, slow: fn() -> F) -> Duration
where
    F: Future<Output = String> + Send + 'static,
{
    let app = App::builder()
        .api(Method::GET, "/slow", move |_| async move { Ok(fyrqo::text(slow().await, 200)) })
        .api(Method::GET, "/", |_| async { Ok(fyrqo::text("ok", 200)) })
        .build()
        .unwrap();
    let options =
        ServeOptions::from_json(r#"{ "listen": ["127.0.0.1:0"], "shutdown": { "signals": false } }"#).unwrap();
    // As a program makes it.
    let flags = ["--workers".to_string(), workers.to_string()];
    let server = fyrqo_server::capacity::runtime(&options, &flags).unwrap();
    let running = server.block_on(fyrqo_server::serve(Arc::new(app), options, Vec::new())).unwrap();
    let port = running.addr.port();
    let client = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().unwrap();
    let slowest = client.block_on(async {
        // The server has nothing to do before.
        tokio::time::sleep(Duration::from_millis(200)).await;
        let slow: Vec<_> = (0..many).map(|_| tokio::spawn(ask(port, "/slow"))).collect();
        tokio::time::sleep(Duration::from_millis(100)).await;
        let mut slowest = Duration::ZERO;
        for _ in 0..10 {
            let asked = Instant::now();
            assert_eq!(ask(port, "/").await, Some(200));
            slowest = slowest.max(asked.elapsed());
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        for one in slow {
            assert_eq!(one.await.unwrap(), Some(200));
        }
        slowest
    });
    drop(running);
    server.shutdown_background();
    slowest
}

async fn compute() -> String {
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(1) {
        std::hint::spin_loop();
    }
    "computed".to_string()
}

#[test]
fn requests_that_compute_for_a_second_hold_up_no_other() {
    // Fewer than there are workers, and more.
    for many in [1, 4] {
        let slowest = beside_slow_code(2, many, compute);
        // The slow code goes on for 900 ms more.
        assert!(slowest < Duration::from_millis(300), "{many}: {slowest:?}");
    }
}

#[fyrqo::export]
pub fn resize(name: &str) -> String {
    std::thread::sleep(Duration::from_secs(1));
    format!("{name}.webp")
}

/// A Rust function without `async` that waits for a file or computes: on a server with one thread for its requests.
#[test]
fn a_slow_rust_function_holds_up_no_other_request() {
    let slowest = beside_slow_code(1, 1, || async {
        fyrqo::bridge::call_export("resize", __fyrqo_export_resize, &["photo".into()]).await.unwrap().to_js_string()
    });
    // The slow code goes on for 900 ms more.
    assert!(slowest < Duration::from_millis(300), "{slowest:?}");
}

#[test]
fn health_checks_are_answered_beside_more_pages_that_only_compute_than_one_worker_can_serve() {
    assert!(beside_busy_pages(Duration::ZERO).is_some());
}

#[test]
fn health_checks_are_answered_beside_more_pages_that_wait_for_data_first_than_one_worker_can_serve() {
    assert!(beside_busy_pages(Duration::from_millis(20)).is_some());
}
