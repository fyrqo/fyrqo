//! `server.tls`: HTTPS with HTTP/2 or HTTP/1.1 by ALPN, HTTP/3 on the same port over UDP when asked for, `Alt-Svc`,
//! the `https` URL the app sees, a renewed certificate used without a restart, a self-signed certificate kept and
//! renewed, and mutual TLS (RFC 0031 §4). Built with the `tls` feature.
#![cfg(feature = "tls")]

use bytes::{Buf, Bytes};
use fyrqo::{Platform, Request};
use fyrqo_server::{FetchFn, ServeOptions};
use http_body_util::{BodyExt, Empty};
use hyper_util::rt::TokioIo;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, ServerName};
use std::path::PathBuf;
use std::sync::Arc;

/// A self-signed certificate for `localhost`, written to a temporary folder: (cert path, key path, its DER).
fn certificate(dir: &std::path::Path, name: &str) -> (PathBuf, PathBuf, CertificateDer<'static>) {
    let made = rcgen::generate_simple_self_signed(vec!["localhost".to_string()]).unwrap();
    let cert = dir.join(format!("{name}.pem"));
    let key = dir.join(format!("{name}.key"));
    std::fs::write(&cert, made.cert.pem()).unwrap();
    std::fs::write(&key, made.signing_key.serialize_pem()).unwrap();
    (cert, key, made.cert.der().clone())
}

fn client_config(trusted: &CertificateDer<'static>, alpn: &[u8]) -> rustls::ClientConfig {
    let mut roots = rustls::RootCertStore::empty();
    roots.add(trusted.clone()).unwrap();
    let mut config =
        rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
    config.alpn_protocols = vec![alpn.to_vec()];
    config
}

/// The app answers with the URL it was given.
fn echo() -> Arc<dyn fyrqo_server::Fetch> {
    Arc::new(FetchFn(|req: Request, _p: Arc<dyn Platform>| std::future::ready(fyrqo::text(req.uri().to_string(), 200))))
}

/// One request over TLS with this ALPN protocol: (status, Alt-Svc, body, the protocol the server chose).
async fn over_tls(port: u16, trusted: &CertificateDer<'static>, alpn: &[u8]) -> (u16, String, String, Vec<u8>) {
    let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let connector = tokio_rustls::TlsConnector::from(Arc::new(client_config(trusted, alpn)));
    let tls = connector.connect(ServerName::try_from("localhost").unwrap(), tcp).await.unwrap();
    let chosen = tls.get_ref().1.alpn_protocol().unwrap_or_default().to_vec();
    let req = http::Request::builder()
        .uri(format!("https://localhost:{port}/hello?x=1"))
        .header("host", format!("localhost:{port}"))
        .body(Empty::<Bytes>::new())
        .unwrap();
    let res = if alpn == b"h2" {
        let (mut send, conn) =
            hyper::client::conn::http2::handshake(hyper_util::rt::TokioExecutor::new(), TokioIo::new(tls))
                .await
                .unwrap();
        tokio::spawn(conn);
        send.send_request(req).await.unwrap()
    } else {
        let (mut send, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tls)).await.unwrap();
        tokio::spawn(conn);
        let (mut parts, body) = req.into_parts();
        parts.uri = "/hello?x=1".parse().unwrap();
        send.send_request(http::Request::from_parts(parts, body)).await.unwrap()
    };
    let status = res.status().as_u16();
    let alt = res.headers().get("alt-svc").map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
    let body = String::from_utf8(res.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    (status, alt, body, chosen)
}

