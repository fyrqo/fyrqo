//! Whose address and request id the `ctx` of a Rust function gives, over real connections and many at once: in the
//! handler before and after it waits, in the work it leaves behind, in a body that streams late and in a channel.

use bytes::Bytes;
use fyrqo::realtime::{Channel, handler_fn};
use fyrqo::{App, Body, Method, Response, Value};
use fyrqo_server::{Running, ServeOptions};
use http_body_util::{BodyExt, Empty};
use hyper_util::rt::TokioIo;
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// How many visitors come at once, and what each asks one after the other.
const VISITORS: usize = 48;
const REQUESTS: usize = 10;

#[fyrqo::export]
pub fn visitor(ctx: &fyrqo::Ctx) -> String {
    let p = &ctx.platform;
    format!("{} {}", p.client_address().unwrap_or_default(), p.request_id().unwrap_or_default())
}

/// What the function sees before and after a wait in which other requests run.
async fn ask() -> String {
    let call = || async { __fyrqo_export_visitor(Vec::new()).await.unwrap().as_str().unwrap().to_string() };
    let before = call().await;
    tokio::time::sleep(Duration::from_millis(2)).await;
    let after = call().await;
    if before == after { before } else { format!("{before}, then {after}") }
}

/// What the work requests left behind saw, by the request's name.
type Later = Arc<Mutex<BTreeMap<String, String>>>;

async fn start(app: App) -> Running {
    let options = serde_json::json!({
        "listen": ["127.0.0.1:0"], "trustProxy": true, "requestId": true, "shutdown": { "signals": false },
    });
    let options = ServeOptions::from_json(&options.to_string()).unwrap();
    fyrqo_server::serve(Arc::new(app), options, Vec::new()).await.unwrap()
}

/// Request `n` of a visitor: its name, address and id, all its own.
fn request(visitor: usize, n: usize) -> (String, String, String) {
    (format!("{visitor}-{n}"), format!("10.1.{visitor}.{n}"), format!("id-{visitor}-{n}"))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn requests_at_the_same_time_never_see_each_other() {
    let later = Later::default();
    let (deferred, kept) = (later.clone(), later.clone());
    let app = App::builder()
        .api(Method::GET, "/answer", move |ctx| {
            let deferred = deferred.clone();
            async move {
                let name = ctx.query("name").unwrap_or_default();
                ctx.defer(Box::pin(async move {
                    let said = ask().await;
                    deferred.lock().unwrap().insert(name, said);
                    Ok(Value::Undefined)
                }))
                .await;
                Ok(fyrqo::text(ask().await, 200))
            }
        })
        .api(Method::GET, "/stream", move |ctx| {
            let kept = kept.clone();
            async move {
                let name = ctx.query("name").unwrap_or_default();
                ctx.platform.wait_until(Box::pin(async move {
                    let said = ask().await;
                    kept.lock().unwrap().insert(name, said);
                }));
                Ok(Response::new(Body::stream(futures_util::stream::once(async { Ok(ask().await.into()) }))))
            }
        })
        .build()
        .unwrap();
    let running = start(app).await;
    let port = running.addr.port();
    let visits = (0..VISITORS).map(|visitor| {
        tokio::spawn(async move {
            let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let (mut send, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tcp)).await.unwrap();
            tokio::spawn(conn);
            let mut answers = Vec::new();
            for n in 0..REQUESTS {
                let (name, address, id) = request(visitor, n);
                let path = if n % 2 == 0 { "answer" } else { "stream" };
                let req = http::Request::get(format!("/{path}?name={name}"))
                    .header("host", "localhost")
                    .header("x-forwarded-for", address)
                    .header("x-request-id", id)
                    .body(Empty::<Bytes>::new())
                    .unwrap();
                let body = send.send_request(req).await.unwrap().into_body().collect().await.unwrap().to_bytes();
                answers.push((name, String::from_utf8(body.to_vec()).unwrap()));
            }
            answers
        })
    });
    let mut answered = BTreeMap::new();
    for visit in futures_util::future::join_all(visits).await {
        answered.extend(visit.unwrap());
    }
    // The stop waits for the work left behind.
    running.stop().await;
    let own: BTreeMap<String, String> = (0..VISITORS)
        .flat_map(|visitor| (0..REQUESTS).map(move |n| request(visitor, n)))
        .map(|(name, address, id)| (name, format!("{address} {id}")))
        .collect();
    assert_eq!(answered, own);
    assert_eq!(*later.lock().unwrap(), own, "the work left behind");
}

