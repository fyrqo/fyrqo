//! Listening (RFC 0031 §4): `server.listen`'s addresses (IPv4, IPv6, a Unix socket), the admin listener, and the
//! PROXY protocol, on real sockets; and the address, PROXY and certificate readings both runtimes share
//! (`crates/fyrqo/tests/fixtures/`).

use bytes::Bytes;
use fyrqo::{Platform, Request};
use fyrqo_server::listen::{Address, Inputs, addresses, certificate_names, parse_address};
use fyrqo_server::proxy_protocol::{Header, parse};
use fyrqo_server::{FetchFn, ServeOptions};
use http_body_util::{BodyExt, Empty};
use hyper_util::rt::TokioIo;
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};

fn fixture(name: &str) -> serde_json::Value {
    let path = format!("{}/../fyrqo/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// The app answers with the client address it was given.
fn whoami() -> Arc<dyn fyrqo_server::Fetch> {
    Arc::new(FetchFn(|_req: Request, p: Arc<dyn Platform>| {
        std::future::ready(fyrqo::text(p.client_address().unwrap_or_else(|| "none".into()), 200))
    }))
}

/// One HTTP/1.1 GET over `io`: (status, body).
async fn get<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(io: S, path: &str) -> Option<(u16, String)> {
    let (mut send, conn) = hyper::client::conn::http1::handshake(TokioIo::new(io)).await.ok()?;
    tokio::spawn(conn);
    let req = http::Request::get(path).header("host", "localhost").body(Empty::<Bytes>::new()).unwrap();
    let res = send.send_request(req).await.ok()?;
    let status = res.status().as_u16();
    let body = res.into_body().collect().await.ok()?.to_bytes();
    Some((status, String::from_utf8_lossy(&body).into_owned()))
}

async fn tcp_get(addr: &str, path: &str) -> Option<(u16, String)> {
    get(tokio::net::TcpStream::connect(addr).await.ok()?, path).await
}

fn options(json: serde_json::Value) -> ServeOptions {
    let mut j = json;
    j["shutdown"] = serde_json::json!({ "signals": false });
    ServeOptions::from_json(&j.to_string()).unwrap()
}

/// Whether this host can listen on IPv6 loopback (some containers can't).
fn has_ipv6() -> bool {
    std::net::TcpListener::bind("[::1]:0").is_ok()
}

#[test]
fn addresses_read_as_the_fixture_says() {
    let f = fixture("listen-addresses.json");
    for case in f["parse"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        let got = parse_address(text);
        match &case["address"] {
            serde_json::Value::Null => {
                let e = got.expect_err(text);
                assert!(e.contains(&format!("\"{text}\"")), "{text}: {e}");
            }
            want => {
                let a = got.unwrap_or_else(|e| panic!("{text}: {e}"));
                let expected = match want["kind"].as_str().unwrap() {
                    "unix" => Address::Unix(want["path"].as_str().unwrap().into()),
                    _ => Address::Tcp {
                        host: want["host"].as_str().unwrap().into(),
                        port: u16::try_from(want["port"].as_u64().unwrap()).unwrap(),
                        v6_only: false,
                    },
                };
                assert_eq!(a, expected, "{text}");
            }
        }
    }
    for case in f["precedence"].as_array().unwrap() {
        let i = &case["inputs"];
        let listen: Option<Vec<String>> =
            i["listen"].as_array().map(|l| l.iter().map(|v| v.as_str().unwrap().to_string()).collect());
        let port = |k: &str| i[k].as_u64().map(|p| u16::try_from(p).unwrap());
        let (list, notes) = addresses(&Inputs {
            deploy_port: port("deployPort"),
            deploy_host: i["deployHost"].as_str().map(String::from),
            listen: listen.as_deref(),
            port: port("port"),
            host: i["host"].as_str(),
        })
        .unwrap();
        let name = case["name"].as_str().unwrap();
        let texts: Vec<String> = list.iter().map(ToString::to_string).collect();
        let want: Vec<String> =
            case["addresses"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        assert_eq!(texts, want, "{name}");
        let v6: Vec<bool> = list.iter().map(|a| matches!(a, Address::Tcp { v6_only: true, .. })).collect();
        let want_v6: Vec<bool> = case["v6Only"].as_array().unwrap().iter().map(|v| v.as_bool().unwrap()).collect();
        assert_eq!(v6, want_v6, "{name}");
        assert_eq!(notes.len() as u64, case["notes"].as_u64().unwrap(), "{name}");
    }
    for case in f["names"].as_array().unwrap() {
        let list: Vec<Address> =
            case["addresses"].as_array().unwrap().iter().map(|v| parse_address(v.as_str().unwrap()).unwrap()).collect();
        let want: Vec<String> =
            case["names"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        assert_eq!(certificate_names(&list), want);
    }
}

fn bytes_of(case: &serde_json::Value) -> Vec<u8> {
    match case["text"].as_str() {
        Some(text) => text.chars().map(|c| u8::try_from(u32::from(c)).unwrap()).collect(),
        None => {
            let hex = case["hex"].as_str().unwrap();
            (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect()
        }
    }
}

#[test]
fn proxy_headers_read_as_the_fixture_says() {
    for case in fixture("proxy-protocol.json")["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let got = parse(&bytes_of(case));
        let want = &case["expect"];
        match want["state"].as_str().unwrap() {
            "incomplete" => assert_eq!(got, Header::Incomplete, "{name}"),
            "invalid" => assert!(matches!(got, Header::Invalid(_)), "{name}: {got:?}"),
            _ => {
                let source = want["source"]
                    .as_array()
                    .map(|s| (s[0].as_str().unwrap().to_string(), u16::try_from(s[1].as_u64().unwrap()).unwrap()));
                let length = usize::try_from(want["length"].as_u64().unwrap()).unwrap();
                assert_eq!(got, Header::Done { length, source }, "{name}");
            }
        }
    }
}

/// A small, seeded generator: the same bytes on every run, so a failure can be found again.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn byte(&mut self) -> u8 {
        self.next().to_le_bytes()[0]
    }
}

#[test]
fn the_proxy_parser_takes_any_bytes() {
    let valid: Vec<Vec<u8>> = fixture("proxy-protocol.json")["cases"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["expect"]["state"] == "done")
        .map(bytes_of)
        .collect();
    let mut rng = Rng(0x5eed_f00d);
    for round in 0..20_000 {
        let mut bytes = valid[round % valid.len()].clone();
        // Flip, cut or grow: the parser answers without panicking, and never claims more bytes than it was given.
        match rng.next() % 4 {
            0 => {
                let i = usize::try_from(rng.next() % bytes.len() as u64).unwrap();
                bytes[i] = rng.byte();
            }
            1 => bytes.truncate(usize::try_from(rng.next() % (bytes.len() as u64 + 1)).unwrap()),
            2 => bytes.extend((0..rng.next() % 64).map(|_| rng.byte())),
            _ => bytes = (0..rng.next() % 300).map(|_| rng.byte()).collect(),
        }
        if let Header::Done { length, .. } = parse(&bytes) {
            assert!(length <= bytes.len(), "{bytes:?}");
        }
    }
    // Every prefix of a whole header is incomplete; bytes after it don't change what it says.
    for bytes in &valid {
        let Header::Done { length, source } = parse(bytes) else { panic!() };
        for cut in 0..length {
            assert_eq!(parse(&bytes[..cut]), Header::Incomplete, "{bytes:?} at {cut}");
        }
        let mut more = bytes[..length].to_vec();
        more.extend_from_slice(b"\x16\x03\x01GET / HTTP/1.1\r\n");
        assert_eq!(parse(&more), Header::Done { length, source });
    }
}

#[test]
fn client_certificates_read_as_the_fixture_says() {
    for case in fixture("x509-peers.json")["cases"].as_array().unwrap() {
        let pem = case["pem"].as_str().unwrap();
        let b64: String = pem.lines().filter(|l| !l.starts_with("-----")).collect();
        let der = base64_decode(&b64);
        let peer = fyrqo_server::x509::peer_of(&der).unwrap();
        let want = &case["peer"];
        assert_eq!(serde_json::to_value(&peer).unwrap(), *want, "{}", case["name"]);
    }
}

fn base64_decode(text: &str) -> Vec<u8> {
    let value = |c: u8| match c {
        b'A'..=b'Z' => c - b'A',
        b'a'..=b'z' => c - b'a' + 26,
        b'0'..=b'9' => c - b'0' + 52,
        b'+' => 62,
        _ => 63,
    };
    let clean: Vec<u8> = text.bytes().filter(|&c| c != b'=').map(value).collect();
    clean
        .chunks(4)
        .flat_map(|c| {
            let n = c.iter().enumerate().fold(0u32, |n, (i, &v)| n | (u32::from(v) << (18 - 6 * i)));
            let b = n.to_be_bytes();
            b[1..c.len()].to_vec()
        })
        .collect()
}

#[tokio::test]
async fn ipv4_and_ipv6_addresses_at_once() {
    if !has_ipv6() {
        eprintln!("skipped: no IPv6 loopback here");
        return;
    }
    let running =
        fyrqo_server::serve(whoami(), options(serde_json::json!({ "listen": ["127.0.0.1:0", "[::1]:0"] })), Vec::new())
            .await
            .unwrap();
    assert_eq!(running.addresses.len(), 2);
    assert!(running.addresses[0].starts_with("127.0.0.1:"), "{:?}", running.addresses);
    assert!(running.addresses[1].starts_with("[::1]:"), "{:?}", running.addresses);
    assert_eq!(tcp_get(&running.addresses[0], "/").await, Some((200, "127.0.0.1".into())));
    assert_eq!(tcp_get(&running.addresses[1], "/").await, Some((200, "::1".into())));
    running.stop().await;
}

#[tokio::test]
async fn ipv4_and_ipv6_wildcards_on_one_port() {
    if !has_ipv6() {
        eprintln!("skipped: no IPv6 loopback here");
        return;
    }
    // Another program can take the port between the look and the start: then the next one.
    let mut started = None;
    for _ in 0..20 {
        let port = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let listen = options(serde_json::json!({ "listen": [format!("0.0.0.0:{port}"), format!("[::]:{port}")] }));
        match fyrqo_server::serve(whoami(), listen, Vec::new()).await {
            Ok(running) => {
                started = Some((running, port));
                break;
            }
            Err(e) => assert!(e.to_string().contains("in use"), "{e}"),
        }
    }
    let (running, port) = started.expect("a port that both families have free");
    assert_eq!(tcp_get(&format!("127.0.0.1:{port}"), "/").await, Some((200, "127.0.0.1".into())));
    assert_eq!(tcp_get(&format!("[::1]:{port}"), "/").await, Some((200, "::1".into())));
    running.stop().await;
}

#[cfg(unix)]
#[tokio::test]
async fn a_unix_socket() {
    let path = std::env::temp_dir().join(format!("fyrqo-listen-{}.sock", std::process::id()));
    // A socket file left by a server that did not stop cleanly is replaced.
    drop(std::os::unix::net::UnixListener::bind(&path).unwrap());
    let address = format!("unix:{}", path.display());
    let running =
        fyrqo_server::serve(whoami(), options(serde_json::json!({ "listen": [address.clone()] })), Vec::new())
            .await
            .unwrap();
    assert_eq!(running.addresses, vec![address.clone()]);
    assert!(running.banner().contains("unix:"), "{}", running.banner());
    let stream = tokio::net::UnixStream::connect(&path).await.unwrap();
    // No peer address on a Unix socket.
    assert_eq!(get(stream, "/").await, Some((200, "none".into())));
    // A second server finds it taken, and the first goes on.
    let listen = || options(serde_json::json!({ "listen": [address.clone()] }));
    let e = fyrqo_server::serve(whoami(), listen(), Vec::new()).await.err().unwrap();
    assert!(e.to_string().contains(&address), "{e}");
    let stream = tokio::net::UnixStream::connect(&path).await.unwrap();
    assert_eq!(get(stream, "/").await, Some((200, "none".into())));
    running.stop().await;
    assert!(!path.exists(), "the socket file goes when the server stops");
    // The file of another server at the same path is not its own.
    let running = fyrqo_server::serve(whoami(), listen(), Vec::new()).await.unwrap();
    std::fs::remove_file(&path).unwrap();
    let other = std::os::unix::net::UnixListener::bind(&path).unwrap();
    running.stop().await;
    assert!(path.exists(), "the socket of another server stays");
    drop(other);
    std::fs::remove_file(&path).unwrap();
}

#[tokio::test]
async fn an_address_that_cannot_open_stops_the_start_naming_it() {
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = taken.local_addr().unwrap().port();
    let e = fyrqo_server::serve(
        whoami(),
        options(serde_json::json!({ "listen": ["127.0.0.1:0", format!("127.0.0.1:{port}")] })),
        Vec::new(),
    )
    .await
    .err()
    .unwrap();
    assert!(e.to_string().contains(&format!("127.0.0.1:{port}")), "{e}");
    let e = fyrqo_server::serve(whoami(), options(serde_json::json!({ "listen": ["::1:80"] })), Vec::new())
        .await
        .err()
        .unwrap();
    assert!(e.to_string().contains("\"::1:80\""), "{e}");
}

#[tokio::test]
async fn deploy_flags_win_over_listen() {
    let running = fyrqo_server::serve(
        whoami(),
        options(serde_json::json!({ "listen": ["127.0.0.1:1", "127.0.0.1:2"] })),
        ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec(),
    )
    .await
    .unwrap();
    assert_eq!(running.addresses.len(), 1);
    assert_eq!(tcp_get(&running.addresses[0], "/").await.map(|r| r.0), Some(200));
    running.stop().await;
}

#[tokio::test]
async fn the_admin_listener_serves_the_internal_endpoints_alone() {
    let running = fyrqo_server::serve(
        whoami(),
        options(serde_json::json!({
            "listen": ["127.0.0.1:0"],
            "admin": { "port": 0, "host": "127.0.0.1" },
            "health": { "path": "/healthz", "readyPath": "/readyz" },
            "metrics": true,
        })),
        Vec::new(),
    )
    .await
    .unwrap();
    let public = running.addresses[0].clone();
    let admin = running.admin.unwrap().to_string();
    assert!(running.banner().contains("admin"), "{}", running.banner());
    // On the admin listener: the internal endpoints, and nothing else.
    assert_eq!(tcp_get(&admin, "/healthz").await.map(|r| r.0), Some(200));
    let mut ready = None;
    for _ in 0..50 {
        ready = tcp_get(&admin, "/readyz").await.map(|r| r.0);
        if ready == Some(200) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(ready, Some(200));
    let metrics = tcp_get(&admin, "/_fyrqo/metrics").await.unwrap();
    assert_eq!(metrics.0, 200);
    assert!(metrics.1.contains("fyrqo_"), "{}", metrics.1);
    assert_eq!(tcp_get(&admin, "/").await.map(|r| r.0), Some(404));
    // On the public address: the app has every path, the internal ones included.
    assert_eq!(tcp_get(&public, "/healthz").await, Some((200, "127.0.0.1".into())));
    assert_eq!(tcp_get(&public, "/_fyrqo/metrics").await, Some((200, "127.0.0.1".into())));
    assert_eq!(tcp_get(&public, "/").await, Some((200, "127.0.0.1".into())));
    running.stop().await;
}

/// A connection that starts with `header`, then one GET.
async fn proxied_get(addr: &str, header: &[u8]) -> Option<(u16, String)> {
    let mut stream = tokio::net::TcpStream::connect(addr).await.ok()?;
    stream.write_all(header).await.ok()?;
    get(stream, "/").await
}

#[tokio::test]
async fn the_proxy_protocol_names_the_client() {
    let running = fyrqo_server::serve(
        whoami(),
        options(serde_json::json!({
            "listen": ["127.0.0.1:0"],
            "proxyProtocol": true,
            "admin": { "port": 0, "host": "127.0.0.1" },
            "health": true,
            "limits": { "headersTimeout": 500 },
        })),
        Vec::new(),
    )
    .await
    .unwrap();
    let at = running.addresses[0].clone();
    for case in fixture("proxy-protocol.json")["cases"].as_array().unwrap() {
        let expect = &case["expect"];
        if expect["state"] != "done" {
            continue;
        }
        let bytes = bytes_of(case);
        let length = usize::try_from(expect["length"].as_u64().unwrap()).unwrap();
        // The client the header names, or the socket's peer when it names none (LOCAL, UNKNOWN, UNIX).
        let want = expect["source"].as_array().map_or("127.0.0.1", |s| s[0].as_str().unwrap()).to_string();
        assert_eq!(proxied_get(&at, &bytes[..length]).await, Some((200, want)), "{}", case["name"]);
    }
    // A connection without the header is refused: closed, not answered.
    assert_eq!(tcp_get(&at, "/").await, None);
    // One that sends nothing is closed after the headers timeout.
    let mut idle = tokio::net::TcpStream::connect(&at).await.unwrap();
    let mut buf = [0u8; 1];
    let read =
        tokio::time::timeout(std::time::Duration::from_secs(5), tokio::io::AsyncReadExt::read(&mut idle, &mut buf));
    assert!(matches!(read.await, Ok(Ok(0) | Err(_))));
    // The admin listener is not behind the balancer: no header there.
    assert_eq!(tcp_get(&running.admin.unwrap().to_string(), "/_fyrqo/health").await.map(|r| r.0), Some(200));
    running.stop().await;
}

/// The deploy-time certificate, as the server's own bindings (so the test needs no process variables).
fn tls_env() -> serde_json::Value {
    serde_json::json!({ "FYRQO_TLS_CERT": "/nowhere/cert.pem", "FYRQO_TLS_KEY": "/nowhere/key.pem" })
}

#[test]
fn tls_is_off_unless_asked_for() {
    use fyrqo_server::options::{tls_ignored, tls_settings};
    let of = |json: serde_json::Value| tls_settings(&options(json)).unwrap();
    assert_eq!(of(serde_json::json!({})), None);
    assert_eq!(of(serde_json::json!({ "tls": false })), None);
    // `false` wins over the two variables, and says so once.
    assert_eq!(of(serde_json::json!({ "tls": false, "env": tls_env() })), None);
    assert!(tls_ignored(&options(serde_json::json!({ "tls": false, "env": tls_env() }))).is_some());
    assert!(tls_ignored(&options(serde_json::json!({ "env": tls_env() }))).is_none());
    assert!(tls_ignored(&options(serde_json::json!({ "tls": false }))).is_none());
    // Unset, both variables turn it on: a choice made at deploy time.
    let on = of(serde_json::json!({ "env": tls_env() })).unwrap();
    assert_eq!(on.cert.as_deref(), Some("/nowhere/cert.pem"));
    assert_eq!(on.key.as_deref(), Some("/nowhere/key.pem"));
}

#[tokio::test]
async fn plain_http_without_tls_config() {
    let running = fyrqo_server::serve(whoami(), options(serde_json::json!({ "listen": ["127.0.0.1:0"] })), Vec::new())
        .await
        .unwrap();
    assert!(running.url().starts_with("http://"), "{}", running.url());
    assert_eq!(tcp_get(&running.addresses[0], "/").await, Some((200, "127.0.0.1".into())));
    running.stop().await;
}

#[tokio::test]
async fn tls_false_wins_over_the_deploy_time_certificate() {
    let json = serde_json::json!({ "listen": ["127.0.0.1:0"], "tls": false, "env": tls_env() });
    let running = fyrqo_server::serve(whoami(), options(json), Vec::new()).await.unwrap();
    assert!(running.url().starts_with("http://"), "{}", running.url());
    assert_eq!(tcp_get(&running.addresses[0], "/").await, Some((200, "127.0.0.1".into())));
    running.stop().await;
}

#[tokio::test]
async fn a_channel_connects_over_plain_ws_without_tls_config() {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    let echo = fyrqo::realtime::Channel::new("echo")
        .handler("echo", fyrqo::realtime::handler_fn(|_conn, d| async move { Ok(d) }));
    let app = fyrqo::App::builder().channel(echo).build().unwrap();
    let running =
        fyrqo_server::serve(Arc::new(app), options(serde_json::json!({ "listen": ["127.0.0.1:0"] })), Vec::new())
            .await
            .unwrap();
    let url = format!("{}_fyrqo/ch/echo", running.url().replacen("http://", "ws://", 1));
    assert!(url.starts_with("ws://"), "{url}");
    let tcp = tokio::net::TcpStream::connect(&running.addresses[0]).await.unwrap();
    let (mut ws, _) = tokio_tungstenite::client_async(url.as_str(), tcp).await.unwrap();
    let text = |m: Option<Result<Message, _>>| -> serde_json::Value {
        serde_json::from_str(m.unwrap().unwrap().to_text().unwrap()).unwrap()
    };
    assert_eq!(text(ws.next().await)["t"], "hello");
    ws.send(Message::text(r#"{"t":"rpc","id":1,"m":"echo","d":21}"#)).await.unwrap();
    assert_eq!(text(ws.next().await), serde_json::json!({ "t": "rpc", "id": 1, "d": 21 }));
    drop(ws);
    running.stop().await;
}