/// What an HTTP/2 client may send on one request and on all of its connection, as the server says it first.
async fn windows(port: u16, trusted: &CertificateDer<'static>) -> (u32, u32) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let connector = tokio_rustls::TlsConnector::from(Arc::new(client_config(trusted, b"h2")));
    let mut tls = connector.connect(ServerName::try_from("localhost").unwrap(), tcp).await.unwrap();
    // The greeting of a client, and its settings: none.
    tls.write_all(b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n\0\0\0\x04\0\0\0\0\0").await.unwrap();
    let number = |bytes: &[u8]| u32::from_be_bytes(bytes.try_into().unwrap());
    let (mut request, mut connection) = (65_535, 65_535);
    while request == 65_535 || connection == 65_535 {
        let mut head = [0; 9];
        tls.read_exact(&mut head).await.unwrap();
        let mut body = vec![0; number(&[0, head[0], head[1], head[2]]) as usize];
        tls.read_exact(&mut body).await.unwrap();
        match (head[3], head[4]) {
            (4, 0) => {
                if let Some(one) = body.chunks(6).find(|one| one[..2] == [0, 4]) {
                    request = number(&one[2..]);
                }
            }
            (8, _) => connection += number(&body),
            _ => {}
        }
    }
    (request, connection)
}

#[tokio::test]
async fn an_http2_upload_has_as_much_on_its_way_as_the_config_says() {
    for (limits, bytes) in [("{}", 8_388_608), (r#"{ "unreadBytes": 1000000 }"#, 1_000_000)] {
        let (running, der) = http3_server("windows", echo(), limits).await;
        let said = tokio::time::timeout(std::time::Duration::from_secs(5), windows(running.addr.port(), &der)).await;
        assert_eq!(said, Ok((bytes, bytes)));
        running.stop().await;
    }
}

/// A QUIC connection to the server, for HTTP/3.
async fn quic(port: u16, der: &CertificateDer<'static>) -> (quinn::Endpoint, quinn::Connection) {
    let mut quic = client_config(der, b"h3");
    quic.enable_early_data = false;
    let mut endpoint = quinn::Endpoint::client("127.0.0.1:0".parse().unwrap()).unwrap();
    endpoint.set_default_client_config(quinn::ClientConfig::new(Arc::new(
        quinn::crypto::rustls::QuicClientConfig::try_from(quic).unwrap(),
    )));
    let conn = endpoint.connect(format!("127.0.0.1:{port}").parse().unwrap(), "localhost").unwrap().await.unwrap();
    (endpoint, conn)
}

async fn http3_client(
    port: u16,
    der: &CertificateDer<'static>,
) -> (quinn::Endpoint, h3::client::SendRequest<h3_quinn::OpenStreams, Bytes>) {
    let (endpoint, conn) = quic(port, der).await;
    let (mut driver, send) = h3::client::new(h3_quinn::Connection::new(conn)).await.unwrap();
    tokio::spawn(async move { driver.wait_idle().await });
    (endpoint, send)
}

/// A server on a port that is free for TCP and for UDP. The system picks one that is free for TCP, and another test may
/// have the same one for UDP.
async fn serve_http3(app: Arc<dyn fyrqo_server::Fetch>, options: &str) -> fyrqo_server::Running {
    for _ in 0..9 {
        match fyrqo_server::serve(app.clone(), ServeOptions::from_json(options).unwrap(), local()).await {
            Err(e) if e.to_string().contains("HTTP/3 on UDP") => {}
            done => return done.unwrap(),
        }
    }
    panic!("nine ports were free for TCP and not for UDP")
}

/// A server of `app` with HTTP/3 and these `limits`, and its certificate.
async fn http3_server(
    name: &str,
    app: Arc<dyn fyrqo_server::Fetch>,
    limits: &str,
) -> (fyrqo_server::Running, CertificateDer<'static>) {
    http3_server_that_stops(name, app, limits, 10_000).await
}

/// The same with a time for its stop, in milliseconds.
async fn http3_server_that_stops(
    name: &str,
    app: Arc<dyn fyrqo_server::Fetch>,
    limits: &str,
    timeout: u64,
) -> (fyrqo_server::Running, CertificateDer<'static>) {
    let (cert, key, der) = certificate(&tempdir(name), "a");
    let options = format!(
        r#"{{ "tls": {{ "cert": {cert:?}, "key": {key:?}, "http3": true }}, "limits": {limits},
            "shutdown": {{ "signals": false, "timeout": {timeout} }} }}"#,
    );
    (serve_http3(app, &options).await, der)
}

#[tokio::test]
async fn https_with_http2_http1_and_http3_on_one_port() {
    let dir = tempdir("both");
    let (cert, key, der) = certificate(&dir, "a");
    let options = format!(
        r#"{{ "tls": {{ "cert": {:?}, "key": {:?}, "http3": true }}, "shutdown": {{ "signals": false }} }}"#,
        cert.to_str().unwrap(),
        key.to_str().unwrap()
    );
    let running = serve_http3(echo(), &options).await;
    let port = running.addr.port();
    assert!(running.url().starts_with("https://"));

    let (status, alt, body, chosen) = over_tls(port, &der, b"h2").await;
    assert_eq!((status, chosen.as_slice()), (200, b"h2".as_slice()));
    assert_eq!(body, format!("https://localhost:{port}/hello?x=1"));
    assert_eq!(alt, format!("h3=\":{port}\"; ma=86400"));

    // HTTP/1.1's request line has no scheme: the app still sees `https`.
    let (status, _, body, chosen) = over_tls(port, &der, b"http/1.1").await;
    assert_eq!((status, chosen.as_slice()), (200, b"http/1.1".as_slice()));
    assert_eq!(body, format!("https://localhost:{port}/hello?x=1"));

    // HTTP/3 over QUIC, on the same port.
    let (_endpoint, mut send) = http3_client(port, &der).await;
    let mut stream = send
        .send_request(http::Request::get(format!("https://localhost:{port}/hello?x=1")).body(()).unwrap())
        .await
        .unwrap();
    stream.finish().await.unwrap();
    let res = stream.recv_response().await.unwrap();
    assert_eq!(res.status(), 200);
    let mut body = Vec::new();
    while let Some(mut chunk) = stream.recv_data().await.unwrap() {
        body.extend_from_slice(&chunk.copy_to_bytes(chunk.remaining()));
    }
    assert_eq!(String::from_utf8(body).unwrap(), format!("https://localhost:{port}/hello?x=1"));
    running.stop().await;
}

