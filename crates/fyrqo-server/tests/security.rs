//! Requests that try to reach past what they name: another path through `Host`, another
//! response's body through the compression cache, another site through a redirect, another
//! client's channel session through its public id.

use futures_util::StreamExt;
use fyrqo::{App, AppOptions, Body, PageModule, Platform, Request, Response, Route, Value};
use fyrqo_server::{Fetch, FetchFn, ServeOptions, Server};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

fn page(text: &'static str) -> PageModule {
    PageModule::new(Arc::new(move |_r, _p| Box::pin(async move { Ok(Value::html(text.to_string())) })))
}

fn app() -> App {
    let mut admin = Route::new("/admin");
    admin.page = Some(page("ADMIN-PAGE"));
    let mut public = Route::new("/public");
    public.page = Some(page("PUBLIC-PAGE"));
    let not_found: &'static str = Box::leak(format!("<h1>Not found</h1>{}", "x".repeat(2000)).into_boxed_str());
    App::builder().route(admin).route(public).not_found(page(not_found)).build().unwrap()
}

fn server(app: App, options: serde_json::Value) -> Server {
    Server::new(Arc::new(app), ServeOptions::from_json(&options.to_string()).unwrap())
}

fn request(method: &str, target: &str, headers: &[(&str, &str)]) -> Request {
    let mut b = http::Request::builder().method(method).uri(target);
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::Empty).unwrap()
}

async fn text(r: Response) -> String {
    String::from_utf8_lossy(&r.into_body().bytes(None).await.unwrap()).into_owned()
}

#[tokio::test]
async fn host_and_forwarded_host_never_change_the_path() {
    let s = server(app(), serde_json::json!({ "trustProxy": true, "forwardedHost": true }));
    let html = ("accept", "text/html");
    for host in ["x/admin?", "[::1]/admin?", "a@b", "x y", "ok.test:65536"] {
        let r = s.fetch(request("GET", "/public", &[("host", host), html]), None).await;
        assert_eq!(r.status(), 400, "Host: {host}");
    }
    // RFC 9112 §3.2: one `Host` line.
    let r = s.fetch(request("GET", "/public", &[("host", "a.test"), ("host", "b.test"), html]), None).await;
    assert_eq!(r.status(), 400);
    // A forwarded host that is not a host is ignored: the request's own Host stays.
    let r = s
        .fetch(request("GET", "/public", &[("host", "ok.test"), ("x-forwarded-host", "[::1]/admin?"), html]), None)
        .await;
    assert_eq!(r.status(), 200);
    assert!(text(r).await.contains("PUBLIC-PAGE"));
    let r = s.fetch(request("GET", "/public", &[("host", "ok.test:8080"), html]), None).await;
    assert!(text(r).await.contains("PUBLIC-PAGE"));
}

