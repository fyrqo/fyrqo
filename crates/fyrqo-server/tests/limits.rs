//! `server.limits.requests` and `server.limits.connections` (RFC 0045): what counts, who waits, who is refused. The same
//! cases as `packages/fyrqo/test/serve/limits.test.ts`.

use bytes::Bytes;
use fyrqo::{Body, Platform, Request, Response};
use fyrqo_server::{FetchFn, ServeOptions, Server};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Semaphore;

fn get(path: &str) -> Request {
    http::Request::get(path).header("host", "x").body(Body::Empty).unwrap()
}

async fn text(r: Response) -> String {
    String::from_utf8_lossy(&r.into_body().bytes(None).await.unwrap()).into_owned()
}

/// The app of these tests: `/held` runs until `hold` has a permit, and `ran` has the paths it has seen.
#[derive(Clone)]
struct Seen {
    hold: Arc<Semaphore>,
    ran: Arc<Mutex<Vec<String>>>,
}

impl Seen {
    fn new() -> Seen {
        Seen { hold: Arc::new(Semaphore::new(0)), ran: Arc::default() }
    }

    fn ran(&self) -> Vec<String> {
        self.ran.lock().unwrap().clone()
    }

    async fn answer(self, request: Request) -> Response {
        let path = request.uri().path().to_string();
        self.ran.lock().unwrap().push(path.clone());
        match path.as_str() {
            "/held" => {
                let _ = self.hold.acquire().await;
            }
            "/upload" => return fyrqo::text(request.into_body().bytes(None).await.unwrap().len().to_string(), 200),
            "/stream" | "/events" => {
                // Never ends by itself.
                let first = futures_util::stream::once(async { Ok(Bytes::from("a")) });
                let body = Body::stream(futures_util::StreamExt::chain(first, futures_util::stream::pending()));
                let kind = if path == "/events" { "text/event-stream" } else { "text/plain" };
                return http::Response::builder().header("content-type", kind).body(body).unwrap();
            }
            _ => {}
        }
        fyrqo::text("done", 200)
    }
}

/// One request at once, unless `options` says more.
fn limited(options: &serde_json::Value) -> (Arc<Server>, Seen) {
    let mut all = serde_json::json!({ "reserve": 0, "health": true, "limits": { "requests": 1 } });
    for (name, value) in options.as_object().unwrap() {
        all[name] = value.clone();
    }
    let seen = Seen::new();
    let app = seen.clone();
    let app = FetchFn(move |request: Request, _: Arc<dyn Platform>| app.clone().answer(request));
    (Arc::new(Server::new(Arc::new(app), ServeOptions::from_json(&all.to_string()).unwrap())), seen)
}

fn ask(s: &Arc<Server>, request: Request) -> tokio::task::JoinHandle<Response> {
    let s = s.clone();
    tokio::spawn(async move { s.fetch(request, None).await })
}

/// Lets what is ready run.
async fn turn() {
    tokio::time::sleep(Duration::from_millis(5)).await;
}

#[tokio::test]
async fn one_more_waits_in_the_queue_past_that_the_busy_503_and_health_answers_at_once() {
    let (s, seen) = limited(&serde_json::json!({ "queue": 1 }));
    let first = ask(&s, get("/held"));
    turn().await;
    let second = ask(&s, get("/b"));
    turn().await;
    assert_eq!(seen.ran(), ["/held"]);
    let third = s.fetch(get("/c"), None).await;
    assert_eq!((third.status().as_u16(), third.headers()["retry-after"].to_str().unwrap()), (503, "1"));
    for path in ["/_fyrqo/health", "/_fyrqo/ready"] {
        assert_eq!(s.fetch(get(path), None).await.status(), 200);
    }
    seen.hold.add_permits(1);
    assert_eq!(text(first.await.unwrap()).await, "done");
    assert_eq!(text(second.await.unwrap()).await, "done");
    assert_eq!(seen.ran(), ["/held", "/b"]);
}

#[tokio::test]
async fn an_answer_that_streams_and_an_event_stream_hold_no_place() {
    let (s, _) = limited(&serde_json::json!({ "queue": 0 }));
    for path in ["/stream", "/events"] {
        let answer = s.fetch(get(path), None).await;
        assert_eq!(answer.status(), 200);
        assert_eq!(s.fetch(get("/b"), None).await.status(), 200);
        drop(answer);
    }
}