#[tokio::test]
async fn stopping_drains_an_accepted_http3_response() {
    let dir = tempdir("h3-drain");
    let (cert, key, der) = certificate(&dir, "a");
    let options = format!(
        r#"{{ "tls": {{ "cert": {:?}, "key": {:?}, "http3": true }}, "shutdown": {{ "signals": false }} }}"#,
        cert.to_str().unwrap(),
        key.to_str().unwrap()
    );
    let entered = Arc::new(tokio::sync::Notify::new());
    let release = Arc::new(tokio::sync::Notify::new());
    let (start, wait) = (entered.clone(), release.clone());
    let app = FetchFn(move |_: Request, _: Arc<dyn Platform>| {
        let wait = wait.clone();
        start.notify_one();
        async move {
            wait.notified().await;
            fyrqo::text("final".repeat(8192), 200)
        }
    });
    let running = serve_http3(Arc::new(app), &options).await;
    let port = running.addr.port();
    let (peer, mut send) = http3_client(port, &der).await;
    let mut stream = send
        .send_request(http::Request::get(format!("https://localhost:{port}/pending")).body(()).unwrap())
        .await
        .unwrap();
    stream.finish().await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        entered.notified().await;
        let server = running.server.clone();
        let stopped = tokio::spawn(running.stop());
        while !server.draining() {
            tokio::task::yield_now().await;
        }
        release.notify_one();
        let response = stream.recv_response().await.unwrap();
        // Over HTTP/1.1 it says `Connection: close` now. A client refuses an HTTP/3 answer with that.
        assert_eq!((response.status().as_u16(), response.headers().get("connection")), (200, None));
        let mut body = Vec::new();
        while let Some(mut chunk) = stream.recv_data().await.unwrap() {
            body.extend_from_slice(&chunk.copy_to_bytes(chunk.remaining()));
        }
        assert_eq!(body, b"final".repeat(8192));
        peer.close(0u32.into(), b"read");
        stopped.await.unwrap();
    })
    .await
    .unwrap();
}

/// The port of a slow line to the server on `port`: a datagram of the server takes a millisecond or two.
async fn slow_line(port: u16) -> u16 {
    let near = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let far = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    far.connect(("127.0.0.1", port)).await.unwrap();
    let line = near.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut up, mut down) = ([0; 2048], [0; 2048]);
        let mut client = None;
        loop {
            tokio::select! {
                Ok((size, from)) = near.recv_from(&mut up) => {
                    client = Some(from);
                    let _ = far.send(&up[..size]).await;
                }
                Ok(size) = far.recv(&mut down) => {
                    tokio::time::sleep(std::time::Duration::from_millis(1)).await;
                    let _ = near.send_to(&down[..size], client.unwrap()).await;
                }
                else => return,
            }
        }
    });
    line
}

/// The handler is done and QUIC has all of the answer, but the line is slow: most of it still waits on the server when
/// that stops.
#[tokio::test]
async fn a_stop_waits_for_an_http3_answer_that_is_still_on_its_way() {
    const LARGE: usize = 1_000_000;
    let app = FetchFn(|_: Request, _: Arc<dyn Platform>| async { fyrqo::text("x".repeat(LARGE), 200) });
    let (running, der) = http3_server_that_stops("h3-tail", Arc::new(app), "{}", 120_000).await;
    let (peer, mut http) = http3_client(slow_line(running.addr.port()).await, &der).await;
    let mut stream = http.send_request(http::Request::get("https://localhost/").body(()).unwrap()).await.unwrap();
    stream.finish().await.unwrap();
    assert_eq!(stream.recv_response().await.unwrap().status(), 200);
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    let stopped = tokio::spawn(running.stop());
    let mut got = 0;
    while let Some(chunk) = stream.recv_data().await.expect("the server left in the middle of its answer") {
        got += chunk.remaining();
    }
    assert_eq!(got, LARGE);
    // The client says nothing more and keeps its connection: the stop does not wait for that until its deadline.
    let ended = tokio::time::timeout(std::time::Duration::from_secs(60), stopped).await;
    ended.expect("the stop still waits for a client that has everything").unwrap();
    drop(peer);
}

/// A server that can't wait any longer says so to each client. Its process ends then, and over UDP no system tells them.
#[tokio::test]
async fn a_stop_at_its_deadline_tells_its_http3_clients() {
    let (listens, server) = tokio::sync::oneshot::channel();
    let (stop, asked) = tokio::sync::oneshot::channel::<()>();
    let entered = Arc::new(tokio::sync::Notify::new());
    let start = entered.clone();
    // Like a process: nothing of it runs any more once its stop is over.
    let process = std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread().event_interval(1).enable_all().build().unwrap();
        runtime.block_on(async {
            let app = FetchFn(move |_: Request, _: Arc<dyn Platform>| {
                start.notify_one();
                std::future::pending()
            });
            let (running, der) = http3_server_that_stops("h3-deadline", Arc::new(app), "{}", 300).await;
            listens.send((running.addr.port(), der)).unwrap();
            asked.await.unwrap();
            running.stop().await;
        });
    });
    let (port, der) = server.await.unwrap();
    let mut clients = Vec::new();
    for _ in 0..20 {
        let (endpoint, conn) = quic(port, &der).await;
        let (mut driver, mut http) = h3::client::new(h3_quinn::Connection::new(conn.clone())).await.unwrap();
        tokio::spawn(async move { driver.wait_idle().await });
        let mut stream = http.send_request(http::Request::get("https://localhost/").body(()).unwrap()).await.unwrap();
        stream.finish().await.unwrap();
        entered.notified().await;
        clients.push((endpoint, conn, http, stream));
    }
    stop.send(()).unwrap();
    for (_, conn, ..) in &clients {
        let told = tokio::time::timeout(std::time::Duration::from_secs(5), conn.closed()).await;
        assert!(matches!(told, Ok(quinn::ConnectionError::ApplicationClosed(_))), "{told:?}");
    }
    process.join().unwrap();
}

