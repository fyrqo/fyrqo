//! `fetch` in compiled TS on the native server (RFC 0025): the pooled client, against a local upstream (itself a
//! `fyrqo-server`). The messages are the TS runtime's (`packages/fyrqo/test/server/outbound.test.ts`), word for word.
//! Built with `fetch` and `tls` (for the HTTPS upstream).
#![cfg(all(feature = "fetch", feature = "tls"))]

use bytes::Bytes;
use fyrqo::fetch::{Limits, fetch_on};
use fyrqo::{Platform, Request, Value};
use fyrqo_server::outbound::Client;
use fyrqo_server::{FetchFn, Running, ServeOptions, ServerPlatform};
use std::collections::HashMap;
use std::io::Write;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

fn local() -> Vec<String> {
    ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec()
}

fn header(req: &Request, name: &str) -> Value {
    req.headers().get(name).map_or(Value::Null, |v| Value::str(v.to_str().unwrap_or("")))
}

/// The upstream: what each path answers.
async fn upstream(req: Request) -> fyrqo::Response {
    let path = req.uri().path().to_string();
    let query = req.uri().query().unwrap_or("").to_string();
    let version = format!("{:?}", req.version());
    match path.as_str() {
        "/json" => {
            let mut res = fyrqo::json(&serde_json::json!({ "a": 1, "version": version }));
            res.headers_mut().append("x-many", "one".parse().unwrap());
            res.headers_mut().append("x-many", "two".parse().unwrap());
            res
        }
        "/echo" => {
            let method = req.method().to_string();
            let seen = Value::object(vec![
                ("method", Value::str(method)),
                ("authorization", header(&req, "authorization")),
                ("cookie", header(&req, "cookie")),
                ("type", header(&req, "content-type")),
                ("agent", header(&req, "user-agent")),
                ("accept", header(&req, "accept")),
                ("length", header(&req, "content-length")),
            ]);
            let bytes = req.into_body().bytes(None).await.unwrap_or_default();
            let body = String::from_utf8_lossy(&bytes).into_owned();
            let mut seen = serde_json::to_value(&seen).unwrap();
            seen["body"] = serde_json::Value::String(body);
            fyrqo::json(&seen)
        }
        "/slow" => {
            tokio::time::sleep(Duration::from_millis(query.parse().unwrap_or(2000))).await;
            fyrqo::text("late", 200)
        }
        "/big" => fyrqo::text("x".repeat(2000), 200),
        "/gzip" => {
            let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
            gz.write_all("y".repeat(4000).as_bytes()).unwrap();
            let mut res = http::Response::new(fyrqo::Body::from(gz.finish().unwrap()));
            res.headers_mut().insert("content-encoding", "gzip".parse().unwrap());
            res
        }
        // Two files after each other, as a log server joins them.
        "/joined" => {
            let mut all = Vec::new();
            for part in ["one ", "two"] {
                let mut gz = flate2::write::GzEncoder::new(&mut all, flate2::Compression::default());
                gz.write_all(part.as_bytes()).unwrap();
                gz.finish().unwrap();
            }
            let mut res = http::Response::new(fyrqo::Body::from(all));
            res.headers_mut().insert("content-encoding", "gzip".parse().unwrap());
            res
        }
        // `deflate` without its zlib header.
        "/raw" => {
            let mut raw = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
            raw.write_all(b"one two").unwrap();
            let mut res = http::Response::new(fyrqo::Body::from(raw.finish().unwrap()));
            res.headers_mut().insert("content-encoding", "deflate".parse().unwrap());
            res
        }
        // A body with zeros after it, up to a full block: some of them in its last piece, and a piece of their own.
        "/padded" => {
            let quick = flate2::Compression::default();
            let coded = match query.as_str() {
                "gzip" => {
                    let mut to = flate2::write::GzEncoder::new(Vec::new(), quick);
                    to.write_all(b"one two").unwrap();
                    to.finish().unwrap()
                }
                "deflate" => {
                    let mut to = flate2::write::ZlibEncoder::new(Vec::new(), quick);
                    to.write_all(b"one two").unwrap();
                    to.finish().unwrap()
                }
                _ => {
                    let mut to = brotli::CompressorWriter::new(Vec::new(), 4096, 5, 20);
                    to.write_all(b"one two").unwrap();
                    to.into_inner()
                }
            };
            let pieces = [[coded, vec![0; 100]].concat(), vec![0; 400]];
            let pieces = pieces.map(|piece| Ok::<_, fyrqo::body::BoxError>(Bytes::from(piece)));
            let mut res = http::Response::new(fyrqo::Body::stream(futures_util::stream::iter(pieces)));
            res.headers_mut().insert("content-encoding", query.parse().unwrap());
            res
        }
        "/to" => {
            // `/to?303&<url>`: a redirect with this status to this URL.
            let (status, to) = query.split_once('&').unwrap();
            fyrqo::response::redirect(to, status.parse().unwrap())
        }
        "/loop" => fyrqo::response::redirect("/loop", 302),
        "/utf-8" => {
            let mut res = fyrqo::text("", 302);
            res.headers_mut().insert("location", http::HeaderValue::from_bytes("/ü?q=ü".as_bytes()).unwrap());
            res
        }
        _ => fyrqo::text("not found", 404),
    }
}

