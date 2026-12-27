//! `server.limits.connections` (RFC 0045) over real sockets: which connection makes room for a new one, and what a new
//! one gets when none does. The same cases as `packages/fyrqo/test/serve/connection-limit.test.ts` on Node.

use bytes::Bytes;
use fyrqo::realtime::Channel;
use fyrqo::{App, Body, Method, Response};
use fyrqo_server::{Running, ServeOptions};
use http_body_util::{BodyExt, Empty};
use hyper::client::conn::http2::SendRequest;
use hyper_util::rt::{TokioExecutor, TokioIo};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// More than the system keeps for a client that does not read.
const LARGE: usize = 16 << 20;

async fn serve(limits: &str, more: &str) -> Running {
    let app = App::builder()
        .api(Method::GET, "/", |_| async { Ok(fyrqo::text("done", 200)) })
        .api(Method::POST, "/upload", |ctx| async move {
            let body = ctx.bytes().await?;
            Ok(fyrqo::text(format!("done {}", body.len()), 200))
        })
        .api(Method::GET, "/events", |_| async {
            let first = futures_util::stream::once(async { Ok(Bytes::from("begun")) });
            let body = Body::stream(futures_util::StreamExt::chain(first, futures_util::stream::pending()));
            Ok(http::Response::builder().header("content-type", "text/event-stream").body(body).unwrap())
        })
        .api(Method::GET, "/stream", |_| async {
            let first = futures_util::stream::once(async { Ok(Bytes::from("begun")) });
            Ok(Response::new(Body::stream(futures_util::StreamExt::chain(first, futures_util::stream::pending()))))
        })
        .api(Method::GET, "/large", |_| async { Ok(fyrqo::text("x".repeat(LARGE), 200)) })
        .channel(Channel::new("room"))
        .build()
        .unwrap();
    let options = format!(
        r#"{{ "listen": ["127.0.0.1:0"], "health": true, "reserve": 0, "limits": {limits},
            "shutdown": {{ "signals": false, "timeout": 200 }} {more} }}"#
    );
    fyrqo_server::serve(Arc::new(app), ServeOptions::from_json(&options).unwrap(), Vec::new()).await.unwrap()
}

/// A client's connection.
struct Client(TcpStream);

impl Client {
    async fn dial(server: &Running) -> Client {
        Client(TcpStream::connect(server.addr).await.unwrap())
    }

    /// Reads until `end` has come, or the server closes the connection.
    async fn read(&mut self, end: &str) -> String {
        let mut seen = String::new();
        let mut piece = [0; 4096];
        let reading = async {
            while !seen.contains(end) {
                match self.0.read(&mut piece).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => seen.push_str(&String::from_utf8_lossy(&piece[..n])),
                }
            }
        };
        let _ = tokio::time::timeout(Duration::from_secs(5), reading).await;
        seen
    }

    async fn get(&mut self, path: &str, end: &str) -> String {
        self.0.write_all(format!("GET {path} HTTP/1.1\r\nhost: x\r\n\r\n").as_bytes()).await.unwrap();
        self.read(end).await
    }

    /// Whether the server closes it, soon.
    async fn closed(&mut self) -> bool {
        let mut rest = Vec::new();
        tokio::time::timeout(Duration::from_secs(2), self.0.read_to_end(&mut rest)).await.is_ok()
    }

    /// Whether it is open, and says nothing.
    async fn open(&mut self) -> bool {
        tokio::time::timeout(Duration::from_millis(50), self.0.read(&mut [0])).await.is_err()
    }
}