/// `limits.connections` counts them with the others: an idle one makes room, and a refused one hears it over HTTP/3.
#[tokio::test]
async fn an_http3_connection_counts_for_the_limit() {
    let app = FetchFn(|request: Request, _: Arc<dyn Platform>| async move {
        if request.uri().path() == "/held" {
            std::future::pending::<()>().await;
        }
        fyrqo::text("done", 200)
    });
    let (running, der) = http3_server("h3-limit", Arc::new(app), r#"{ "connections": 1 }"#).await;
    let port = running.addr.port();
    let client = async || {
        let (endpoint, conn) = quic(port, &der).await;
        let (mut driver, http) = h3::client::new(h3_quinn::Connection::new(conn.clone())).await.unwrap();
        tokio::spawn(async move { driver.wait_idle().await });
        (endpoint, conn, http)
    };
    let get = |path: &str| http::Request::get(format!("https://localhost{path}")).body(()).unwrap();
    let ends = async |conn: &quinn::Connection| {
        tokio::time::timeout(std::time::Duration::from_secs(5), conn.closed()).await.expect("it stays open");
    };
    let (_a, first, mut http) = client().await;
    let mut stream = http.send_request(get("/")).await.unwrap();
    stream.finish().await.unwrap();
    assert_eq!(stream.recv_response().await.unwrap().status(), 200);
    let (_b, second, mut held) = client().await;
    let mut stream = held.send_request(get("/held")).await.unwrap();
    stream.finish().await.unwrap();
    ends(&first).await;
    let (_c, third, mut http) = client().await;
    let mut stream = http.send_request(get("/")).await.unwrap();
    stream.finish().await.unwrap();
    assert_eq!(stream.recv_response().await.unwrap().status(), 503);
    ends(&third).await;
    assert!(second.close_reason().is_none());
}

/// QUIC has all of the answer and the handler is done, but most of it is still on its way over a slow line.
#[tokio::test]
async fn an_http3_answer_on_its_way_keeps_its_connection_busy() {
    const LARGE: usize = 1_000_000;
    let app = FetchFn(|_: Request, _: Arc<dyn Platform>| async { fyrqo::text("x".repeat(LARGE), 200) });
    let (running, der) = http3_server("h3-busy", Arc::new(app), r#"{ "connections": 1 }"#).await;
    let (_endpoint, mut http) = http3_client(slow_line(running.addr.port()).await, &der).await;
    let mut stream = http.send_request(http::Request::get("https://localhost/").body(()).unwrap()).await.unwrap();
    stream.finish().await.unwrap();
    assert_eq!(stream.recv_response().await.unwrap().status(), 200);
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    let mut others = Vec::new();
    for _ in 0..80 {
        others.push(tokio::net::TcpStream::connect(running.addr).await.unwrap());
    }
    let mut got = 0;
    while let Some(chunk) = stream.recv_data().await.expect("cut off in the middle of its answer") {
        got += chunk.remaining();
    }
    assert_eq!(got, LARGE);
}

/// RFC 9114, section 4.2: an answer has none of the fields that speak of an HTTP/1.1 connection. This one does there.
#[tokio::test]
async fn an_http3_answer_has_no_fields_of_an_http1_connection() {
    let (running, der) = http3_server("h3-fields", echo(), r#"{ "bodyBytes": 10 }"#).await;
    let port = running.addr.port();
    let (_endpoint, mut http) = http3_client(port, &der).await;
    let large = http::Request::post("https://localhost/").header("content-length", "11").body(()).unwrap();
    let response = http.send_request(large).await.unwrap().recv_response().await.unwrap();
    assert_eq!((response.status().as_u16(), response.headers().get("connection")), (413, None));
    running.stop().await;
}

#[tokio::test]
async fn http3_headers_that_never_end_are_given_up_after_the_headers_timeout() {
    let (running, der) = http3_server("h3-slow", echo(), r#"{ "headersTimeout": 400 }"#).await;
    let (_endpoint, conn) = quic(running.addr.port(), &der).await;
    let started = std::time::Instant::now();
    let mut unfinished = Vec::new();
    for _ in 0..20 {
        let (mut send, recv) = conn.open_bi().await.unwrap();
        // A HEADERS frame of 1,000 bytes, and the first two of them.
        send.write_all(&[0x01, 0x43, 0xe8, 0, 0]).await.unwrap();
        unfinished.push((send, recv));
    }
    for (send, mut recv) in unfinished {
        let ended = tokio::time::timeout(std::time::Duration::from_secs(5), recv.read_to_end(1024)).await;
        assert_eq!(ended.expect("the server still waits for these headers").unwrap(), b"");
        // It reads no more of them either.
        assert!(send.stopped().await.unwrap().is_some());
    }
    assert!(started.elapsed() >= std::time::Duration::from_millis(400));
    // The connection goes on with its other requests.
    let (mut driver, mut http) = h3::client::new(h3_quinn::Connection::new(conn)).await.unwrap();
    tokio::spawn(async move { driver.wait_idle().await });
    let mut stream = http.send_request(http::Request::get("https://localhost/after").body(()).unwrap()).await.unwrap();
    stream.finish().await.unwrap();
    assert_eq!(stream.recv_response().await.unwrap().status(), 200);
    running.stop().await;
}

#[tokio::test]
async fn http3_headers_have_a_size_limit() {
    let (running, der) = http3_server("h3-large", echo(), "{}").await;
    let (_endpoint, conn) = quic(running.addr.port(), &der).await;
    // Nobody reads the server's settings on this side yet: the client does not know the limit and sends them.
    let (_driver, mut http) = h3::client::new(h3_quinn::Connection::new(conn)).await.unwrap();
    for (bytes, status) in [(40 * 1024, 200), (64 * 1024, 431)] {
        let request = http::Request::get("https://localhost/").header("x-large", "x".repeat(bytes)).body(()).unwrap();
        let mut stream = http.send_request(request).await.unwrap();
        let _ = stream.finish().await;
        assert_eq!(stream.recv_response().await.unwrap().status(), status, "{bytes} bytes");
    }
    running.stop().await;
}

/// An HTTP/3 answer that the client takes nothing of ends, and the others of the connection go on. One whose stream breaks
/// is not taken for a whole answer.
#[tokio::test]
async fn an_http3_answer_that_cannot_go_on_is_cut() {
    const LARGE: usize = 4_000_000;
    let app = FetchFn(|request: Request, _: Arc<dyn Platform>| async move {
        if request.uri().path() == "/large" {
            return fyrqo::text("x".repeat(LARGE), 200);
        }
        let half = [Ok(Bytes::from_static(b"half")), Err("the database is away".into())];
        http::Response::new(fyrqo::Body::stream(futures_util::stream::iter(half)))
    });
    let (running, der) = http3_server("h3-unread", Arc::new(app), r#"{ "requestTimeout": 500 }"#).await;
    let (_endpoint, send) = http3_client(running.addr.port(), &der).await;
    // The bytes of an answer that is read `after` so many milliseconds, and whether it came to its end.
    let take = async |path: &str, after: u64| {
        let request = http::Request::get(format!("https://localhost{path}")).body(()).unwrap();
        let mut stream = send.clone().send_request(request).await.unwrap();
        stream.finish().await.unwrap();
        let mut bytes = 0;
        if stream.recv_response().await.is_err() {
            return (bytes, false);
        }
        tokio::time::sleep(std::time::Duration::from_millis(after)).await;
        loop {
            match stream.recv_data().await {
                Ok(Some(chunk)) => bytes += chunk.remaining(),
                end => return (bytes, end.is_ok()),
            }
        }
    };
    let (unread, read, broken) = tokio::join!(take("/large", 1500), take("/large", 0), take("/broken", 0));
    assert_eq!([unread.1, read.1, broken.1], [false, true, false], "{unread:?} {read:?} {broken:?}");
    assert_eq!(read.0, LARGE);
    running.stop().await;
}

/// Over HTTP/3 as over TCP: the connection closes between the two writes of an order, both are made, and the retry
/// gets the answer.
#[tokio::test]
async fn a_lost_http3_connection_does_not_stop_a_write() {
    use fyrqo::app::{EndpointModule, handler_fn};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    let writes: Arc<[AtomicUsize; 2]> = Arc::default();
    let made = writes.clone();
    let mut module = EndpointModule { idempotent: Some(60), ..Default::default() };
    module.handlers.insert(
        "POST".into(),
        handler_fn(move |_| {
            let made = made.clone();
            async move {
                made[0].fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(300)).await;
                made[1].fetch_add(1, Ordering::SeqCst);
                Ok(fyrqo::text("ordered", 200))
            }
        }),
    );
    let mut route = fyrqo::Route::new("/order");
    route.endpoint = Some(module);
    let app = fyrqo::App::builder().route(route).build().unwrap();
    let (running, der) = http3_server("h3-lost", Arc::new(app), "{}").await;
    let port = running.addr.port();
    let order = || {
        let request =
            http::Request::post(format!("https://localhost:{port}/order")).header("idempotency-key", "order-1");
        request.header("origin", format!("https://localhost:{port}")).body(()).unwrap()
    };
    let (peer, mut send) = http3_client(port, &der).await;
    let mut stream = send.send_request(order()).await.unwrap();
    stream.finish().await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    peer.close(0u32.into(), b"gone");
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert_eq!([&writes[0], &writes[1]].map(|n| n.load(Ordering::SeqCst)), [1, 1]);
    let (_peer, mut send) = http3_client(port, &der).await;
    let mut stream = send.send_request(order()).await.unwrap();
    stream.finish().await.unwrap();
    let answer = stream.recv_response().await.unwrap();
    assert_eq!((answer.status().as_u16(), &answer.headers()["idempotency-replayed"]), (200, &"true".parse().unwrap()));
    assert_eq!([&writes[0], &writes[1]].map(|n| n.load(Ordering::SeqCst)), [1, 1]);
    running.stop().await;
}

#[test]
fn a_renewed_certificate_is_used_without_a_restart() {
    use fyrqo_server::tls::Certs;
    use std::path::Path;
    let dir = tempdir("renew");
    let (cert, key, old) = certificate(&dir, "live");
    let (fresh_cert, fresh_key, fresh) = certificate(&dir, "next");
    let load = |cert: &Path, key: &Path| {
        let file = |path: &Path| Some(path.to_str().unwrap().to_string());
        Certs::new(fyrqo_server::spec::TlsOptions { cert: file(cert), key: file(key), ..Default::default() })
    };
    // No client could connect to a server with such a pair.
    let refused = load(&fresh_cert, &key).unwrap_err();
    assert_eq!(refused, "[fyrqo] server.tls: the certificate and the key do not belong together");
    let certs = load(&cert, &key).unwrap();
    assert_eq!(certs.current_der(), Some(old.clone()));
    let mut seconds = 0;
    // Puts a file in place of another, later than the last one, then checks.
    let mut renewed = |from: &Path, to: &Path| {
        seconds += 1;
        std::fs::copy(from, to).unwrap();
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(seconds);
        std::fs::File::options().write(true).open(to).unwrap().set_modified(later).unwrap();
        certs.refresh();
        certs.current_der()
    };
    // The certificate comes first: until its key is there, the pair in use stays.
    assert_eq!(renewed(&fresh_cert, &cert), Some(old));
    assert_eq!(renewed(&fresh_key, &key), Some(fresh.clone()));
    // A broken file keeps the certificate in use.
    std::fs::write(&fresh_cert, "not a certificate").unwrap();
    assert_eq!(renewed(&fresh_cert, &cert), Some(fresh));
}

#[tokio::test]
async fn http3_is_off_unless_asked_for() {
    let dir = tempdir("no-h3");
    let (cert, key, der) = certificate(&dir, "a");
    // The PEM itself works as well as a path.
    let options = ServeOptions::from_json(
        &serde_json::json!({
            "tls": { "cert": std::fs::read_to_string(&cert).unwrap(), "key": std::fs::read_to_string(&key).unwrap() },
            "shutdown": { "signals": false },
        })
        .to_string(),
    )
    .unwrap();
    let running = fyrqo_server::serve(echo(), options, local()).await.unwrap();
    let (status, alt, _, _) = over_tls(running.addr.port(), &der, b"h2").await;
    assert_eq!((status, alt.as_str()), (200, ""));
    running.stop().await;
}

/// (cert PEM, key PEM) of a self-signed certificate kept in `dir`.
fn kept(dir: &std::path::Path) -> (String, String) {
    (std::fs::read_to_string(dir.join("cert.pem")).unwrap(), std::fs::read_to_string(dir.join("key.pem")).unwrap())
}

#[test]
fn a_self_signed_certificate_is_kept_and_renewed() {
    use fyrqo_server::tls::self_signed_files;
    let dir = tempdir("self-signed").join("tls");
    let names: Vec<String> = ["localhost", "127.0.0.1", "::1", "app.example"].map(String::from).to_vec();
    let (cert, key, made) = self_signed_files(&dir, &names, 90).unwrap();
    assert!(made);
    assert_eq!(kept(&dir), (cert.clone(), key));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |f: &str| std::fs::metadata(dir.join(f)).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode("key.pem"), 0o600);
        assert_eq!(mode("cert.pem"), 0o644);
    }
    let der = CertificateDer::from_pem_slice(cert.as_bytes()).unwrap();
    let (not_after, covered) = fyrqo_server::x509::certificate_facts(&der).unwrap();
    assert_eq!(covered, names);
    let in_days = |days: u64| {
        let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as f64;
        fyrqo::js::iso_string(ms + (days * 86_400_000) as f64)
    };
    assert!(not_after > in_days(89) && not_after <= in_days(91), "a self-signed certificate is valid for 90 days");
    // A restart with the same names: the same certificate.
    let (again, _, made) = self_signed_files(&dir, &names, 90).unwrap();
    assert!(!made);
    assert_eq!(again, cert);
    // Another name: a new one.
    let more: Vec<String> = names.iter().cloned().chain(["other.example".to_string()]).collect();
    let (renamed, _, made) = self_signed_files(&dir, &more, 90).unwrap();
    assert!(made);
    assert_ne!(renamed, cert);
    // The key of another certificate beside it: a new pair.
    std::fs::write(dir.join("key.pem"), rcgen::KeyPair::generate().unwrap().serialize_pem()).unwrap();
    assert!(self_signed_files(&dir, &more, 90).unwrap().2);
    assert!(!self_signed_files(&dir, &more, 90).unwrap().2);
    // Expired: a new one. (One made to expire at once, as a kept one would.)
    let mut params = rcgen::CertificateParams::new(more.clone()).unwrap();
    params.not_after = rcgen::date_time_ymd(2020, 1, 1);
    let old_key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
    std::fs::write(dir.join("cert.pem"), params.self_signed(&old_key).unwrap().pem()).unwrap();
    std::fs::write(dir.join("key.pem"), old_key.serialize_pem()).unwrap();
    let (renewed, _, made) = self_signed_files(&dir, &more, 90).unwrap();
    assert!(made);
    assert_eq!(kept(&dir).0, renewed);
}

#[tokio::test]
async fn tls_true_serves_a_self_signed_certificate_for_the_listen_addresses() {
    let work = tempdir("tls-true");
    let options = ServeOptions::from_json(
        &serde_json::json!({
            "tls": true,
            "listen": ["127.0.0.1:0"],
            "env": { "FYRQO_WORK_DIR": work.to_str().unwrap() },
            "shutdown": { "signals": false },
        })
        .to_string(),
    )
    .unwrap();
    let running = fyrqo_server::serve(echo(), options, Vec::new()).await.unwrap();
    let (cert, _) = kept(&work.join("tls"));
    let der = CertificateDer::from_pem_slice(cert.as_bytes()).unwrap();
    let (status, _, body, _) = over_tls(running.addr.port(), &der, b"h2").await;
    assert_eq!(status, 200);
    assert!(body.starts_with("https://"), "{body}");
    running.stop().await;
    // A restart keeps it.
    let options = ServeOptions::from_json(
        &serde_json::json!({
            "tls": {},
            "listen": ["127.0.0.1:0"],
            "env": { "FYRQO_WORK_DIR": work.to_str().unwrap() },
            "shutdown": { "signals": false },
        })
        .to_string(),
    )
    .unwrap();
    let running = fyrqo_server::serve(echo(), options, Vec::new()).await.unwrap();
    assert_eq!(kept(&work.join("tls")).0, cert);
    running.stop().await;
}

/// A CA, and certificates it signs: (CA PEM, the issuer).
fn authority(name: &str) -> (String, rcgen::Issuer<'static, rcgen::KeyPair>) {
    let mut params = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
    params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    params.distinguished_name.push(rcgen::DnType::CommonName, name);
    params.key_usages = vec![rcgen::KeyUsagePurpose::KeyCertSign, rcgen::KeyUsagePurpose::DigitalSignature];
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
    let pem = params.self_signed(&key).unwrap().pem();
    (pem, rcgen::Issuer::new(params, key))
}

/// A client certificate `issuer` signs: (chain, key).
fn client_certificate(
    issuer: &rcgen::Issuer<'static, rcgen::KeyPair>,
    cn: &str,
) -> (Vec<CertificateDer<'static>>, rustls::pki_types::PrivateKeyDer<'static>) {
    let mut params = rcgen::CertificateParams::new(vec!["client.example".to_string()]).unwrap();
    params.distinguished_name.push(rcgen::DnType::CommonName, cn);
    params.extended_key_usages = vec![rcgen::ExtendedKeyUsagePurpose::ClientAuth];
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
    let cert = params.signed_by(&key, issuer).unwrap();
    let key = rustls::pki_types::PrivateKeyDer::try_from(key.serialize_der()).unwrap();
    (vec![cert.der().clone()], key)
}

/// The app answers with `ctx.tls.peer`'s subject and names, or `none`.
fn peer_echo() -> Arc<dyn fyrqo_server::Fetch> {
    Arc::new(FetchFn(|_req: Request, p: Arc<dyn Platform>| {
        let text = p.tls_peer().map_or_else(|| "none".to_string(), |peer| format!("{} {:?}", peer.subject, peer.sans));
        std::future::ready(fyrqo::text(text, 200))
    }))
}

/// One HTTP/1.1 request with this client certificate (or none): the answer, or `None` when the server refused.
async fn with_certificate(
    port: u16,
    trusted: &CertificateDer<'static>,
    identity: Option<(Vec<CertificateDer<'static>>, rustls::pki_types::PrivateKeyDer<'static>)>,
) -> Option<(u16, String)> {
    let mut roots = rustls::RootCertStore::empty();
    roots.add(trusted.clone()).unwrap();
    let builder = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots);
    let mut config = match identity {
        Some((chain, key)) => builder.with_client_auth_cert(chain, key).unwrap(),
        None => builder.with_no_client_auth(),
    };
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    let tcp = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
    let tls = connector.connect(ServerName::try_from("localhost").unwrap(), tcp).await.ok()?;
    let (mut send, conn) = hyper::client::conn::http1::handshake(TokioIo::new(tls)).await.ok()?;
    tokio::spawn(conn);
    let req = http::Request::get("/").header("host", "localhost").body(Empty::<Bytes>::new()).unwrap();
    // TLS 1.3: the server's refusal of a certificate arrives after the client's handshake, at the first read.
    let res = send.send_request(req).await.ok()?;
    let status = res.status().as_u16();
    let body = res.into_body().collect().await.ok()?.to_bytes();
    Some((status, String::from_utf8_lossy(&body).into_owned()))
}

async fn mtls_server(
    app: Arc<dyn fyrqo_server::Fetch>,
    dir: &std::path::Path,
    ca: &str,
    mode: &str,
) -> (fyrqo_server::Running, CertificateDer<'static>) {
    let (cert, key, der) = certificate(dir, mode);
    let options = ServeOptions::from_json(
        &serde_json::json!({
            "tls": { "cert": cert, "key": key, "clientCa": ca, "clientCert": mode },
            "shutdown": { "signals": false },
        })
        .to_string(),
    )
    .unwrap();
    (fyrqo_server::serve(app, options, local()).await.unwrap(), der)
}

#[tokio::test]
async fn mutual_tls_require() {
    let dir = tempdir("mtls-require");
    let (ca, issuer) = authority("Test CA");
    let (_, stranger) = authority("Other CA");
    // `clientCa` as a file here; the PEM text works as well (`request` below).
    std::fs::write(dir.join("ca.pem"), &ca).unwrap();
    let (running, der) = mtls_server(peer_echo(), &dir, dir.join("ca.pem").to_str().unwrap(), "require").await;
    let port = running.addr.port();
    let answer = with_certificate(port, &der, Some(client_certificate(&issuer, "client one"))).await;
    assert_eq!(answer, Some((200, "CN=client one [\"DNS:client.example\"]".into())));
    assert_eq!(with_certificate(port, &der, None).await, None);
    assert_eq!(with_certificate(port, &der, Some(client_certificate(&stranger, "x"))).await, None);
    running.stop().await;
}

#[tokio::test]
async fn mutual_tls_request() {
    let dir = tempdir("mtls-request");
    let (ca, issuer) = authority("Test CA");
    let (_, stranger) = authority("Other CA");
    let (running, der) = mtls_server(peer_echo(), &dir, &ca, "request").await;
    let port = running.addr.port();
    let answer = with_certificate(port, &der, Some(client_certificate(&issuer, "client one"))).await;
    assert_eq!(answer, Some((200, "CN=client one [\"DNS:client.example\"]".into())));
    // Without one, or with one `clientCa` didn't sign: through, with no peer.
    assert_eq!(with_certificate(port, &der, None).await, Some((200, "none".into())));
    assert_eq!(
        with_certificate(port, &der, Some(client_certificate(&stranger, "x"))).await,
        Some((200, "none".into()))
    );
    running.stop().await;
}

/// The client certificate's subject, as a Rust function called from TypeScript sees it.
#[fyrqo::export]
pub fn subject(ctx: &fyrqo::Ctx) -> String {
    ctx.platform.tls_peer().map_or_else(|| "none".into(), |peer| peer.subject.clone())
}

#[tokio::test]
async fn requests_at_the_same_time_each_keep_their_own_client_certificate() {
    let dir = tempdir("mtls-overlap");
    let (ca, issuer) = authority("Test CA");
    // Each answers only once the other has arrived.
    let both = Arc::new(tokio::sync::Barrier::new(2));
    let app = fyrqo::App::builder()
        .api(fyrqo::Method::GET, "/", move |_ctx| {
            let both = both.clone();
            async move {
                let before = __fyrqo_export_subject(Vec::new()).await.unwrap();
                both.wait().await;
                let after = __fyrqo_export_subject(Vec::new()).await.unwrap();
                Ok(fyrqo::text(format!("{before} {after}"), 200))
            }
        })
        .build()
        .unwrap();
    let (running, der) = mtls_server(Arc::new(app), &dir, &ca, "require").await;
    let port = running.addr.port();
    let ask = |cn| with_certificate(port, &der, Some(client_certificate(&issuer, cn)));
    let (one, two) = tokio::join!(ask("one"), ask("two"));
    assert_eq!(one, Some((200, r#""CN=one" "CN=one""#.into())));
    assert_eq!(two, Some((200, r#""CN=two" "CN=two""#.into())));
    running.stop().await;
}

fn tempdir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("fyrqo-tls-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn local() -> Vec<String> {
    ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec()
}

#[test]
fn an_unreadable_cert_or_key_never_puts_its_value_in_the_error() {
    // An Ed25519 private key in base64, without its PEM header: as short as a path.
    let bare = "MC4CAQAwBQYDK2VwBCIEIBu0jfK0qM8rIc3uQ0vKpbSIzwh4ef/A5sGNbrBpN+8x";
    let tls = fyrqo_server::spec::TlsOptions { cert: Some(bare.into()), key: Some(bare.into()), ..Default::default() };
    let error = fyrqo_server::tls::Certs::new(tls).err().unwrap_or_default();
    assert!(error.contains("server.tls.cert: can't read the file it names"), "the error names the option");
    assert!(!error.contains(bare), "the error never repeats the value");
}

#[test]
fn alt_svc_max_age_sets_how_long_http3_is_announced() {
    use fyrqo_server::spec::TlsOptions;
    assert_eq!(fyrqo_server::tls::alt_svc(443, &TlsOptions::default()), "h3=\":443\"; ma=86400");
    let tls = TlsOptions { alt_svc_max_age: Some(3600), ..Default::default() };
    assert_eq!(fyrqo_server::tls::alt_svc(8443, &tls), "h3=\":8443\"; ma=3600");
}