async fn serve(options: &str) -> Running {
    let app = Arc::new(FetchFn(|req: Request, _p: Arc<dyn Platform>| upstream(req)));
    fyrqo_server::serve(app, ServeOptions::from_json(options).unwrap(), local()).await.unwrap()
}

async fn plain() -> (Running, String) {
    let running = serve(r#"{ "shutdown": { "signals": false }, "compress": false }"#).await;
    let base = format!("http://127.0.0.1:{}", running.addr.port());
    (running, base)
}

fn platform(client: Client) -> (Arc<dyn Platform>, Arc<Client>) {
    let client = Arc::new(client);
    let p = ServerPlatform::background(Arc::new(HashMap::new()), tokio_util::task::TaskTracker::new(), client.clone());
    (Arc::new(p), client)
}

/** A value as JSON, to compare. */
fn j(v: &Value) -> serde_json::Value {
    serde_json::to_value(v).unwrap()
}

fn s(v: &str) -> Value {
    Value::str(v)
}

fn thrown(e: fyrqo::Error) -> (String, String) {
    match e {
        fyrqo::Error::Thrown { name, message, .. } => (name.to_string(), message),
        other => panic!("not a thrown error: {other:?}"),
    }
}

async fn call(p: &Arc<dyn Platform>, limits: &Limits, url: &str, init: Value) -> fyrqo::Result<Value> {
    fetch_on(p.clone(), limits, &s(url), &init, &Value::Undefined).await
}

#[tokio::test]
async fn status_headers_and_json() {
    let (running, base) = plain().await;
    let (p, client) = platform(Client::new(None));
    let limits = Limits::default();
    let res = call(&p, &limits, &format!("{base}/json"), Value::Undefined).await.unwrap();
    assert_eq!(j(&res.get("ok")), serde_json::json!(true));
    assert_eq!(res.get("status").to_number(), 200.0);
    assert_eq!(res.get("statusText").to_js_string(), "OK");
    assert_eq!(fyrqo::fetch::header(&res, &s("X-Many")).unwrap().to_js_string(), "one, two");
    assert!(matches!(fyrqo::fetch::header(&res, &s("x-none")).unwrap(), Value::Null));
    let body = fyrqo::fetch::json(&res).await.unwrap();
    assert_eq!(body.get("a").to_number(), 1.0);
    assert_eq!(body.get("version").to_js_string(), "HTTP/1.1");
    // The body is read once.
    let (name, message) = thrown(fyrqo::fetch::text(&res).await.unwrap_err());
    assert_eq!((name.as_str(), message.as_str()), ("TypeError", "fetch: the body has already been read"));
    let missing = call(&p, &limits, &format!("{base}/nothing"), Value::Undefined).await.unwrap();
    assert_eq!((j(&missing.get("ok")), missing.get("status").to_number()), (serde_json::json!(false), 404.0));
    drop((res, missing));
    // Every turn given back once the bodies are read or dropped.
    assert_eq!(client.origins(), 0);
    running.stop().await;
}

#[tokio::test]
async fn the_request_carries_method_headers_body_and_defaults() {
    let (running, base) = plain().await;
    let (p, _) = platform(Client::new(None));
    let init = Value::object(vec![
        ("method", s("post")),
        ("headers", Value::object(vec![("authorization", s("Bearer t")), ("connection", s("close"))])),
        ("body", s("hello")),
    ]);
    let res = call(&p, &Limits::default(), &format!("{base}/echo"), init).await.unwrap();
    let seen = fyrqo::fetch::json(&res).await.unwrap();
    assert_eq!(seen.get("method").to_js_string(), "POST");
    assert_eq!(seen.get("authorization").to_js_string(), "Bearer t");
    assert_eq!(seen.get("type").to_js_string(), "text/plain;charset=UTF-8");
    assert_eq!(seen.get("agent").to_js_string(), fyrqo::defaults::FETCH_USER_AGENT);
    assert_eq!(seen.get("accept").to_js_string(), "*/*");
    assert_eq!(seen.get("body").to_js_string(), "hello");
    let limits = Limits::default();
    let refused = |init: Value| call(&p, &limits, "http://127.0.0.1:1/", init);
    let get_body = Value::object(vec![("body", s("x"))]);
    assert_eq!(thrown(refused(get_body).await.unwrap_err()).1, "fetch: a GET request cannot have a body");
    let trace = Value::object(vec![("method", s("TRACE"))]);
    assert_eq!(thrown(refused(trace).await.unwrap_err()).1, "fetch: TRACE is not allowed");
    let (_, bad) = thrown(call(&p, &Limits::default(), "/relative", Value::Undefined).await.unwrap_err());
    assert_eq!(bad, "fetch: /relative is not a valid URL");
    let (_, file) = thrown(call(&p, &Limits::default(), "file:///etc/passwd", Value::Undefined).await.unwrap_err());
    assert_eq!(file, "fetch: file: URLs are not supported in server code");
    running.stop().await;
}

/// As `packages/fyrqo/test/server/outbound.test.ts` checks it on the TypeScript runtime.
#[tokio::test]
async fn an_empty_post_a_joined_answer_and_an_address_with_a_password() {
    let (running, base) = plain().await;
    let (p, _) = platform(Client::new(None));
    let limits = Limits::default();
    // Some servers answer 411 to a POST that does not say how long it is.
    for (method, length) in [("POST", "0"), ("PUT", "0"), ("PATCH", "0"), ("GET", "null"), ("DELETE", "null")] {
        let init = Value::object(vec![("method", s(method))]);
        let res = call(&p, &limits, &format!("{base}/echo"), init).await.unwrap();
        let seen = fyrqo::fetch::json(&res).await.unwrap();
        assert_eq!(seen.get("length").to_js_string(), length, "{method}");
    }
    for path in ["/joined", "/raw", "/padded?gzip", "/padded?deflate", "/padded?br"] {
        let res = call(&p, &limits, &format!("{base}{path}"), Value::Undefined).await.unwrap();
        assert_eq!(fyrqo::fetch::text(&res).await.unwrap().to_js_string(), "one two", "{path}");
    }
    let named = format!("http://user:secret@127.0.0.1:{}/echo", running.addr.port());
    let message = "fetch: an address cannot have a user name or a password in it: send an `authorization` header";
    for url in [format!("{base}/to?302&{named}"), named] {
        let e = call(&p, &limits, &url, Value::Undefined).await.unwrap_err();
        assert_eq!(thrown(e), ("TypeError".into(), message.into()));
    }
    running.stop().await;
}

#[tokio::test]
async fn redirects_follow_the_fetch_standard() {
    let (running, base) = plain().await;
    let port = running.addr.port();
    let (p, _) = platform(Client::new(None));
    let limits = Limits::default();
    let post = |body: &str| {
        Value::object(vec![
            ("method", s("POST")),
            ("headers", Value::object(vec![("authorization", s("Bearer t")), ("cookie", s("c=1"))])),
            ("body", s(body)),
        ])
    };
    // 303: a GET without the body.
    let res = call(&p, &limits, &format!("{base}/to?303&/echo"), post("b")).await.unwrap();
    assert_eq!(res.get("status").to_number(), 200.0);
    let seen = fyrqo::fetch::json(&res).await.unwrap();
    assert_eq!((seen.get("method").to_js_string(), seen.get("body").to_js_string()), ("GET".into(), String::new()));
    assert!(matches!(seen.get("type"), Value::Null));
    // Same origin: credentials kept.
    assert_eq!(seen.get("authorization").to_js_string(), "Bearer t");
    // 307: method and body kept.
    let res = call(&p, &limits, &format!("{base}/to?307&/echo"), post("b")).await.unwrap();
    let seen = fyrqo::fetch::json(&res).await.unwrap();
    assert_eq!((seen.get("method").to_js_string(), seen.get("body").to_js_string()), ("POST".into(), "b".into()));
    // Another origin (localhost, not 127.0.0.1): credentials dropped.
    let other = format!("http://localhost:{port}/echo");
    let res = call(&p, &limits, &format!("{base}/to?307&{other}"), post("b")).await.unwrap();
    let seen = fyrqo::fetch::json(&res).await.unwrap();
    assert_eq!(
        (j(&seen.get("authorization")), j(&seen.get("cookie"))),
        (serde_json::Value::Null, serde_json::Value::Null)
    );
    assert_eq!(seen.get("body").to_js_string(), "b");
    // A loop: past the limit.
    let few = Limits { redirects: 3, ..Limits::default() };
    let (name, message) = thrown(call(&p, &few, &format!("{base}/loop"), Value::Undefined).await.unwrap_err());
    assert_eq!(
        (name.as_str(), message.as_str()),
        ("TypeError", "fetch: more than 3 redirects (server.fetch.redirects)")
    );
    // Each hop is checked against the allow list.
    let only = Limits { allow: Some(vec!["127.0.0.1".into()]), ..Limits::default() };
    let (_, message) = thrown(call(&p, &only, &format!("{base}/to?302&{other}"), Value::Undefined).await.unwrap_err());
    assert_eq!(message, format!("fetch: localhost:{port} is not in server.fetch.allow"));
    // An address sent as UTF-8, not percent-encoded.
    let Value::Response(res) = call(&p, &limits, &format!("{base}/utf-8"), Value::Undefined).await.unwrap() else {
        panic!("no response");
    };
    assert_eq!(res.url, format!("{base}/%C3%BC?q=%C3%BC"));
    running.stop().await;
}

#[tokio::test]
async fn limits_time_size_and_failures() {
    let (running, base) = plain().await;
    let (p, client) = platform(Client::new(None));
    let quick = Limits { timeout_ms: 200, ..Limits::default() };
    let started = Instant::now();
    let (name, message) = thrown(call(&p, &quick, &format!("{base}/slow"), Value::Undefined).await.unwrap_err());
    assert!(started.elapsed() < Duration::from_millis(1500));
    assert_eq!(
        (name.as_str(), message.as_str()),
        ("TimeoutError", "fetch: no answer within 200 ms (server.fetch.timeoutMs)")
    );
    // `AbortSignal.timeout(ms)` before the call's own: the platform's message.
    let e =
        fetch_on(p.clone(), &Limits::default(), &s(&format!("{base}/slow")), &Value::Undefined, &Value::Number(100.0))
            .await
            .unwrap_err();
    assert_eq!(thrown(e), ("TimeoutError".into(), "The operation timed out.".into()));
    // The body counts against the cap, decoded.
    let small = Limits { response_bytes: 1000, ..Limits::default() };
    let res = call(&p, &small, &format!("{base}/big"), Value::Undefined).await.unwrap();
    let (_, message) = thrown(fyrqo::fetch::text(&res).await.unwrap_err());
    assert_eq!(message, "fetch: the response is over 1000 bytes (server.fetch.responseBytes)");
    let res = call(&p, &small, &format!("{base}/gzip"), Value::Undefined).await.unwrap();
    assert!(thrown(fyrqo::fetch::text(&res).await.unwrap_err()).1.contains("over 1000 bytes"));
    // Several gzip parts count together: "one " fits, "two" after it does not.
    let tiny = Limits { response_bytes: 5, ..Limits::default() };
    let res = call(&p, &tiny, &format!("{base}/joined"), Value::Undefined).await.unwrap();
    let (_, message) = thrown(fyrqo::fetch::text(&res).await.unwrap_err());
    assert_eq!(message, "fetch: the response is over 5 bytes (server.fetch.responseBytes)");
    let res = call(&p, &Limits::default(), &format!("{base}/gzip"), Value::Undefined).await.unwrap();
    assert_eq!(fyrqo::fetch::text(&res).await.unwrap().to_js_string(), "y".repeat(4000));
    // Nothing listening: `TypeError: fetch failed`, the reason as the cause.
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    match call(&p, &Limits::default(), &format!("http://127.0.0.1:{closed}/"), Value::Undefined).await.unwrap_err() {
        fyrqo::Error::Thrown { name, message, cause } => {
            assert_eq!((name, message.as_str()), ("TypeError", "fetch failed"));
            assert!(cause.is_some_and(|c| !c.is_empty()));
        }
        other => panic!("{other:?}"),
    }
    assert_eq!(client.origins(), 0);
    running.stop().await;
}

#[tokio::test]
async fn calls_run_at_once_and_share_connections() {
    // An upstream that counts its connections.
    let socket = tokio::net::TcpSocket::new_v4().unwrap();
    socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    // `bind` alone lets 128 wait: the others would try again a second later.
    let listener = socket.listen(1024).unwrap();
    let port = listener.local_addr().unwrap().port();
    let accepted = Arc::new(AtomicUsize::new(0));
    let counter = accepted.clone();
    tokio::spawn(async move {
        loop {
            let (tcp, _) = listener.accept().await.unwrap();
            counter.fetch_add(1, Ordering::SeqCst);
            tokio::spawn(async move {
                let service = hyper::service::service_fn(|_req| async {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    Ok::<_, std::convert::Infallible>(http::Response::new(http_body_util::Full::new(Bytes::from("ok"))))
                });
                let io = hyper_util::rt::TokioIo::new(tcp);
                let _ = hyper::server::conn::http1::Builder::new().serve_connection(io, service).await;
            });
        }
    });
    let (p, _) = platform(Client::new(None));
    let limits = Limits::default();
    let url = format!("http://127.0.0.1:{port}/");
    // A call may find a free connection while its own is still being opened: that one is kept as well.
    let settled = async || {
        let mut before = 0;
        while before != accepted.load(Ordering::SeqCst) {
            before = accepted.load(Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        before
    };
    // Many calls of 200 ms, at once, and then again: each finds a connection of the first time.
    const CALLS: usize = 200;
    let mut opened = Vec::new();
    for _ in 0..2 {
        let started = Instant::now();
        let calls: Vec<fyrqo::BoxFuture<'_, fyrqo::Result<Value>>> = (0..CALLS)
            .map(|_| {
                let (p, limits, url) = (p.clone(), limits.clone(), url.clone());
                Box::pin(async move {
                    let res = fetch_on(p, &limits, &Value::str(url), &Value::Undefined, &Value::Undefined).await?;
                    fyrqo::fetch::text(&res).await
                }) as fyrqo::BoxFuture<'_, fyrqo::Result<Value>>
            })
            .collect();
        let all = fyrqo::js::all(calls).await.unwrap();
        assert!(started.elapsed() < Duration::from_millis(2000), "{:?}", started.elapsed());
        assert_eq!(all.length().to_number(), CALLS as f64);
        opened.push(settled().await);
    }
    assert_eq!(opened[0], opened[1]);
    // Then one after another: the pool's idle connections, no new ones.
    for _ in 0..4 {
        let res = call(&p, &limits, &url, Value::Undefined).await.unwrap();
        fyrqo::fetch::text(&res).await.unwrap();
    }
    assert_eq!(settled().await, opened[0]);

    // `connectionsPerHost: 1`: the calls wait their turn, inside their deadline.
    let options = fyrqo::spec::FetchOptions { connections_per_host: Some(1), ..Default::default() };
    let (one, _) = platform(Client::new(Some(&options)));
    let started = Instant::now();
    let a = call(&one, &limits, &url, Value::Undefined);
    let b = call(&one, &limits, &url, Value::Undefined);
    let (a, b) = futures_util::future::join(
        async {
            let r = a.await.unwrap();
            fyrqo::fetch::text(&r).await.unwrap()
        },
        async {
            let r = b.await.unwrap();
            fyrqo::fetch::text(&r).await.unwrap()
        },
    )
    .await;
    assert_eq!((a.to_js_string(), b.to_js_string()), ("ok".into(), "ok".into()));
    assert!(started.elapsed() >= Duration::from_millis(400), "{:?}", started.elapsed());
    // Answers waiting, unread, for their siblings hold no turn: no deadlock.
    let quick = Limits { timeout_ms: 2000, ..Limits::default() };
    let (a, b) = futures_util::future::join(
        call(&one, &quick, &url, Value::Undefined),
        call(&one, &quick, &url, Value::Undefined),
    )
    .await;
    assert_eq!((a.unwrap().get("status").to_number(), b.unwrap().get("status").to_number()), (200.0, 200.0));
}

#[tokio::test]
async fn https_with_http2() {
    let dir = std::env::temp_dir().join(format!("fyrqo-outbound-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let made = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let (cert, key) = (dir.join("c.pem"), dir.join("k.pem"));
    std::fs::write(&cert, made.cert.pem()).unwrap();
    std::fs::write(&key, made.signing_key.serialize_pem()).unwrap();
    let running = serve(&format!(
        r#"{{ "tls": {{ "cert": {:?}, "key": {:?} }}, "shutdown": {{ "signals": false }} }}"#,
        cert.to_str().unwrap(),
        key.to_str().unwrap()
    ))
    .await;
    let url = format!("https://localhost:{}/json", running.addr.port());
    // Mozilla's roots don't know this certificate: a TLS failure.
    let (p, _) = platform(Client::new(None));
    let e = call(&p, &Limits::default(), &url, Value::Undefined).await.unwrap_err();
    assert_eq!(thrown(e).1, "fetch failed");
    // Trusted: HTTP/2, chosen by ALPN, and no reason phrase.
    let mut roots = rustls::RootCertStore::empty();
    roots.add(made.cert.der().clone()).unwrap();
    let tls = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let (p, _) = platform(Client::with_tls(None, tls));
    let res = call(&p, &Limits::default(), &url, Value::Undefined).await.unwrap();
    assert_eq!(res.get("statusText").to_js_string(), "");
    let body = fyrqo::fetch::json(&res).await.unwrap();
    assert_eq!(body.get("version").to_js_string(), "HTTP/2.0");
    running.stop().await;
}

#[tokio::test]
async fn a_host_without_a_client_says_so() {
    let p: Arc<dyn Platform> = Arc::new(fyrqo::platform::TestPlatform::default());
    let (name, message) = thrown(
        fetch_on(p, &Limits::default(), &s("http://127.0.0.1:1/"), &Value::Undefined, &Value::Undefined)
            .await
            .unwrap_err(),
    );
    assert_eq!(name, "TypeError");
    assert!(message.starts_with("fetch: this host has no HTTP client"), "{message}");
}

/// Fires its channel when dropped: a future holding it was cancelled (or finished).
struct OnDrop(Option<tokio::sync::oneshot::Sender<()>>);
impl Drop for OnDrop {
    fn drop(&mut self) {
        if let Some(tx) = self.0.take() {
            let _ = tx.send(());
        }
    }
}

/// `handleError` calls, by message.
fn reports() -> (Arc<std::sync::Mutex<Vec<String>>>, fyrqo::app::ErrorFn) {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let s = seen.clone();
    let f = fyrqo::app::error_fn(move |v: Value| {
        s.lock().unwrap().push(v.get("error").get("message").to_js_string());
        async { Ok(Value::Undefined) }
    });
    (seen, f)
}

/// RFC 0031 §9: a client that goes away while a handler reads ends it (its future is dropped with the connection),
/// and so the outbound call it waits on, which the upstream sees closed. That is not an error of the app's:
/// `handleError` is not told.
#[tokio::test]
async fn a_client_that_disconnects_aborts_the_handler_and_its_outbound_call() {
    use tokio::io::AsyncWriteExt;
    let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
    let (upstream_tx, upstream_rx) = tokio::sync::oneshot::channel::<()>();
    let started = Arc::new(std::sync::Mutex::new(Some((started_tx, upstream_tx))));
    // The upstream never answers: only a closed connection ends its handler.
    let up = fyrqo_server::serve(
        Arc::new(FetchFn(move |_req: Request, _p: Arc<dyn Platform>| {
            let pair = started.lock().unwrap().take();
            async move {
                let guard = pair.map(|(started, dropped)| {
                    let _ = started.send(());
                    OnDrop(Some(dropped))
                });
                futures_util::future::pending::<()>().await;
                drop(guard);
                fyrqo::text("never", 200)
            }
        })),
        ServeOptions::from_json(r#"{ "shutdown": { "signals": false, "timeout": 100 } }"#).unwrap(),
        local(),
    )
    .await
    .unwrap();
    let target = format!("http://127.0.0.1:{}/hang", up.addr.port());
    let (handler_tx, handler_rx) = tokio::sync::oneshot::channel::<()>();
    let handler_tx = Arc::new(std::sync::Mutex::new(Some(handler_tx)));
    let mut route = fyrqo::Route::new("/wait");
    let mut endpoint = fyrqo::EndpointModule::default();
    endpoint.handlers.insert(
        "GET".into(),
        fyrqo::app::handler_fn(move |ctx| {
            let (target, tx) = (target.clone(), handler_tx.lock().unwrap().take());
            async move {
                let _guard = OnDrop(tx);
                // As compiled `await fetch(url, { signal: ctx.request.signal })` calls it.
                fyrqo::fetch::fetch_for(&ctx, &Value::str(target), &Value::Undefined).await?;
                Ok(fyrqo::text("answered", 200))
            }
        }),
    );
    route.endpoint = Some(endpoint);
    let (reported, on_error) = reports();
    let app = fyrqo::App::builder().route(route).on_error(on_error).build().unwrap();
    let srv = fyrqo_server::serve(
        Arc::new(app),
        ServeOptions::from_json(r#"{ "shutdown": { "signals": false, "timeout": 100 } }"#).unwrap(),
        local(),
    )
    .await
    .unwrap();
    let mut client = tokio::net::TcpStream::connect(srv.addr).await.unwrap();
    client.write_all(b"GET /wait HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), started_rx).await.unwrap().unwrap();
    drop(client);
    tokio::time::timeout(Duration::from_secs(3), handler_rx)
        .await
        .expect("the handler's future still runs after its client left")
        .unwrap();
    tokio::time::timeout(Duration::from_secs(3), upstream_rx)
        .await
        .expect("the outbound call is still open after its client left")
        .unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(*reported.lock().unwrap(), Vec::<String>::new(), "a client that left is not the app's error");
    assert_eq!(srv.server.inflight(), 0);
    assert_eq!(up.server.inflight(), 0);
    srv.stop().await;
    up.stop().await;
}

/// A handler that writes goes on after its client left. A call it makes with `ctx.request.signal` ends then, with an
/// `AbortError` that is not the app's error (a 499, as on the TS runtime), nor is that of work it defers; a call without
/// it goes on.
#[tokio::test]
async fn a_client_that_leaves_ends_the_calls_made_with_its_signal_not_the_handler() {
    use tokio::io::AsyncWriteExt;
    let (up, base) = plain().await;
    let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
    let (calls_tx, calls_rx) = tokio::sync::oneshot::channel();
    let once = Arc::new(std::sync::Mutex::new(Some((started_tx, calls_tx))));
    let mut route = fyrqo::Route::new("/order");
    let mut endpoint = fyrqo::EndpointModule::default();
    endpoint.handlers.insert(
        "POST".into(),
        fyrqo::app::handler_fn(move |ctx| {
            let (base, once) = (base.clone(), once.lock().unwrap().take());
            async move {
                let (started, calls) = once.expect("one request");
                let (own, slow) = (ctx.clone(), s(&format!("{base}/slow?5000")));
                let mail = async move { fyrqo::fetch::fetch_for(&own, &slow, &Value::Undefined).await };
                ctx.defer(Box::pin(mail)).await;
                let _ = started.send(());
                // As compiled `await fetch(url, { signal: ctx.request.signal })` calls it.
                let payment = fyrqo::fetch::fetch_for(&ctx, &s(&format!("{base}/slow?5000")), &Value::Undefined).await;
                let ended = Instant::now();
                let later = fyrqo::fetch::fetch_for(&ctx, &s(&format!("{base}/json")), &Value::Undefined).await;
                let own =
                    fyrqo::fetch::fetch(&s(&format!("{base}/json")), &Value::Undefined, &Value::Undefined).await?;
                let _ = calls.send((ended, thrown(later.unwrap_err()).0, own.get("status").to_number()));
                payment.map(|_| fyrqo::text("ordered", 200))
            }
        }),
    );
    route.endpoint = Some(endpoint);
    let (reported, on_error) = reports();
    let app = fyrqo::App::builder().route(route).on_error(on_error).build().unwrap();
    let statuses = Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = statuses.clone();
    let app = FetchFn(move |req: Request, p: Arc<dyn Platform>| {
        let (app, seen) = (app.clone(), seen.clone());
        async move {
            let res = app.fetch(req, p).await;
            seen.lock().unwrap().push(res.status().as_u16());
            res
        }
    });
    let options = ServeOptions::from_json(r#"{ "shutdown": { "signals": false } }"#).unwrap();
    let srv = fyrqo_server::serve(Arc::new(app), options, local()).await.unwrap();
    let mut client = tokio::net::TcpStream::connect(srv.addr).await.unwrap();
    client.write_all(b"POST /order HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 0\r\n\r\n").await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), started_rx).await.unwrap().unwrap();
    let left = Instant::now();
    drop(client);
    let calls = tokio::time::timeout(Duration::from_secs(3), calls_rx).await;
    let (ended, later, own) = calls.expect("the handler waits for the upstream after its client left").unwrap();
    assert!(ended.duration_since(left) < Duration::from_secs(1));
    assert_eq!((later.as_str(), own), ("AbortError", 200.0));
    srv.stop().await;
    assert_eq!(*statuses.lock().unwrap(), [499]);
    assert_eq!(*reported.lock().unwrap(), Vec::<String>::new(), "a client that left is not the app's error");
    up.stop().await;
}

/// A client that leaves while its route's `timeout` races the handler: the race is dropped with the connection, so
/// neither the handler's answer nor the 504 is made, and `handleError` is not told (the TS runtime answers a 499).
#[tokio::test]
async fn a_client_that_leaves_during_a_timeout_race_is_not_the_apps_error() {
    use tokio::io::AsyncWriteExt;
    let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
    let (dropped_tx, dropped_rx) = tokio::sync::oneshot::channel::<()>();
    let pending = Arc::new(std::sync::Mutex::new(Some((started_tx, dropped_tx))));
    let mut route = fyrqo::Route::new("/wait");
    route.rules =
        fyrqo::app::rule_set(r#"{ "methods": { "GET": { "timeout": 300, "from": { "timeout": "wait GET" } } } }"#);
    let mut endpoint = fyrqo::EndpointModule::default();
    endpoint.handlers.insert(
        "GET".into(),
        fyrqo::app::handler_fn(move |_ctx| {
            let pair = pending.lock().unwrap().take();
            async move {
                let (started, dropped) = pair.expect("one request");
                let _guard = OnDrop(Some(dropped));
                let _ = started.send(());
                futures_util::future::pending::<()>().await;
                Ok(fyrqo::text("never", 200))
            }
        }),
    );
    route.endpoint = Some(endpoint);
    let (reported, on_error) = reports();
    let app = fyrqo::App::builder().route(route).on_error(on_error).build().unwrap();
    let srv = fyrqo_server::serve(
        Arc::new(app),
        ServeOptions::from_json(r#"{ "shutdown": { "signals": false, "timeout": 100 } }"#).unwrap(),
        local(),
    )
    .await
    .unwrap();
    let mut client = tokio::net::TcpStream::connect(srv.addr).await.unwrap();
    client.write_all(b"GET /wait HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), started_rx).await.unwrap().unwrap();
    drop(client);
    tokio::time::timeout(Duration::from_secs(3), dropped_rx)
        .await
        .expect("the handler still runs in its timeout race after its client left")
        .unwrap();
    // Past the timeout: had the race gone on, its 504 would be made now.
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!(*reported.lock().unwrap(), Vec::<String>::new(), "a client that left is not the app's error");
    assert_eq!(srv.server.inflight(), 0);
    srv.stop().await;
}

/// The app's own error after its client left is still reported. On the Rust server the handler ends with the
/// connection, so what fails then is work it handed off (`ctx.defer`): that failure goes to `handleError` as ever.
#[tokio::test]
async fn an_error_after_the_client_left_is_still_reported() {
    use tokio::io::AsyncWriteExt;
    let (left_tx, left_rx) = tokio::sync::oneshot::channel::<()>();
    let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
    let pending = Arc::new(std::sync::Mutex::new(Some((left_rx, started_tx))));
    let mut route = fyrqo::Route::new("/wait");
    let mut endpoint = fyrqo::EndpointModule::default();
    endpoint.handlers.insert(
        "GET".into(),
        fyrqo::app::handler_fn(move |ctx| {
            let pair = pending.lock().unwrap().take();
            async move {
                let (left, started) = pair.expect("one request");
                // Fails once the client is gone.
                ctx.defer(Box::pin(async move {
                    let _ = left.await;
                    Err(fyrqo::other("the database is down"))
                }))
                .await;
                let _ = started.send(());
                futures_util::future::pending::<()>().await;
                Ok(fyrqo::text("never", 200))
            }
        }),
    );
    route.endpoint = Some(endpoint);
    let (reported, on_error) = reports();
    let app = fyrqo::App::builder().route(route).on_error(on_error).build().unwrap();
    let srv = fyrqo_server::serve(
        Arc::new(app),
        ServeOptions::from_json(r#"{ "shutdown": { "signals": false, "timeout": 100 } }"#).unwrap(),
        local(),
    )
    .await
    .unwrap();
    let mut client = tokio::net::TcpStream::connect(srv.addr).await.unwrap();
    client.write_all(b"GET /wait HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), started_rx).await.unwrap().unwrap();
    drop(client);
    tokio::time::sleep(Duration::from_millis(50)).await;
    let _ = left_tx.send(());
    let deadline = Instant::now() + Duration::from_secs(3);
    while reported.lock().unwrap().is_empty() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(*reported.lock().unwrap(), vec!["the database is down".to_string()]);
    srv.stop().await;
}

/// RFC 0031 §9: `fetch` never retries by default. A failure the app sees is the only try the upstream saw: a 503,
/// and a connection closed after the request was read.
#[tokio::test]
async fn outbound_fetch_never_retries_by_default() {
    use tokio::io::AsyncReadExt;
    let hits = Arc::new(AtomicUsize::new(0));
    let h = hits.clone();
    let up = fyrqo_server::serve(
        Arc::new(FetchFn(move |_req: Request, _p: Arc<dyn Platform>| {
            h.fetch_add(1, Ordering::SeqCst);
            async move { fyrqo::text("busy", 503) }
        })),
        ServeOptions::from_json(r#"{ "shutdown": { "signals": false } }"#).unwrap(),
        local(),
    )
    .await
    .unwrap();
    let (p, _) = platform(Client::new(None));
    for method in ["GET", "POST"] {
        let before = hits.load(Ordering::SeqCst);
        let init = Value::object(vec![("method", s(method))]);
        let res = call(&p, &Limits::default(), &format!("http://127.0.0.1:{}/", up.addr.port()), init).await.unwrap();
        assert_eq!(res.get("status").to_number(), 503.0);
        assert_eq!(hits.load(Ordering::SeqCst) - before, 1, "{method}");
    }
    up.stop().await;
    // An upstream that reads each request and closes the connection without an answer.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let tries = Arc::new(AtomicUsize::new(0));
    let t = tries.clone();
    let accepting = tokio::spawn(async move {
        loop {
            let Ok((mut socket, _)) = listener.accept().await else { return };
            let mut buf = [0u8; 4096];
            if socket.read(&mut buf).await.unwrap_or(0) > 0 {
                t.fetch_add(1, Ordering::SeqCst);
            }
            drop(socket);
        }
    });
    for method in ["GET", "POST"] {
        let before = tries.load(Ordering::SeqCst);
        let init = Value::object(vec![("method", s(method))]);
        let e = call(&p, &Limits::default(), &format!("http://127.0.0.1:{port}/"), init).await.unwrap_err();
        assert_eq!(thrown(e).1, "fetch failed");
        assert_eq!(tries.load(Ordering::SeqCst) - before, 1, "{method}");
    }
    accepting.abort();
}