#[tokio::test]
async fn one_more_closes_the_connection_that_was_idle_for_the_longest() {
    let server = serve(r#"{ "connections": 2 }"#, "").await;
    let (mut a, mut b) = (Client::dial(&server).await, Client::dial(&server).await);
    assert!(b.get("/", "done").await.contains("200 OK"));
    assert!(a.get("/", "done").await.contains("200 OK"));
    let mut c = Client::dial(&server).await;
    assert!(c.get("/", "done").await.contains("200 OK"));
    assert!(b.closed().await);
    assert!(a.open().await);
    assert!(a.get("/", "done").await.contains("200 OK"));
    server.stop().await;
}

/// Node closes it there and then. Here the request that is on its way still has its answer, then the connection ends.
#[tokio::test]
async fn a_connection_that_has_asked_for_nothing_is_idle_also_half_way_through_its_headers() {
    let server = serve(r#"{ "connections": 2 }"#, "").await;
    let mut a = Client::dial(&server).await;
    a.0.write_all(b"GET / HTTP/1.1\r\nhost: x\r\n").await.unwrap();
    tokio::time::sleep(Duration::from_millis(fyrqo::defaults::CONNECTION_FIRST + 50)).await;
    let mut b = Client::dial(&server).await;
    let mut c = Client::dial(&server).await;
    assert!(c.get("/", "done").await.contains("200 OK"));
    a.0.write_all(b"\r\n").await.unwrap();
    assert!(a.read("done").await.contains("200 OK"));
    assert!(a.closed().await);
    assert!(b.open().await);
    server.stop().await;
}

#[tokio::test]
async fn a_websocket_of_another_version_is_told_the_right_one() {
    let server = serve("{}", "").await;
    for version in ["", "sec-websocket-version: 7\r\n"] {
        let mut a = Client::dial(&server).await;
        let request = format!(
            "GET /_fyrqo/ch/room HTTP/1.1\r\nhost: x\r\nconnection: upgrade\r\nupgrade: websocket\r\n\
             {version}sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
        );
        a.0.write_all(request.as_bytes()).await.unwrap();
        let answer = a.read("\r\n\r\n").await.to_lowercase();
        assert!(
            answer.starts_with("http/1.1 426 ") && answer.contains("\r\nsec-websocket-version: 13\r\n"),
            "{answer}"
        );
        assert!(a.closed().await);
    }
    server.stop().await;
}

#[tokio::test]
async fn a_busy_one_stays_and_a_new_one_gets_a_503_and_is_closed_a_health_check_its_answer() {
    let websocket = "GET /_fyrqo/ch/room HTTP/1.1\r\nhost: x\r\nconnection: upgrade\r\nupgrade: websocket\r\n\
                     sec-websocket-version: 13\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n";
    for begins in ["/stream", "/events", "websocket"] {
        let server = serve(r#"{ "connections": 2 }"#, "").await;
        let (mut a, mut b) = (Client::dial(&server).await, Client::dial(&server).await);
        if begins == "websocket" {
            a.0.write_all(websocket.as_bytes()).await.unwrap();
            assert!(a.read("hello").await.contains("101 Switching Protocols"));
        } else {
            assert!(a.get(begins, "begun").await.contains("begun"));
        }
        b.0.write_all(b"POST /upload HTTP/1.1\r\nhost: x\r\ncontent-length: 9\r\n\r\nhalf").await.unwrap();
        tokio::time::sleep(Duration::from_millis(20)).await;
        let mut refused = Client::dial(&server).await;
        let answer = refused.get("/", "}").await.to_lowercase();
        for part in ["503 service unavailable", "retry-after: 1\r\n", "connection: close\r\n"] {
            assert!(answer.contains(part), "{begins}: {answer}");
        }
        assert!(refused.closed().await);
        for check in ["/_fyrqo/health", "/_fyrqo/ready"] {
            let mut probe = Client::dial(&server).await;
            assert!(probe.get(check, "}").await.contains("200 OK"), "{begins}");
            assert!(probe.closed().await);
        }
        assert!(a.open().await && b.open().await, "{begins}");
        // The upload ends: its connection is idle, and makes room.
        b.0.write_all(b"other").await.unwrap();
        assert!(b.read("done").await.contains("done 9"));
        assert!(Client::dial(&server).await.get("/", "done").await.contains("200 OK"));
        // So does one whose WebSocket or stream has ended.
        drop(a);
        tokio::time::sleep(Duration::from_millis(20)).await;
        let mut held = Client::dial(&server).await;
        assert!(held.get("/events", "begun").await.contains("begun"), "{begins}");
        assert!(Client::dial(&server).await.get("/", "done").await.contains("200 OK"), "{begins}");
        server.stop().await;
    }
}

#[tokio::test]
async fn an_answer_is_at_work_until_its_last_byte_is_out() {
    let server = serve(r#"{ "connections": 1 }"#, "").await;
    let mut a = Client::dial(&server).await;
    a.0.write_all(b"GET /large HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n").await.unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    let mut flood = Vec::new();
    for _ in 0..80 {
        flood.push(Client::dial(&server).await);
    }
    let refused = Client::dial(&server).await.get("/", "}").await;
    let mut whole = Vec::new();
    let read = a.0.read_to_end(&mut whole).await;
    assert!(read.is_ok() && whole.len() > LARGE, "{} bytes, {read:?}", whole.len());
    assert!(refused.contains("503 Service Unavailable"), "{refused}");
    server.stop().await;
}

#[tokio::test]
async fn many_who_come_at_once_have_an_answer_each() {
    let server = serve(r#"{ "connections": 2 }"#, "").await;
    let mut all = Vec::new();
    for _ in 0..20 {
        all.push(Client::dial(&server).await);
    }
    let answers = futures_util::future::join_all(all.iter_mut().map(|client| client.get("/events", "\r\n\r\n"))).await;
    let count =
        |status: &str| answers.iter().filter(|answer| answer.starts_with(&format!("HTTP/1.1 {status}"))).count();
    assert_eq!((count("200"), count("503")), (2, 18), "{answers:?}");
    server.stop().await;
}

#[tokio::test]
async fn a_flood_of_new_ones_leaves_the_busy_ones_alone_and_few_of_its_own_open() {
    let server = serve(r#"{ "connections": 1 }"#, "").await;
    let mut a = Client::dial(&server).await;
    assert!(a.get("/events", "begun").await.contains("begun"));
    let mut flood = Vec::new();
    for _ in 0..200 {
        flood.push(Client::dial(&server).await);
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
    let open = futures_util::future::join_all(flood.iter_mut().map(Client::open)).await;
    assert!(open.iter().filter(|open| **open).count() <= 64);
    assert!(a.open().await);
    assert!(Client::dial(&server).await.get("/_fyrqo/health", "}").await.contains("200 OK"));
    server.stop().await;
}

/// The admin port is for the cluster's own checks: nobody there takes a visitor's place, or waits for one.
#[tokio::test]
async fn the_admin_port_is_not_counted() {
    let server = serve(r#"{ "connections": 1 }"#, r#", "admin": { "port": 0, "host": "127.0.0.1" }"#).await;
    let mut a = Client::dial(&server).await;
    assert!(a.get("/", "done").await.contains("200 OK"));
    let mut admin = Client(TcpStream::connect(server.admin.unwrap()).await.unwrap());
    assert!(admin.get("/_fyrqo/health", "}").await.contains("200 OK"));
    assert!(a.open().await && admin.open().await);
    server.stop().await;
}

#[tokio::test]
async fn over_http2_idle_without_a_stream_and_the_503_ends_the_connection() {
    let server = serve(r#"{ "connections": 1 }"#, "").await;
    type Connection = tokio::task::JoinHandle<hyper::Result<()>>;
    let session = async || -> (SendRequest<Empty<Bytes>>, Connection) {
        let io = TokioIo::new(TcpStream::connect(server.addr).await.unwrap());
        let (send, connection) = hyper::client::conn::http2::handshake(TokioExecutor::new(), io).await.unwrap();
        (send, tokio::spawn(connection))
    };
    let get = async |send: &mut SendRequest<Empty<Bytes>>, path: &str| {
        let request = http::Request::get(format!("http://x{path}")).body(Empty::new()).unwrap();
        send.send_request(request).await.unwrap()
    };
    let ends = async |connection: Connection| {
        tokio::time::timeout(Duration::from_secs(2), connection).await.expect("it stays open").unwrap().unwrap();
    };
    let (mut a, a_ends) = session().await;
    assert_eq!(get(&mut a, "/").await.collect().await.unwrap().to_bytes(), "done");
    let (mut b, b_ends) = session().await;
    let events = get(&mut b, "/events").await;
    assert_eq!(events.status(), 200);
    ends(a_ends).await;
    let (mut refused, refused_ends) = session().await;
    assert_eq!(get(&mut refused, "/").await.status(), 503);
    ends(refused_ends).await;
    let (mut probe, _probe_ends) = session().await;
    assert_eq!(get(&mut probe, "/_fyrqo/health").await.status(), 200);
    assert!(!b_ends.is_finished());
    drop(events);
    server.stop().await;
}

/// A connection that waits costs little where it makes room for another one, and a proxy keeps its own for a minute.
#[tokio::test]
async fn an_idle_connection_stays_longer_where_the_limit_holds() {
    let (plain, limited) = tokio::join!(serve("{}", ""), serve(r#"{ "connections": 9 }"#, ""));
    let (mut a, mut b) = (Client::dial(&plain).await, Client::dial(&limited).await);
    assert!(a.get("/", "done").await.contains("200 OK"));
    assert!(b.get("/", "done").await.contains("200 OK"));
    tokio::time::sleep(Duration::from_millis(5_500)).await;
    assert!(a.closed().await);
    assert!(b.open().await);
    tokio::join!(plain.stop(), limited.stop());
}