#[tokio::test]
async fn a_timer_stays_with_the_request_that_set_it() {
    let (tell, told) = tokio::sync::oneshot::channel();
    let tell = Mutex::new(Some(tell));
    let app = App::builder()
        .api(Method::GET, "/", move |ctx| {
            let tell = tell.lock().unwrap().take().unwrap();
            let timer = Box::pin(async move { tell.send(ask().await).unwrap() });
            assert!(ctx.platform.timer(1, timer).is_some());
            async { Ok(fyrqo::text("ok", 200)) }
        })
        .build()
        .unwrap();
    let running = start(app).await;
    let tcp = tokio::net::TcpStream::connect(("127.0.0.1", running.addr.port())).await.unwrap();
    let (mut send, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tcp)).await.unwrap();
    tokio::spawn(conn);
    let (_, address, id) = request(0, 0);
    let req = http::Request::get("/")
        .header("host", "localhost")
        .header("x-forwarded-for", &address)
        .header("x-request-id", &id)
        .body(Empty::<Bytes>::new())
        .unwrap();
    send.send_request(req).await.unwrap();
    assert_eq!(told.await.unwrap(), format!("{address} {id}"));
    running.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_socket_keeps_its_own_visitor_while_others_talk() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::{Message, client::IntoClientRequest};
    let channel = Channel::new("room").handler("who", handler_fn(|_conn, _d| async { Ok(Value::str(ask().await)) }));
    let running = start(App::builder().channel(channel).build().unwrap()).await;
    let url = format!("{}_fyrqo/ch/room", running.url().replacen("http://", "ws://", 1));
    let port = running.addr.port();
    let talks = (0..VISITORS).map(|visitor| {
        let url = url.clone();
        tokio::spawn(async move {
            let (_, address, id) = request(visitor, 0);
            let mut open = url.as_str().into_client_request().unwrap();
            open.headers_mut().insert("x-forwarded-for", address.parse().unwrap());
            open.headers_mut().insert("x-request-id", id.parse().unwrap());
            let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
            let (mut ws, _) = tokio_tungstenite::client_async(open, tcp).await.unwrap();
            let hello = ws.next().await.unwrap().unwrap();
            assert!(hello.to_text().unwrap().contains(r#""t":"hello""#));
            for n in 0..REQUESTS {
                ws.send(Message::text(format!(r#"{{"t":"rpc","id":{n},"m":"who"}}"#))).await.unwrap();
                let answer: serde_json::Value =
                    serde_json::from_str(ws.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
                assert_eq!(answer["d"], format!("{address} {id}"));
            }
        })
    });
    for talk in futures_util::future::join_all(talks).await {
        talk.unwrap();
    }
    running.stop().await;
}

#[tokio::test]
async fn a_body_that_is_none_is_a_400_and_no_visitor_who_left() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let app = App::builder()
        .api(Method::POST, "/size", |ctx| async move { Ok(fyrqo::text(ctx.bytes().await?.len().to_string(), 200)) })
        .build()
        .unwrap();
    let running = start(app).await;
    for (body, status) in [("5\r\nhello\r\n0\r\n\r\n", 200), ("0x0\r\n\r\n", 400), ("5\r\nhelloXX0\r\n\r\n", 400)] {
        let mut tcp = tokio::net::TcpStream::connect(running.addr).await.unwrap();
        let head = "POST /size HTTP/1.1\r\nHost: a\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n";
        tcp.write_all(format!("{head}{body}").as_bytes()).await.unwrap();
        let mut answer = String::new();
        let _ = tokio::time::timeout(Duration::from_secs(5), tcp.read_to_string(&mut answer)).await.unwrap();
        assert!(answer.starts_with(&format!("HTTP/1.1 {status} ")), "{body:?}: {answer}");
    }
}

/// With one thread only: what was ready before the body is read runs meanwhile.
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn a_large_json_body_holds_up_nobody_while_it_is_read() {
    let app = App::builder()
        .api(Method::POST, "/list", |ctx| async move {
            let other = tokio::spawn(async {});
            let list = ctx.json_value().await?;
            Ok(fyrqo::text(format!("{} {}", list.get("length").to_js_string(), other.is_finished()), 200))
        })
        .build()
        .unwrap();
    let server = Arc::new(fyrqo_server::Server::new(Arc::new(app), ServeOptions::default()));
    let ask = async |body: String| {
        let request = http::Request::post("/list").header("host", "a").body(Body::from(body)).unwrap();
        // As a connection's task: the thread is a worker's.
        let server = server.clone();
        let answer = tokio::spawn(async move { server.fetch(request, None).await }).await.unwrap();
        let status = answer.status().as_u16();
        let text = answer.into_body().bytes(None).await.unwrap();
        (status, String::from_utf8_lossy(&text).into_owned())
    };
    let items = |n: usize| (0..n).map(|i| format!(r#"{{"id":{i},"name":"item {i}"}}"#)).collect::<Vec<_>>().join(",");
    // The first ones show that the route is quick. After large bodies it is not, and its thread helps the others.
    for _ in 0..20 {
        assert_eq!(ask(format!("[{}]", items(3))).await.0, 200);
    }
    assert_eq!(ask(format!("[{}]", items(3))).await, (200, "3 false".into()));
    assert_eq!(ask(format!("[{}]", items(100_000))).await, (200, "100000 true".into()));
    assert_eq!(ask(format!("[{}", items(100_000))).await.0, 400);
}
