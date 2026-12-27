//! A request that goes straight to its route gets the answer that every other way gives. One whose first line names the
//! whole address (`GET http://site.test/a`, RFC 9112 §3.2.2) goes the long way, so each is asked both ways.

use fyrqo::app::{PageModule, handler_fn, render_fn};
use fyrqo::{App, Body, Ctx, Error, Method, Response, Route};
use fyrqo_server::{Running, ServeOptions};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

type Answer = Result<Response, Error>;

fn with(name: &'static str, value: &'static str, mut response: Response) -> Response {
    response.headers_mut().insert(name, value.parse().unwrap());
    response
}

fn text(text: impl Into<String>) -> Answer {
    Ok(fyrqo::text(text.into(), 200))
}

async fn set(ctx: Arc<Ctx>) -> Answer {
    ctx.set_header("x-set", "1");
    let cookie = ctx.cookie("a").unwrap_or_default();
    text(format!("{cookie} {}", ctx.route_id().unwrap_or("")))
}

async fn address(ctx: Arc<Ctx>) -> Answer {
    let from = ctx.platform.client_address().unwrap_or_default();
    text(format!("{} {} {} {from} {:?}", ctx.method, ctx.url.href(), ctx.path(), ctx.header("x-list")))
}

async fn echo(ctx: Arc<Ctx>) -> Answer {
    text(ctx.text().await?)
}

/// Its pieces come one after the other.
async fn pieces(_: Arc<Ctx>) -> Answer {
    let all = ["a", "b", "c"].map(|piece| Ok(bytes::Bytes::from(piece)));
    let mut response = fyrqo::text("", 200);
    *response.body_mut() = Body::stream(futures_util::stream::iter(all));
    Ok(response)
}

fn app(options: &str) -> App {
    let mut page = Route::new("/page");
    page.page = Some(PageModule::new(render_fn(|_, _| async { Ok(fyrqo::Value::str("a page")) })));
    let mut both = Route::new("/both");
    both.page = Some(PageModule::new(render_fn(|_, _| async { Ok(fyrqo::Value::str("a page")) })));
    both.endpoint = Some({
        let mut endpoint = fyrqo::app::EndpointModule::default();
        endpoint.handlers.insert("GET".into(), handler_fn(|_| async { text("an endpoint") }));
        endpoint
    });
    App::builder()
        .options(serde_json::from_str(options).unwrap())
        .api(Method::GET, "/a", |_| async { Ok(fyrqo::json(&serde_json::json!({ "a": 1 }))) })
        .api(Method::GET, "/set", set)
        .api(Method::GET, "/address", address)
        .api(Method::GET, "/pieces", pieces)
        .api(Method::GET, "/own", |_| async { Ok(with("cache-control", "max-age=9", fyrqo::text("own", 200))) })
        .api(Method::GET, "/empty", |_| async { Ok(fyrqo::response::empty(204)) })
        .api(Method::GET, "/away", |_| async { Err::<Response, _>(fyrqo::redirect("/a", 302)) })
        .api(Method::GET, "/refused", |_| async { Err::<Response, _>(fyrqo::error(418, "no tea")) })
        .api(Method::GET, "/panics", |_| async { panic!("this handler panics") as Answer })
        .api(Method::GET, "/of/[name]", |ctx: Arc<Ctx>| async move { text(ctx.param("name").unwrap_or("")) })
        .api(Method::POST, "/echo", echo)
        .api(Method::DELETE, "/echo", echo)
        .route(page)
        .route(both)
        .build()
        .unwrap()
}

async fn serve(app: App, options: &str) -> Running {
    let options = format!(r#"{{ "shutdown": {{ "signals": false }}{options} }}"#);
    let local = ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec();
    fyrqo_server::serve(Arc::new(app), ServeOptions::from_json(&options).unwrap(), local).await.unwrap()
}

/// Everything that a server sends for `request` on a connection that ends with it, without its date and the
/// count of its rate limit.
async fn raw(server: &Running, request: &str) -> String {
    let mut socket = TcpStream::connect(server.addr).await.unwrap();
    socket.write_all(request.as_bytes()).await.unwrap();
    let mut out = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(5), socket.read_to_end(&mut out)).await.expect("an end");
    let out = String::from_utf8(out).unwrap();
    let same = |line: &&str| !line.starts_with("date: ") && !line.starts_with("ratelimit: ");
    out.split("\r\n").filter(same).collect::<Vec<_>>().join("\r\n")
}

async fn both_ways(server: &Running, method: &str, path: &str, rest: &str) -> String {
    let straight = raw(server, &format!("{method} {path} HTTP/1.1\r\nconnection: close\r\n{rest}")).await;
    let long = raw(server, &format!("{method} http://site.test{path} HTTP/1.1\r\nconnection: close\r\n{rest}")).await;
    // An error says which request it was.
    let without_id = |answer: &str| {
        let mut parts = answer.split("\"requestId\":\"");
        let first = parts.next().unwrap_or_default().to_string();
        parts.fold(first, |all, part| all + part.split_once('"').map_or("", |(_, rest)| rest))
    };
    assert_eq!(without_id(&straight), without_id(&long), "{method} {path} {rest}");
    straight
}