/// `packages/fyrqo/test/serve/methods.test.ts` has the same cases for the TypeScript servers.
#[tokio::test]
async fn no_app_is_asked_for_a_forbidden_method_or_a_lowercase_one() {
    let echo: Arc<dyn Fetch> = Arc::new(FetchFn(|r: Request, _: Arc<dyn Platform>| {
        std::future::ready(fyrqo::text(format!("the app: {}", r.method()), 200))
    }));
    let options = ServeOptions::from_json(r#"{ "trustProxy": true }"#).unwrap();
    let s = Server::new(echo, options);
    let proxied = [("host", "ok.test"), ("x-forwarded-proto", "https")];
    for (method, status) in
        [("TRACE", 405), ("TRACK", 405), ("CONNECT", 405), ("trace", 405), ("get", 501), ("Post", 501)]
    {
        let r = s.fetch(request(method, "/public", &proxied), None).await;
        assert_eq!((r.status().as_u16(), text(r).await.as_str()), (status, ""), "{method}");
    }
    for method in ["PROPFIND", "FOO", "foo"] {
        let r = s.fetch(request(method, "/public", &proxied), None).await;
        assert_eq!((r.status().as_u16(), text(r).await), (200, format!("the app: {method}")));
    }
}

/// `packages/fyrqo/test/serve/server.test.ts` runs the same cases against the TypeScript server.
#[tokio::test]
async fn forwarded_headers_read_as_the_shared_fixture_says() {
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../fyrqo/tests/fixtures/forwarded.json");
    let fixture: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    let echo: Arc<dyn Fetch> = Arc::new(FetchFn(|r: Request, p: Arc<dyn Platform>| {
        let seen = serde_json::json!({ "url": r.uri().to_string(), "ip": p.client_address() });
        std::future::ready(fyrqo::json(&seen))
    }));
    for case in fixture["cases"].as_array().unwrap() {
        let mut options = serde_json::json!({ "trustProxy": case["trust"] });
        if let Some(family) = case.get("family") {
            options["forwardedHeaders"] = family.clone();
        }
        if let Some(host) = case.get("host") {
            options["forwardedHost"] = host.clone();
        }
        let s = Server::new(echo.clone(), ServeOptions::from_json(&options.to_string()).unwrap());
        let mut asked = request("GET", "http://internal/p", &[]);
        for header in case["headers"].as_array().unwrap() {
            // A character of the fixture is one byte.
            let bytes: Vec<u8> = header[1].as_str().unwrap().chars().map(|c| u8::try_from(c).unwrap()).collect();
            let name = http::HeaderName::try_from(header[0].as_str().unwrap()).unwrap();
            asked.headers_mut().append(name, http::HeaderValue::from_bytes(&bytes).unwrap());
        }
        let r = s.fetch(asked, Some("10.0.0.9".into())).await;
        let seen: serde_json::Value = serde_json::from_str(&text(r).await).unwrap();
        let url = case.get("url").cloned().unwrap_or_else(|| "http://internal/p".into());
        assert_eq!(seen, serde_json::json!({ "url": url, "ip": case["ip"] }), "{}", case["name"]);
    }
}

#[tokio::test]
async fn hyper_hands_a_bad_host_to_the_server_which_refuses_it() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let running = fyrqo_server::serve(
        Arc::new(app()),
        ServeOptions::default(),
        vec!["--port".into(), "0".into(), "--host".into(), "127.0.0.1".into()],
    )
    .await
    .unwrap();
    let mut sock = tokio::net::TcpStream::connect(running.addr).await.unwrap();
    sock.write_all(b"GET /public HTTP/1.1\r\nHost: x/admin?\r\nAccept: text/html\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    let mut out = Vec::new();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), sock.read_to_end(&mut out)).await;
    let out = String::from_utf8_lossy(&out);
    assert!(out.starts_with("HTTP/1.1 400"), "{out}");
    assert!(!out.contains("ADMIN-PAGE"));
    running.stop().await;
}

#[tokio::test]
async fn a_post_to_a_hashed_asset_path_cannot_replace_the_asset() {
    let dir = std::env::temp_dir().join(format!("fyrqo-security-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("_fyrqo")).unwrap();
    let asset = format!("console.log('real asset');{}", "/*pad*/".repeat(200));
    std::fs::write(dir.join("_fyrqo/app-abc.js"), &asset).unwrap();
    // Compression on (it is opt-in): the asset goes through the compressed copies' cache.
    let s = server(app(), serde_json::json!({ "static": { "dir": dir.to_string_lossy() }, "compression": true }));
    let headers = [("host", "ok.test"), ("accept", "text/html"), ("accept-encoding", "gzip")];
    let posted = s.fetch(request("POST", "/_fyrqo/app-abc.js", &headers), None).await;
    assert_eq!(posted.status(), 404);
    let r = s.fetch(request("GET", "/_fyrqo/app-abc.js", &headers), None).await;
    assert_eq!(r.status(), 200);
    assert!(r.headers()["content-type"].to_str().unwrap().contains("javascript"));
    let gz = r.into_body().bytes(None).await.unwrap();
    let mut body = String::new();
    std::io::Read::read_to_string(&mut flate2::read::GzDecoder::new(&gz[..]), &mut body).unwrap();
    assert_eq!(body, asset);
    // Without `compression`, the same request gets the file as it is (RFC 0031).
    let plain = server(app(), serde_json::json!({ "static": { "dir": dir.to_string_lossy() } }));
    let r = plain.fetch(request("GET", "/_fyrqo/app-abc.js", &headers), None).await;
    assert!(!r.headers().contains_key("content-encoding"));
    assert_eq!(&r.into_body().bytes(None).await.unwrap()[..], asset.as_bytes());
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn the_trailing_slash_redirect_stays_on_this_site() {
    let s = server(app(), serde_json::json!({}));
    for (target, to) in [("//evil.example/a/", "/evil.example/a"), ("/public/?x=1", "/public?x=1"), ("///", "/")] {
        let r = s.fetch(request("GET", target, &[("host", "ok.test"), ("accept", "text/html")]), None).await;
        assert_eq!((r.status().as_u16(), r.headers()["location"].to_str().unwrap()), (308, to), "{target}");
    }
}

async fn get(s: &Server, target: &str) -> fyrqo::Response {
    s.fetch(request("GET", target, &[("host", "ok.test"), ("accept", "text/html")]), None).await
}

/// `app.trailingSlash`, which the build writes to `server.static`: prerendered pages follow it, files stay where they
/// are, and under `never` (the default) a path with a slash is the app's to redirect.
#[tokio::test]
async fn prerendered_pages_follow_the_trailing_slash_rule() {
    let dir = std::env::temp_dir().join(format!("fyrqo-slash-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("about.html"), "<h1>about</h1>").unwrap();
    std::fs::write(dir.join("notes.txt"), "notes").unwrap();
    let at = dir.to_string_lossy();
    let with = |mode: &str| server(app(), serde_json::json!({ "static": { "dir": at, "trailingSlash": mode } }));
    let location = |r: &fyrqo::Response| r.headers().get("location").map(|v| v.to_str().unwrap().to_string());

    let never = server(app(), serde_json::json!({ "static": { "dir": at } }));
    let r = get(&never, "/about/?a=1").await;
    assert_eq!((r.status().as_u16(), location(&r).as_deref()), (308, Some("/about?a=1")));
    assert_eq!(get(&never, "/about").await.status(), 200);

    let always = with("always");
    let r = get(&always, "/about?a=1").await;
    assert_eq!((r.status().as_u16(), location(&r).as_deref()), (308, Some("/about/?a=1")));
    let r = get(&always, "/about/").await;
    assert_eq!(&r.into_body().bytes(None).await.unwrap()[..], b"<h1>about</h1>");
    assert_eq!(get(&always, "/notes.txt").await.status(), 200);

    let ignore = with("ignore");
    for target in ["/about", "/about/"] {
        let r = get(&ignore, target).await;
        assert_eq!(&r.into_body().bytes(None).await.unwrap()[..], b"<h1>about</h1>", "{target}");
    }
    let _ = std::fs::remove_dir_all(dir);
}

fn channel_app(ran: Arc<AtomicUsize>, transports: &[&str]) -> App {
    let bank = fyrqo::realtime::Channel::new("bank").handler(
        "act",
        fyrqo::realtime::handler_fn(move |_conn, _| {
            let ran = ran.clone();
            async move {
                ran.fetch_add(1, Ordering::SeqCst);
                Ok(Value::Undefined)
            }
        }),
    );
    let options: AppOptions =
        serde_json::from_value(serde_json::json!({ "realtime": { "transports": transports } })).unwrap();
    App::builder().channel(bank).options(options).build().unwrap()
}

#[tokio::test]
async fn channel_posts_need_the_session_token_not_just_its_id() {
    let ran = Arc::new(AtomicUsize::new(0));
    let s = server(channel_app(ran.clone(), &["websocket", "sse"]), serde_json::json!({ "compression": false }));
    let res =
        s.fetch(request("GET", "/_fyrqo/ch/bank", &[("host", "ok.test"), ("accept", "text/event-stream")]), None).await;
    assert_eq!(res.status(), 200);
    let Body::Stream(mut stream) = res.into_body() else { panic!("an SSE stream") };
    let first = String::from_utf8(stream.next().await.unwrap().unwrap().to_vec()).unwrap();
    let hello: serde_json::Value = serde_json::from_str(first.trim().strip_prefix("data: ").unwrap()).unwrap();
    let (id, token) = (hello["id"].as_str().unwrap().to_string(), hello["token"].as_str().unwrap().to_string());
    assert_eq!(token.len(), 64);
    assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_ne!(id, token);
    let post = |token: Option<&str>| {
        let mut h = vec![("host", "ok.test")];
        if let Some(t) = token {
            h.push(("x-fyrqo-channel-token", t));
        }
        let mut r = request("POST", &format!("/_fyrqo/ch/bank?sid={id}"), &h);
        *r.body_mut() = Body::from(r#"{"t":"emit","e":"act","d":null}"#.to_string());
        r
    };
    let flipped = format!("{}{}", &token[..63], if token.ends_with('0') { '1' } else { '0' });
    for t in [None, Some(id.as_str()), Some(flipped.as_str()), Some("")] {
        assert_eq!(s.fetch(post(t), None).await.status(), 404, "{t:?}");
    }
    assert_eq!(ran.load(Ordering::SeqCst), 0);
    assert_eq!(s.fetch(post(Some(&token)), None).await.status(), 204);
    assert_eq!(ran.load(Ordering::SeqCst), 1);

    // Without SSE among the transports, no POST is taken.
    let ws_only = server(channel_app(ran.clone(), &["websocket"]), serde_json::json!({}));
    assert_eq!(ws_only.fetch(post(Some(&token)), None).await.status(), 400);
}

/// The first SSE frame of a stream (`hello`): the session's id and token.
async fn hello<S, B, E>(stream: &mut S) -> (String, String)
where
    S: futures_util::Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
    E: std::fmt::Debug,
{
    let first = String::from_utf8(stream.next().await.unwrap().unwrap().as_ref().to_vec()).unwrap();
    let hello: serde_json::Value = serde_json::from_str(first.trim().strip_prefix("data: ").unwrap()).unwrap();
    (hello["id"].as_str().unwrap().to_string(), hello["token"].as_str().unwrap().to_string())
}

#[tokio::test]
async fn an_sse_client_too_far_behind_is_disconnected_and_one_that_reads_keeps_up() {
    let chunk = Value::str("x".repeat(20_000));
    let feed = fyrqo::realtime::Channel::new("feed").handler(
        "blast",
        fyrqo::realtime::handler_fn(move |conn, _| {
            // 10 frames of 20 kB to everyone: 200 kB a call.
            for _ in 0..10 {
                conn.broadcast(&Value::str("chunk"), &chunk);
            }
            async { Ok(Value::Undefined) }
        }),
    );
    let s = server(App::builder().channel(feed).build().unwrap(), serde_json::json!({ "compression": false }));
    let open =
        || s.fetch(request("GET", "/_fyrqo/ch/feed", &[("host", "ok.test"), ("accept", "text/event-stream")]), None);
    let Body::Stream(mut slow) = open().await.into_body() else { panic!("an SSE stream") };
    let Body::Stream(mut fast) = open().await.into_body() else { panic!("an SSE stream") };
    hello(&mut slow).await;
    let (id, token) = hello(&mut fast).await;
    // 8 calls: 1.6 MB to each client. The fast one reads after each; the slow one never does.
    for _ in 0..8 {
        let mut r = request(
            "POST",
            &format!("/_fyrqo/ch/feed?sid={id}"),
            &[("host", "ok.test"), ("x-fyrqo-channel-token", &token)],
        );
        *r.body_mut() = Body::from(r#"{"t":"emit","e":"blast","d":null}"#.to_string());
        assert_eq!(s.fetch(r, None).await.status(), 204);
        let mut frames = 0;
        while frames < 10 {
            let bytes = fast.next().await.unwrap().unwrap();
            frames += String::from_utf8_lossy(&bytes).matches("data: ").count();
        }
    }
    // The slow stream gets what was queued up to the limit, then ends.
    let mut received = 0;
    let ended = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while let Some(Ok(bytes)) = slow.next().await {
            received += bytes.len();
        }
    })
    .await;
    assert!(ended.is_ok(), "the slow stream ended");
    assert!(received <= 1_048_576 + 30_000, "{received}");
}

#[tokio::test]
async fn realtime_max_queued_bytes_sets_how_far_behind_a_client_may_fall() {
    // Whether a client that never reads is disconnected by one blast of 200 kB (a fifth of the default limit).
    async fn dropped(realtime: serde_json::Value) -> bool {
        let chunk = Value::str("x".repeat(20_000));
        let feed = fyrqo::realtime::Channel::new("feed").handler(
            "blast",
            fyrqo::realtime::handler_fn(move |conn, _| {
                for _ in 0..10 {
                    conn.broadcast(&Value::str("chunk"), &chunk);
                }
                async { Ok(Value::Undefined) }
            }),
        );
        let options: AppOptions = serde_json::from_value(serde_json::json!({ "realtime": realtime })).unwrap();
        let s = server(
            App::builder().channel(feed).options(options).build().unwrap(),
            serde_json::json!({ "compression": false }),
        );
        let open = || {
            s.fetch(request("GET", "/_fyrqo/ch/feed", &[("host", "ok.test"), ("accept", "text/event-stream")]), None)
        };
        let Body::Stream(mut slow) = open().await.into_body() else { panic!("an SSE stream") };
        let Body::Stream(mut fast) = open().await.into_body() else { panic!("an SSE stream") };
        hello(&mut slow).await;
        let (id, token) = hello(&mut fast).await;
        let mut r = request(
            "POST",
            &format!("/_fyrqo/ch/feed?sid={id}"),
            &[("host", "ok.test"), ("x-fyrqo-channel-token", &token)],
        );
        *r.body_mut() = Body::from(r#"{"t":"emit","e":"blast","d":null}"#.to_string());
        assert_eq!(s.fetch(r, None).await.status(), 204);
        // A stream that was cut ends; one that was not stays open after its ten frames.
        let mut frames = 0;
        let ended = tokio::time::timeout(std::time::Duration::from_millis(500), async {
            while let Some(Ok(bytes)) = slow.next().await {
                frames += String::from_utf8_lossy(&bytes).matches("data: ").count();
            }
        })
        .await
        .is_ok();
        assert!(ended || frames == 10, "an open stream delivered every frame: {frames}");
        ended
    }
    assert!(!dropped(serde_json::json!({})).await, "the default leaves room for 200 kB");
    assert!(dropped(serde_json::json!({ "maxQueuedBytes": 50_000 })).await, "a limit of 50 kB does not");
}
