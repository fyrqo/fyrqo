//! A request that goes straight to its route and one that goes the general way get the same answer: its status, every
//! header in its order, and its body. Each server here is asked everything twice, once with the straight way turned
//! off. The requests come from tables, so a new route, header or path belongs in one of them.

mod apps;

use crate::host::Running;
use crate::options::ServeOptions;
use apps::{Does, app, text};
use bytes::Bytes;
use futures_util::FutureExt;
use fyrqo::{Ctx, Response};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;

/// What each route of the first table has besides its handlers: a rule, a hook, a file of its name.
const ROUTES: &[(&str, &str)] = &[
    ("/plain", ""),
    ("/timeout", r#""timeout":2000"#),
    ("/cache", r#""cache":"public, max-age=9""#),
    ("/headers", r#""headers":{"set":{"x-rule":"1","x-frame-options":"DENY"},"remove":["x-seen"]}"#),
    ("/cors", r#""cors":{"origins":["https://other.test"],"credentials":true}"#),
    ("/limit", r#""bodyLimit":2"#),
    ("/hooked", ""),
    ("/file", ""),
    ("/data.txt", ""),
    ("/of/[name]", ""),
    ("/of/one", ""),
    ("/some/[id]/of/[...rest]", r#""headers":{"set":{"x-rule":"1"}}"#),
];

/// Those that answer a GET in another way than with a text.
const ANSWERS: &[&str] = &[
    "/pieces",
    "/own",
    "/empty",
    "/away",
    "/refused",
    "/panics",
    "/slow",
    "/page",
    "/both",
    "/nothing",
    "/nothing/at/all",
    "/nothing.txt",
    "/of",
    "/of/two",
    "/of/three.txt",
    "/of/_~-.",
    "/some/1/of",
    "/guarded",
    "/guarded/page",
    "/guarded/by/one",
    "/some/1/of/a/b",
    "/_fyrqo/health",
    "/_fyrqo/ready",
    "/socket",
    "/",
];

const METHODS: &[&str] = &["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS", "PURGE", "get", "TRACE"];

/// `{}` is a path of a route.
const PATHS: &[&str] = &[
    "{}",
    "{}/",
    "{}//",
    "/{}",
    "{}?",
    "{}?a=1&b",
    "{}?a=%2F#x",
    "{};x",
    "{}/.",
    "{}/%2e",
    "/x/..{}",
    "/%2e%2e{}",
    "{}%20",
    "{}%",
    "{}/index.html",
    "{}.html",
    "{}\\",
];

/// The rest of a request after its first line and its host.
const RESTS: &[&str] = &[
    "\r\n",
    "origin: https://other.test\r\n\r\n",
    "origin: https://wrong.test\r\n\r\n",
    "origin: https://other.test\r\naccess-control-request-method: POST\r\naccess-control-request-headers: x-a\r\n\r\n",
    "origin: https://other.test\r\ncontent-type: application/x-www-form-urlencoded\r\ncontent-length: 3\r\n\r\na=1",
    "origin: http://site.test\r\ncontent-type: text/plain\r\ncontent-length: 1\r\n\r\na",
    "sec-fetch-site: cross-site\r\ncontent-type: multipart/form-data; boundary=x\r\ncontent-length: 1\r\n\r\na",
    "range: bytes=0-1\r\n\r\n",
    "if-none-match: *\r\n\r\n",
    "if-modified-since: Fri, 01 Jan 2100 00:00:00 GMT\r\n\r\n",
    "accept: text/html\r\n\r\n",
    "accept: application/json\r\naccept-encoding: gzip, br\r\n\r\n",
    "expect: 100-continue\r\ncontent-length: 3\r\n\r\nabc",
    "expect: 100-continue\r\ncontent-length: 11\r\n\r\nabcdefghijk",
    "cookie: a=1\r\n\r\n",
    "cookie: a=1\r\ncookie: b=2\r\n\r\n",
    "cookie: a=\u{e9}\r\n\r\n",
    "x-list: 1\r\nX-List: 2\r\n\r\n",
    "x-fyrqo-nav: 1\r\n\r\n",
    "idempotency-key: 1\r\n\r\n",
    "x-forwarded-for: 1.2.3.4\r\nx-forwarded-host: evil.test\r\nx-forwarded-proto: https\r\nforwarded: for=1.2.3.4\r\n\r\n",
    "server-timing: 1\r\ntraceparent: 00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01\r\n\r\n",
    "upgrade: websocket\r\nconnection: upgrade\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\n\r\n",
    "sec-websocket-key: x\r\n\r\n",
    "connection: close\r\n\r\n",
    "content-length: 0\r\n\r\n",
    "content-length: 3\r\n\r\nabc",
    "content-type: application/json; charset=utf-8\r\ncontent-length: 2\r\n\r\n{}",
    "content-length: 11\r\n\r\nabcdefghijk",
    "transfer-encoding: chunked\r\n\r\n0\r\n\r\n",
    "transfer-encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n",
    "transfer-encoding: chunked\r\n\r\nb\r\nabcdefghijk\r\n0\r\n\r\n",
    "transfer-encoding: chunked\r\n\r\nno size\r\n",
];

const HOSTS: &[&str] = &[
    "host: site.test\r\n",
    "host: SITE.test:80\r\n",
    "host: site.test:8080\r\n",
    "host: [::1]:80\r\n",
    "",
    "host:\r\n",
    "host: a b\r\n",
    "host: site.test/x\r\n",
    "host: u@site.test\r\n",
    "host: a.test\r\nhost: b.test\r\n",
    "host: a.test\r\nhost: a.test\r\n",
];

/// Configs of the app whose answers get something more, or have it changed.
const CONFIGS: &[&str] = &[
    r#"{"cors":{"origins":["https://other.test"],"credentials":true}}"#,
    r#"{"headers":[{"path":"/plain","set":{"x-rule":"1"},"remove":["x-frame-options"]}]}"#,
    r#"{"headers":[{"path":"/*","set":{"x-rule":"1","content-security-policy":"script-src 'self'"}}]}"#,
    r#"{"headers":[{"path":"/*","set":{"content-security-policy":"script-src 'nonce-{fyrqo}'"}}]}"#,
    r#"{"etag":true}"#,
    r#"{"trailingSlash":"always"}"#,
    r#"{"trailingSlash":"ignore"}"#,
    r#"{"rules":[{"path":"/plain","rules":{"timeout":1000,"bodyLimit":1,"cache":"no-store","from":{"timeout":"c","bodyLimit":"c","cache":"c"}}}]}"#,
    r#"{"rules":[{"path":"/of/two","rules":{"headers":{"set":{"x-rule":"1"}},"bodyLimit":1,"from":{"headers":"c","bodyLimit":"c"}}}]}"#,
    r#"{"rateLimit":{"/*":{"limit":1000000,"window":60}}}"#,
    r#"{"api":{"version":{"header":"Api-Version"}}}"#,
];

/// A folder with a file for some of the routes.
struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Folder {
        let dir = std::env::temp_dir().join(format!("fyrqo-both-ways-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["file", "data.txt", "other.txt"] {
            std::fs::write(dir.join(name), "from the folder").unwrap();
        }
        Folder(dir)
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A server that is asked both ways.
struct Twice {
    running: Running,
    /// Its socket's file. The tables ask a hundred thousand times, each on a connection of its own, and the system
    /// remembers a TCP connection for two minutes: once its list is full it drops packets, also those of others.
    #[cfg(unix)]
    file: PathBuf,
    asked: AtomicUsize,
    #[cfg(feature = "tls")]
    tls: Option<rustls::RootCertStore>,
}

trait Io: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Io for T {}

impl Twice {
    async fn serve(app: fyrqo::app::AppBuilder, options: &str) -> Twice {
        static SERVERS: AtomicUsize = AtomicUsize::new(0);
        let name = format!("fyrqo-both-ways-{}-{}.sock", std::process::id(), SERVERS.fetch_add(1, Ordering::SeqCst));
        let file = std::env::temp_dir().join(name);
        let listen = if cfg!(unix) { format!(r#", "unix:{}""#, file.display()) } else { String::new() };
        let options =
            format!(r#"{{ "shutdown": {{ "signals": false }}, "listen": ["127.0.0.1:0"{listen}]{options} }}"#);
        let options = ServeOptions::from_json(&options).unwrap();
        let running = crate::host::serve(Arc::new(app.build().unwrap()), options, Vec::new()).await.unwrap();
        Twice {
            running,
            #[cfg(unix)]
            file,
            asked: AtomicUsize::new(0),
            #[cfg(feature = "tls")]
            tls: None,
        }
    }

    /// From here on all requests go the general way, or those that can go straight.
    fn turn(&self, general: bool) {
        self.running.server.ways.general.store(general, Ordering::SeqCst);
    }

    fn went_straight(&self) -> usize {
        self.running.server.ways.straight.load(Ordering::SeqCst)
    }

    async fn dial(&self, protocol: &str) -> Box<dyn Io> {
        let tcp = TcpStream::connect(self.running.addr).await.unwrap();
        tcp.set_nodelay(true).unwrap();
        self.over(tcp, protocol).await
    }

    /// One of 16 pairs comes over TCP, the others over the socket's file, which has no TLS.
    async fn dial_for_pair(&self) -> Box<dyn Io> {
        #[cfg(feature = "tls")]
        let plain = self.tls.is_none();
        #[cfg(not(feature = "tls"))]
        let plain = true;
        #[cfg(unix)]
        if plain && !self.asked.load(Ordering::SeqCst).is_multiple_of(16) {
            let socket = tokio::net::UnixStream::connect(&self.file).await.unwrap();
            return self.over(socket, "http/1.1").await;
        }
        self.dial("http/1.1").await
    }

    async fn over(&self, io: impl Io + 'static, protocol: &str) -> Box<dyn Io> {
        #[cfg(feature = "tls")]
        if let Some(roots) = &self.tls {
            let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
            let config = rustls::ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions();
            let mut config = config.unwrap().with_root_certificates(roots.clone()).with_no_client_auth();
            config.alpn_protocols = vec![protocol.as_bytes().to_vec()];
            let name = rustls::pki_types::ServerName::try_from("localhost").unwrap();
            return Box::new(tokio_rustls::TlsConnector::from(Arc::new(config)).connect(name, io).await.unwrap());
        }
        let _ = protocol;
        Box::new(io)
    }

    /// Everything that comes for `request`, and for one after it that ends the connection: it says whether the first
    /// one left that open.
    async fn raw(&self, request: &str) -> String {
        let mut socket = self.dial_for_pair().await;
        let request = format!("{request}GET /plain HTTP/1.1\r\nhost: next.test\r\nconnection: close\r\n\r\n");
        // A letter above ASCII is one byte, as an old client sends it.
        let request: Vec<u8> = request.chars().map(|letter| u8::try_from(letter).unwrap()).collect();
        // It may have closed the connection already.
        let _ = socket.write_all(&request).await;
        let answer = to_the_end(&mut socket).await;
        // To an open WebSocket the second request is noise: how much it sends before it closes is chance.
        match answer.split_once("\r\n\r\n") {
            Some((head, _)) if head.starts_with("HTTP/1.1 101") => head.to_string(),
            _ => answer,
        }
    }

    /// Asks both ways, and compares.
    async fn same(&self, request: &str) -> String {
        self.asked.fetch_add(1, Ordering::SeqCst);
        self.turn(false);
        let straight = self.raw(request).await;
        self.turn(true);
        let before = self.went_straight();
        let general = self.raw(request).await;
        assert_eq!(before, self.went_straight(), "the switch for {request:?}");
        assert_eq!(straight, general, "{request:?}");
        assert!(straight.starts_with("HTTP/1."), "{request:?}: {straight:?}");
        straight
    }

    /// The same for each request over HTTP/2, on one connection for each way.
    async fn same_over_http2(&self, scheme: &str) {
        let mut all = [Vec::new(), Vec::new()];
        for (general, all) in [false, true].into_iter().zip(&mut all) {
            self.turn(general);
            let io = hyper_util::rt::TokioIo::new(self.dial("h2").await);
            let executor = hyper_util::rt::TokioExecutor::new();
            let (mut send, connection) = hyper::client::conn::http2::handshake(executor, io).await.unwrap();
            let connection = tokio::spawn(connection);
            for request in requests_over_http2(scheme) {
                let asked = format!("{} {} {:?}", request.method(), request.uri(), request.headers());
                send.ready().await.unwrap();
                let (parts, body) = send.send_request(request).await.unwrap().into_parts();
                let body = http_body_util::BodyExt::collect(body).await.map(|body| body.to_bytes());
                let line = |(name, value): (&http::HeaderName, &http::HeaderValue)| {
                    format!("{name}: {}", value.to_str().unwrap())
                };
                let headers = parts.headers.iter().map(line).collect::<Vec<_>>().join("\r\n");
                all.push((asked, without_chance(&format!("{}\r\n{headers}\r\n{:?}", parts.status, body.ok()))));
            }
            connection.abort();
        }
        let [straight, general] = all;
        for (straight, general) in straight.into_iter().zip(general) {
            assert_eq!(straight, general);
        }
    }
}

fn requests_over_http2(scheme: &str) -> Vec<http::Request<http_body_util::Full<Bytes>>> {
    let mut all = Vec::new();
    let paths =
        ROUTES.iter().map(|(path, _)| *path).chain(ANSWERS.iter().copied()).chain(["/plain/", "//plain", "/%70lain"]);
    for path in paths {
        for method in ["GET", "HEAD", "POST", "OPTIONS", "PURGE"] {
            for (header, body) in [("x-none", ""), ("origin", "abc"), ("cookie", ""), ("range", "abcdefghijk")] {
                let value = if header == "origin" { "https://other.test" } else { "a=1" };
                let request = http::Request::builder().method(method).header(header, value);
                let request = request.uri(format!("{scheme}://site.test{path}"));
                all.push(request.body(http_body_util::Full::from(body)).unwrap());
            }
        }
    }
    all
}

async fn to_the_end(socket: &mut (impl AsyncRead + Unpin)) -> String {
    let mut out = Vec::new();
    // The connection may be reset where the server has not read all.
    let _ = tokio::time::timeout(Duration::from_secs(10), socket.read_to_end(&mut out)).await.expect("an end");
    without_chance(&String::from_utf8_lossy(&out))
}

/// An answer without what is another one each time: its date and the count of a rate limit. An id or a nonce becomes
/// its number, the same wherever the answer has it again.
fn without_chance(answer: &str) -> String {
    let same = |line: &&str| !line.starts_with("date: ") && !line.starts_with("ratelimit: ");
    let mut answer = answer.split("\r\n").filter(same).collect::<Vec<_>>().join("\r\n");
    let made = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|nonce(?:-|=\")[A-Za-z0-9_-]{22}";
    let made = regex_lite::Regex::new(made).unwrap();
    let mut count = 0;
    while let Some(found) = made.find(&answer) {
        let value = found.as_str().trim_start_matches("nonce-").trim_start_matches("nonce=\"").to_string();
        count += 1;
        answer = answer.replace(&value, &format!("({count})"));
    }
    answer
}

const SMALL: &str = r#", "health": true, "limits": { "bodyBytes": 10 }"#;

fn with_folder(folder: &Folder) -> String {
    format!(r#"{SMALL}, "static": {{ "dir": {:?} }}"#, folder.0.display().to_string())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_route_method_and_header() {
    let folder = Folder::new("headers");
    let server = Twice::serve(app("{}"), &with_folder(&folder)).await;
    for (path, _) in ROUTES {
        for method in METHODS {
            for rest in RESTS {
                server.same(&format!("{method} {path} HTTP/1.1\r\nhost: site.test\r\n{rest}")).await;
            }
        }
    }
    assert!(server.went_straight() > 1000, "{}", server.went_straight());
    for path in ANSWERS {
        for method in METHODS {
            for rest in RESTS {
                server.same(&format!("{method} {path} HTTP/1.1\r\nhost: site.test\r\n{rest}")).await;
            }
        }
    }
    server.running.stop().await;
}

/// It is kept when it was asked for once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_file_that_was_asked_for_before() {
    let folder = Folder::new("kept");
    let server = Twice::serve(app("{}"), &with_folder(&folder)).await;
    tokio::time::sleep(Duration::from_millis(60)).await;
    for method in METHODS {
        for rest in RESTS {
            server.same(&format!("{method} /other.txt HTTP/1.1\r\nhost: site.test\r\n{rest}")).await;
        }
    }
    for host in HOSTS {
        for path in PATHS.iter().map(|path| path.replace("{}", "/other.txt")) {
            server.same(&format!("GET {path} HTTP/1.1\r\n{host}\r\n")).await;
        }
    }
    let files = || server.running.server.ways.files.load(Ordering::SeqCst);
    let before = files();
    std::fs::write(folder.0.join("other.txt"), "changed").unwrap();
    let answer = server.same("GET /other.txt HTTP/1.1\r\nhost: site.test\r\n\r\n").await;
    assert!(answer.contains("\r\n\r\nchanged"), "{answer}");
    assert_eq!(files(), before);
    assert!(before > 20, "{before}");
    server.running.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_server_that_does_something_with_every_answer() {
    let folder = Folder::new("all");
    std::fs::write(folder.0.join("large.txt"), "from the folder ".repeat(200)).unwrap();
    tokio::time::sleep(Duration::from_millis(60)).await;
    for option in [r#""compression": true"#, r#""requestId": true"#, r#""trustProxy": true"#] {
        let server = Twice::serve(app("{}"), &format!("{}, {option}", with_folder(&folder))).await;
        for path in ["/plain", "/of/two", "/nothing", "/other.txt", "/large.txt", "/large.txt"] {
            for rest in RESTS {
                server.same(&format!("GET {path} HTTP/1.1\r\nhost: site.test\r\n{rest}")).await;
            }
        }
        assert_eq!(server.went_straight() + server.running.server.ways.files.load(Ordering::SeqCst), 0, "{option}");
        server.running.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_spelling_of_a_path_and_each_host() {
    let folder = Folder::new("paths");
    let server = Twice::serve(app("{}"), &with_folder(&folder)).await;
    let routes = || ROUTES.iter().map(|(path, _)| *path).chain(ANSWERS.iter().copied());
    for route in routes() {
        let encoded = route.replacen('a', "%61", 1).replacen('e', "%65", 1);
        for path in PATHS.iter().map(|path| path.replace("{}", route)).chain([encoded, route.to_uppercase()]) {
            for method in ["GET", "HEAD", "POST", "OPTIONS"] {
                server.same(&format!("{method} {path} HTTP/1.1\r\nhost: site.test\r\n\r\n")).await;
            }
        }
        for host in HOSTS {
            for line in [format!("GET {route} HTTP/1.1"), format!("GET http://own.test{route} HTTP/1.1")] {
                server.same(&format!("{line}\r\n{host}\r\n")).await;
            }
            // It ends its connection by itself.
            server.same(&format!("GET {route} HTTP/1.0\r\n{host}\r\n")).await;
            server.same(&format!("POST {route} HTTP/1.0\r\n{host}content-length: 1\r\n\r\na")).await;
        }
    }
    assert!(server.went_straight() > 50, "{}", server.went_straight());
    server.running.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn each_config_of_the_app() {
    let hook = |app: fyrqo::app::AppBuilder| {
        app.hooks(Arc::new(|ctx, next| {
            Box::pin(async move {
                let mut response = next.resolve(ctx).await;
                response.headers_mut().insert("x-handled", "1".parse().unwrap());
                Ok(response)
            })
        }))
    };
    let after = |app: fyrqo::app::AppBuilder| {
        app.after(fyrqo::app::after_fn(|_, mut response: Response| async {
            response.headers_mut().insert("x-after", "1".parse().unwrap());
            Ok(response)
        }))
    };
    let apps = CONFIGS.iter().map(|config| (*config, app(config)));
    let apps = apps.chain([("hooks", hook(app("{}"))), ("after", after(app("{}")))]);
    let plugins = ["derives", "refuses", "answers"].map(|name| (name, app("{}").plugin(Arc::new(Does(name)))));
    let apps = apps.chain(plugins);
    let folder = Arc::new(Folder::new("configs"));
    let all: Vec<_> = apps.map(|(name, app)| tokio::spawn(one_config(name, app, folder.clone()))).collect();
    for one in all {
        one.await.unwrap();
    }
}

async fn one_config(name: &'static str, app: fyrqo::app::AppBuilder, folder: Arc<Folder>) {
    let server = Twice::serve(app, &with_folder(&folder)).await;
    for path in ROUTES.iter().map(|(path, _)| *path).chain(ANSWERS.iter().copied()).chain(["/plain/", "//plain"]) {
        for rest in RESTS {
            for method in ["GET", "POST"] {
                server.same(&format!("{method} {path} HTTP/1.1\r\nhost: site.test\r\n{rest}")).await;
            }
        }
    }
    let none = name == "hooks" || name.contains("version");
    assert_eq!(server.went_straight() == 0, none, "{name}");
    server.running.stop().await;
}

/// What the tables compare is really there, and went straight.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn guards_and_plugins_do_their_work_on_the_straight_way() {
    let with = |name| app("{}").plugin(Arc::new(Does(name)));
    for (app, line, rest, expected) in [
        (app("{}"), "GET /guarded", "", "HTTP/1.1 401 "),
        (app("{}"), "GET /guarded", "cookie: a=1\r\n", "\r\ncache-control: private\r\n"),
        (app("{}"), "GET /guarded/by/one", "", "HTTP/1.1 302 "),
        (app("{}"), "GET /guarded/by/one", "cookie: x=1\r\n", "\r\ncache-control: private\r\n"),
        (app("{}"), "GET /guarded/page", "cookie: a=1\r\n", "\r\ncache-control: private, no-cache\r\n"),
        (with("derives"), "GET /of/two", "cookie: b=2\r\n", r#"tenant of site.test Some(\"2\")"#),
        (with("derives"), "GET /empty", "cookie: b=2\r\n", "\r\ncache-control: private\r\n"),
        (with("refuses"), "GET /plain", "range: bytes=0-1\r\n", "HTTP/1.1 403 "),
        (with("refuses"), "POST /of/two", "range: bytes=0-1\r\ncontent-length: 0\r\n", "HTTP/1.1 403 "),
        (with("answers"), "GET /plain", "", "HTTP/1.1 202 "),
        (with("answers"), "GET /page", "", "\r\nx-answered: 1\r\n"),
    ] {
        let server = Twice::serve(app, SMALL).await;
        let answer = server.same(&format!("{line} HTTP/1.1\r\nhost: site.test\r\n{rest}\r\n")).await;
        let first = answer.split("HTTP/1.1 ").nth(1).map(|first| format!("HTTP/1.1 {first}")).unwrap_or_default();
        assert!(first.contains(expected), "{line} {rest}: {first}");
        // This one, and the one after it on the same connection.
        assert_eq!(server.went_straight(), 2, "{line} {rest}");
        server.running.stop().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn http2_on_a_plain_connection() {
    let server = Twice::serve(app("{}"), SMALL).await;
    server.same_over_http2("http").await;
    server.running.stop().await;
}

#[cfg(feature = "tls")]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn http1_and_http2_over_tls() {
    let folder = Folder::new("tls");
    let made = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let [cert, key] = ["cert.pem", "key.pem"].map(|name| folder.0.join(name));
    std::fs::write(&cert, made.cert.pem()).unwrap();
    std::fs::write(&key, made.signing_key.serialize_pem()).unwrap();
    for http3 in [false, true] {
        let tls = format!(r#"{SMALL}, "tls": {{ "cert": {cert:?}, "key": {key:?}, "http3": {http3} }}"#);
        let mut server = Twice::serve(app("{}"), &tls).await;
        let mut roots = rustls::RootCertStore::empty();
        roots.add(made.cert.der().clone()).unwrap();
        server.tls = Some(roots);
        for (path, _) in ROUTES {
            for rest in RESTS {
                for method in ["GET", "POST"] {
                    let answer = server.same(&format!("{method} {path} HTTP/1.1\r\nhost: site.test\r\n{rest}")).await;
                    assert_eq!(answer.contains("alt-svc: h3="), http3, "{answer}");
                }
            }
        }
        assert!(server.went_straight() > 100);
        server.same_over_http2("https").await;
        server.running.stop().await;
    }
}

/// What a handler that waits has seen.
#[derive(Default)]
struct Seen {
    began: AtomicUsize,
    ended: AtomicUsize,
    dropped: AtomicUsize,
    gone: AtomicUsize,
}

impl Seen {
    fn now(&self) -> [usize; 4] {
        [&self.began, &self.ended, &self.dropped, &self.gone].map(|count| count.load(Ordering::SeqCst))
    }
}

struct Dropped(Arc<Seen>);

impl Drop for Dropped {
    fn drop(&mut self) {
        self.0.dropped.fetch_add(1, Ordering::SeqCst);
    }
}

/// An app whose `/held` waits for a permit of `hold`.
fn holding(hold: &Arc<Semaphore>, seen: &Arc<Seen>) -> fyrqo::app::AppBuilder {
    let (hold, seen) = (hold.clone(), seen.clone());
    let held = move |ctx: Arc<Ctx>| {
        let (hold, seen) = (hold.clone(), seen.clone());
        async move {
            let _dropped = Dropped(seen.clone());
            seen.began.fetch_add(1, Ordering::SeqCst);
            let gone = ctx.platform.gone();
            hold.acquire().await.unwrap().forget();
            seen.gone.fetch_add(usize::from(gone.now_or_never().is_some()), Ordering::SeqCst);
            seen.ended.fetch_add(1, Ordering::SeqCst);
            text("held")
        }
    };
    app("{}").api(fyrqo::Method::GET, "/held", held.clone()).api(fyrqo::Method::POST, "/held", held)
}

async fn until(reached: impl Fn() -> bool) {
    let reaching = async {
        while !reached() {
            tokio::time::sleep(Duration::from_millis(2)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), reaching).await.expect("it never came to that");
}

fn held(method: &str) -> String {
    format!("{method} /held HTTP/1.1\r\nhost: x\r\ncontent-length: 0\r\n\r\n")
}

/// The answers of a server that stops: to the request that it has begun, and to one that comes after that on a
/// connection which was open.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn while_the_server_stops() {
    for (method, path) in [("GET", "/plain"), ("POST", "/plain"), ("GET", "/nothing")] {
        let mut answers = Vec::new();
        for general in [false, true] {
            let (hold, seen) = (Arc::new(Semaphore::new(0)), Arc::<Seen>::default());
            let server = Twice::serve(holding(&hold, &seen), "").await;
            server.turn(general);
            let (mut first, mut second) = (server.dial("").await, server.dial("").await);
            first.write_all(held(method).as_bytes()).await.unwrap();
            let plain = format!("{method} {path} HTTP/1.1\r\nhost: x\r\ncontent-length: 0\r\n\r\n");
            second.write_all(plain.as_bytes()).await.unwrap();
            let mut begun = [0; 12];
            second.read_exact(&mut begun).await.unwrap();
            until(|| seen.now()[0] == 1).await;
            let state = server.running.server.clone();
            let stop = tokio::spawn(server.running.stop());
            until(|| state.draining()).await;
            second.write_all(plain.as_bytes()).await.unwrap();
            let second = to_the_end(&mut second).await;
            assert_eq!(second.matches("connection: close").count(), 1, "{second}");
            hold.add_permits(1);
            let first = to_the_end(&mut first).await;
            assert!(first.contains("connection: close") && first.ends_with("held"), "{first}");
            stop.await.unwrap();
            assert_eq!(state.ways.straight.load(Ordering::SeqCst), if general { 0 } else { 3 });
            answers.push((first, second));
        }
        assert_eq!(answers[0], answers[1]);
    }
}

/// One connection, or one request, too many.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn above_a_limit() {
    let limits = [
        r#", "reserve": 0, "limits": { "connections": 1 }"#,
        r#", "reserve": 0, "queue": 0, "retryAfter": 7, "limits": { "requests": 1 }"#,
    ];
    for limit in limits {
        let mut answers = Vec::new();
        for general in [false, true] {
            let (hold, seen) = (Arc::new(Semaphore::new(0)), Arc::<Seen>::default());
            let server = Twice::serve(holding(&hold, &seen), limit).await;
            server.turn(general);
            let mut first = server.dial("").await;
            first.write_all(held("GET").as_bytes()).await.unwrap();
            until(|| seen.now()[0] == 1).await;
            let mut all = Vec::new();
            for line in ["GET /plain", "POST /plain", "HEAD /plain", "GET /nothing"] {
                let answer = server.raw(&format!("{line} HTTP/1.1\r\nhost: x\r\n\r\n")).await;
                assert!(answer.starts_with("HTTP/1.1 503"), "{answer}");
                all.push(answer);
            }
            hold.add_permits(1);
            let mut begun = [0; 12];
            first.read_exact(&mut begun).await.unwrap();
            assert_eq!(&begun, b"HTTP/1.1 200");
            server.running.stop().await;
            answers.push(all);
        }
        assert_eq!(answers[0], answers[1], "{limit}");
    }
}

/// A GET ends with its visitor. What may change something goes on, and is told that they have left.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_visitor_leaves() {
    for (method, rest, expected) in
        [("GET", "", [1, 0, 1, 0]), ("POST", "", [1, 1, 1, 1]), ("GET", "idempotency-key: 1\r\n", [1, 1, 1, 1])]
    {
        for general in [false, true] {
            let (hold, seen) = (Arc::new(Semaphore::new(0)), Arc::<Seen>::default());
            let server = Twice::serve(holding(&hold, &seen), r#", "limits": { "requestTimeout": 100 }"#).await;
            server.turn(general);
            let mut socket = server.dial("").await;
            let request = held(method).replace("host: x\r\n", &format!("host: x\r\n{rest}"));
            socket.write_all(request.as_bytes()).await.unwrap();
            until(|| seen.now()[0] == 1).await;
            drop(socket);
            tokio::time::sleep(Duration::from_millis(150)).await;
            assert_eq!(seen.now()[2], usize::from(expected[1] == 0), "{method} {rest} {general}");
            hold.add_permits(1);
            // The stop waits for it.
            server.running.stop().await;
            assert_eq!(seen.now(), expected, "{method} {rest} {general}");
        }
    }
}