#[tokio::test]
async fn both_ways_give_the_same_answer() {
    const HOST: &str = "host: site.test\r\n";
    let configs = [
        "{}",
        r#"{"cors":{"origins":["https://other.test"],"credentials":true}}"#,
        r#"{"headers":[{"source":"/a","headers":{"x-rule":"1","x-frame-options":null}}]}"#,
        r#"{"headers":[{"source":"/*","headers":{"x-rule":"1"}}]}"#,
        r#"{"etag":true}"#,
        r#"{"trailingSlash":"always"}"#,
        r#"{"rules":[{"path":"/a","exact":false,"rules":{"timeout":1000}}]}"#,
        r#"{"rateLimit":{"/*":{"limit":100000,"window":60}}}"#,
    ];
    for config in configs {
        let server = serve(app(config), r#", "limits": { "bodyBytes": 10 }"#).await;
        let gets =
            ["/a", "/set", "/address", "/address?b=1&c", "/pieces", "/own", "/empty", "/away", "/refused", "/panics"];
        let others = ["/of/x", "/page", "/both", "/nothing", "/a/", "/a?", "/%61", "//a", "/a/../a", "/echo"];
        for path in gets.into_iter().chain(others) {
            let answer = both_ways(&server, "GET", path, &format!("{HOST}\r\n")).await;
            assert!(answer.starts_with("HTTP/1.1 "), "{config} {path}: {answer}");
        }
        for headers in [
            "origin: https://other.test\r\n",
            "cookie: a=1\r\ncookie: b=2\r\n",
            "cookie: a=\u{e9}\r\n",
            "x-list: 1\r\nx-list: 2\r\n",
            "x-fyrqo-nav: 1\r\n",
            "accept: text/html\r\n",
            "if-none-match: \"x\"\r\n",
            "upgrade: websocket\r\nsec-websocket-key: x\r\n",
            "idempotency-key: 1\r\n",
            "content-length: 3\r\n",
            "content-length: 11\r\n",
        ] {
            for path in ["/a", "/set", "/address", "/away", "/page", "/both"] {
                let body = if headers.contains("length: 3") { "abc" } else { "" };
                both_ways(&server, "GET", path, &format!("{HOST}{headers}\r\n{body}")).await;
            }
        }
        for method in ["HEAD", "OPTIONS", "PUT", "get", "TRACE", "OTHER"] {
            both_ways(&server, method, "/a", &format!("{HOST}\r\n")).await;
        }
        for (rest, status) in [
            ("content-length: 3\r\n\r\nabc", 200),
            ("content-length: 0\r\n\r\n", 200),
            ("content-length: 11\r\n\r\nabcdefghijk", 413),
            ("transfer-encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n", 200),
            ("transfer-encoding: chunked\r\n\r\nb\r\nabcdefghijk\r\n0\r\n\r\n", 413),
            ("transfer-encoding: chunked\r\n\r\nno size\r\n", 400),
            ("content-type: text/plain\r\norigin: http://evil.test\r\ncontent-length: 1\r\n\r\na", 403),
        ] {
            for method in ["POST", "DELETE"] {
                let answer = both_ways(&server, method, "/echo", &format!("{HOST}{rest}")).await;
                let expected = answer.starts_with(&format!("HTTP/1.1 {status} "));
                assert!(expected || config.contains("trailingSlash"), "{method} {rest}: {answer}");
            }
        }
        server.stop().await;
    }
}

#[tokio::test]
async fn a_request_names_one_host() {
    let server = serve(app("{}"), "").await;
    for hosts in ["", "host: a b\r\n", "host: a.test\r\nhost: b.test\r\n", "host: a.test/x\r\n", "host:\r\n"] {
        let answer = raw(&server, &format!("GET /address HTTP/1.1\r\nconnection: close\r\n{hosts}\r\n")).await;
        let expected = if hosts.is_empty() { "HTTP/1.1 200" } else { "HTTP/1.1 400" };
        assert!(answer.starts_with(expected), "{hosts}: {answer}");
    }
    // Each request of a connection has its own.
    let ask = |host: &str, end: &str| format!("GET /address HTTP/1.1\r\nhost: {host}\r\n{end}\r\n");
    let two = ask("one.test", "") + &ask("two.test:81", "") + &ask("a b", "connection: close\r\n");
    let answers = raw(&server, &two).await;
    assert!(answers.contains("GET http://one.test/address /address 127.0.0.1 None"), "{answers}");
    assert!(answers.contains("GET http://two.test:81/address"), "{answers}");
    assert!(answers.contains("HTTP/1.1 400 "), "{answers}");
    server.stop().await;
}

/// `POST /order` writes twice with 300 ms between.
#[tokio::test]
async fn what_may_change_something_runs_to_its_end_without_its_visitor() {
    let steps = Arc::new([const { AtomicUsize::new(0) }; 3]);
    let seen = steps.clone();
    let app = App::builder().api(Method::POST, "/order", move |ctx: Arc<Ctx>| {
        let steps = seen.clone();
        async move {
            steps[0].fetch_add(1, Ordering::SeqCst);
            let gone = ctx.platform.gone();
            tokio::time::sleep(Duration::from_millis(300)).await;
            steps[2].fetch_add(usize::from(futures_util::FutureExt::now_or_never(gone).is_some()), Ordering::SeqCst);
            steps[1].fetch_add(1, Ordering::SeqCst);
            text("ordered")
        }
    });
    let server = serve(app.build().unwrap(), r#", "limits": { "requestTimeout": 100 }"#).await;
    let now = || steps.iter().map(|n| n.load(Ordering::SeqCst)).collect::<Vec<_>>();
    let order = "POST /order HTTP/1.1\r\nhost: x\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
    assert!(raw(&server, order).await.ends_with("ordered"));
    assert_eq!(now(), [1, 1, 0]);
    let mut socket = TcpStream::connect(server.addr).await.unwrap();
    socket.write_all(order.as_bytes()).await.unwrap();
    while now()[0] < 2 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    drop(socket);
    // The stop waits for it.
    server.stop().await;
    assert_eq!(now(), [2, 2, 1]);
}
