//! `server.tls`: HTTPS with HTTP/2 or HTTP/1.1 by ALPN, HTTP/3 on the same port over UDP, `Alt-Svc`, the `https` URL
//! the app sees, and a renewed certificate used without a restart. Built with the `tls` feature.
#![cfg(feature = "tls")]

use bytes::{Buf, Bytes};
use fyrqo::{Platform, Request};
use fyrqo_server::{FetchFn, ServeOptions};
use http_body_util::{BodyExt, Empty};
use hyper_util::rt::TokioIo;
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

#[tokio::test]
async fn https_with_http2_http1_and_http3_on_one_port() {
    let dir = tempdir("both");
    let (cert, key, der) = certificate(&dir, "a");
    let options = ServeOptions::from_json(&format!(
        r#"{{ "tls": {{ "cert": {:?}, "key": {:?} }}, "shutdown": {{ "signals": false }} }}"#,
        cert.to_str().unwrap(),
        key.to_str().unwrap()
    ))
    .unwrap();
    let running = fyrqo_server::serve(echo(), options, local()).await.unwrap();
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
    let mut quic = client_config(&der, b"h3");
    quic.enable_early_data = false;
    let mut endpoint = quinn::Endpoint::client("127.0.0.1:0".parse().unwrap()).unwrap();
    endpoint.set_default_client_config(quinn::ClientConfig::new(Arc::new(
        quinn::crypto::rustls::QuicClientConfig::try_from(quic).unwrap(),
    )));
    let conn = endpoint.connect(format!("127.0.0.1:{port}").parse().unwrap(), "localhost").unwrap().await.unwrap();
    let (mut driver, mut send) = h3::client::new(h3_quinn::Connection::new(conn)).await.unwrap();
    tokio::spawn(async move { driver.wait_idle().await });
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
async fn a_renewed_certificate_is_used_without_a_restart() {
    let dir = tempdir("renew");
    let (cert, key, old) = certificate(&dir, "live");
    let tls = fyrqo_server::spec::TlsOptions {
        cert: cert.to_str().unwrap().into(),
        key: key.to_str().unwrap().into(),
        ..Default::default()
    };
    let certs = fyrqo_server::tls::Certs::new(tls).unwrap();
    let served = |c: &fyrqo_server::tls::Certs| c.current_der();
    assert_eq!(served(&certs), Some(old));
    // A renewal: new files (a later modification time), then a check.
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let (fresh_cert, fresh_key, fresh) = certificate(&dir, "next");
    std::fs::rename(fresh_cert, &cert).unwrap();
    std::fs::rename(fresh_key, &key).unwrap();
    certs.refresh();
    assert_eq!(served(&certs), Some(fresh.clone()));
    // A broken file keeps the certificate in use.
    std::thread::sleep(std::time::Duration::from_millis(1100));
    std::fs::write(&cert, "not a certificate").unwrap();
    certs.refresh();
    assert_eq!(served(&certs), Some(fresh.clone()));
}

fn tempdir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("fyrqo-tls-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn local() -> Vec<String> {
    ["--port", "0", "--host", "127.0.0.1"].map(String::from).to_vec()
}