#[tokio::test]
async fn an_upload_that_the_app_reads_holds_its_place_until_it_is_there() {
    let (s, _) = limited(&serde_json::json!({ "queue": 0 }));
    let (tx, rx) = tokio::sync::mpsc::channel::<Bytes>(1);
    let body = futures_util::stream::unfold(rx, |mut rx| async move { rx.recv().await.map(|b| (Ok(b), rx)) });
    let upload = http::Request::post("/upload").header("host", "x").body(Body::stream(body)).unwrap();
    let upload = ask(&s, upload);
    tx.send(Bytes::from("abc")).await.unwrap();
    turn().await;
    assert_eq!(s.fetch(get("/b"), None).await.status(), 503);
    drop(tx);
    assert_eq!(text(upload.await.unwrap()).await, "3");
    assert_eq!(s.fetch(get("/b"), None).await.status(), 200);
}

#[tokio::test]
async fn who_leaves_while_waiting_gives_the_place_in_the_queue_to_another_and_nothing_runs() {
    let (s, seen) = limited(&serde_json::json!({ "queue": 1 }));
    let first = ask(&s, get("/held"));
    turn().await;
    let second = ask(&s, get("/left"));
    turn().await;
    second.abort();
    turn().await;
    let third = ask(&s, get("/c"));
    turn().await;
    seen.hold.add_permits(1);
    assert_eq!(third.await.unwrap().status(), 200);
    assert_eq!(first.await.unwrap().status(), 200);
    assert_eq!(seen.ran(), ["/held", "/c"]);
}

#[tokio::test]
async fn for_a_place_that_never_comes_nobody_waits_past_the_grace_of_a_stop() {
    let (s, seen) = limited(&serde_json::json!({ "shutdown": { "timeout": 200 } }));
    let stuck = ask(&s, get("/held"));
    turn().await;
    let waits = ask(&s, get("/b"));
    turn().await;
    fyrqo_server::host::stop_work(&s, &fyrqo_server::jobs::Jobs::default()).await;
    let refused = tokio::time::timeout(Duration::from_secs(2), waits).await.expect("it waits on").unwrap();
    assert_eq!((refused.status().as_u16(), refused.headers()["connection"].to_str().unwrap()), (503, "close"));
    assert_eq!(s.fetch(get("/late"), None).await.status(), 503);
    assert_eq!(seen.ran(), ["/held"]);
    stuck.abort();
}

#[tokio::test]
async fn no_limit_is_no_capacity_and_a_limit_holds_beside_the_reserve() {
    let (s, _) = limited(&serde_json::json!({ "limits": { "requests": 0 } }));
    assert!(s.capacity().is_none());
    let (s, _) = limited(&serde_json::json!({ "limits": { "requests": 10 }, "reserve": 0.1 }));
    let c = s.capacity().unwrap();
    let mut held = Vec::new();
    for _ in 0..10 {
        held.push(c.admit().await.unwrap());
    }
    let waits = c.admit();
    tokio::pin!(waits);
    assert!(futures_util::poll!(&mut waits).is_pending());
    c.adjust(1.0, 1.0, Duration::ZERO);
    assert_eq!(c.limit(), 9);
    c.adjust(0.1, 0.1, Duration::ZERO);
    assert_eq!(c.limit(), 10);
    held.pop();
    assert!(waits.await.is_some());
    c.set_limit(50);
    assert_eq!(c.limit(), 10);
}

/// The client gets what an answer had before it broke, also when all of it was there at once, and sees that it is not
/// whole.
#[tokio::test]
async fn what_an_answer_had_before_it_broke_goes_out() {
    let app = FetchFn(|request: Request, _: Arc<dyn Platform>| async move {
        let broke = Err("the database is away".into());
        let pieces = match request.uri().path() {
            "/half" => vec![Ok(Bytes::from_static(b"one,")), Ok(Bytes::from_static(b"two,")), broke],
            _ => vec![broke],
        };
        http::Response::new(Body::stream(futures_util::stream::iter(pieces)))
    });
    let options = ServeOptions::from_json(r#"{ "shutdown": { "signals": false } }"#).unwrap();
    let local = ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec();
    let server = fyrqo_server::serve(Arc::new(app), options, local).await.unwrap();
    for (path, body) in [("/half", "4\r\none,\r\n4\r\ntwo,\r\n"), ("/none", "")] {
        let mut socket = tokio::net::TcpStream::connect(server.addr).await.unwrap();
        socket.write_all(format!("GET {path} HTTP/1.1\r\nhost: x\r\n\r\n").as_bytes()).await.unwrap();
        let mut got = Vec::new();
        let _ = socket.read_to_end(&mut got).await;
        let got = String::from_utf8(got).unwrap();
        let (head, rest) = got.split_once("\r\n\r\n").unwrap_or_default();
        assert!(head.starts_with("HTTP/1.1 200 OK"), "{path}: {got:?}");
        assert_eq!(rest, body, "{path}");
    }
    server.stop().await;
}
