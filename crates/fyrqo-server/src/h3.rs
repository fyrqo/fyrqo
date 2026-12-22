//! HTTP/3 (QUIC, over UDP) on the TCP port: the same server, the same app, the same certificate. Each connection
//! carries many requests at once; each request is its own task.

use crate::server::{Conn, Server};
use bytes::{Buf, Bytes};
use fyrqo::Body;
use http_body_util::BodyExt;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinSet;

/// A QUIC endpoint on `addr` that speaks HTTP/3 with this TLS config.
pub fn endpoint(addr: SocketAddr, mut tls: rustls::ServerConfig) -> Result<quinn::Endpoint, String> {
    tls.alpn_protocols = vec![b"h3".to_vec()];
    tls.max_early_data_size = 0;
    let crypto = quinn::crypto::rustls::QuicServerConfig::try_from(tls).map_err(|e| format!("[fyrqo] HTTP/3: {e}"))?;
    let config = quinn::ServerConfig::with_crypto(Arc::new(crypto));
    quinn::Endpoint::server(config, addr).map_err(|e| format!("[fyrqo] HTTP/3 on UDP {addr}: {e}"))
}

/// Stop accepting connections on shutdown. Each existing connection drains under the host's deadline.
/// `client`: mutual TLS's verifier, for `ctx.tls.peer`.
pub async fn serve(
    endpoint: quinn::Endpoint,
    server: Arc<Server>,
    request_timeout: Duration,
    mut stop: tokio::sync::watch::Receiver<bool>,
    client: Option<Arc<dyn rustls::server::danger::ClientCertVerifier>>,
) {
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = stop.changed() => break,
            _ = connections.join_next(), if !connections.is_empty() => {}
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else { break };
                connections.spawn(connection(incoming, server.clone(), request_timeout, client.clone(), stop.clone()));
            }
        }
    }
    endpoint.set_server_config(None);
    while connections.join_next().await.is_some() {}
    endpoint.close(0u32.into(), b"shutting down");
    endpoint.wait_idle().await;
}

async fn connection(
    incoming: quinn::Incoming,
    server: Arc<Server>,
    request_timeout: Duration,
    client: Option<Arc<dyn rustls::server::danger::ClientCertVerifier>>,
    mut stop: tokio::sync::watch::Receiver<bool>,
) {
    let conn = tokio::select! {
        _ = stop.changed() => return,
        accepted = incoming => match accepted { Ok(conn) => conn, Err(_) => return },
    };
    let certificate = client.as_ref().and_then(|verifier| {
        let chain = conn.peer_identity()?.downcast::<Vec<rustls_pki_types::CertificateDer<'static>>>().ok()?;
        crate::tls::peer_of_chain(&chain, verifier).map(Arc::new)
    });
    let peer = Conn { remote: Some(conn.remote_address().ip().to_string()), peer: certificate, admin: false };
    let builder = h3::server::builder();
    let mut h3 = tokio::select! {
        _ = stop.changed() => return,
        built = builder.build::<_, Bytes>(h3_quinn::Connection::new(conn.clone())) => {
            let Ok(h3) = built else { return };
            h3
        }
    };
    let mut requests = JoinSet::new();
    loop {
        let resolver = tokio::select! {
            biased;
            _ = stop.changed() => break,
            _ = requests.join_next(), if !requests.is_empty() => continue,
            accepted = h3.accept() => {
                let Ok(Some(resolver)) = accepted else { return };
                resolver
            }
        };
        let server = server.clone();
        let peer = peer.clone();
        requests.spawn(async move {
            let Ok((request, stream)) = resolver.resolve_request().await else { return };
            let _ = respond(request, stream, &server, peer, request_timeout).await;
        });
    }
    // GOAWAY names the first unaccepted stream. Sending FIN queues bytes in Quinn, so an
    // active peer must be able to read the tail of its response before we drop the connection.
    let _ = h3.shutdown(1).await;
    if !requests.is_empty() {
        while requests.join_next().await.is_some() {}
        conn.closed().await;
    }
}

/// One request: its body streams to the app as it arrives; the answer streams back frame by frame.
async fn respond<S>(
    request: http::Request<()>,
    stream: h3::server::RequestStream<S, Bytes>,
    server: &Server,
    peer: Conn,
    request_timeout: Duration,
) -> Result<(), h3::error::StreamError>
where
    S: h3::quic::BidiStream<Bytes> + Send + 'static,
    <S as h3::quic::BidiStream<Bytes>>::RecvStream: Send + 'static,
{
    let (mut send, recv) = stream.split();
    let deadline = tokio::time::Instant::now() + request_timeout;
    let chunks = futures_util::stream::unfold(recv, move |mut recv| async move {
        match tokio::time::timeout_at(deadline, recv.recv_data()).await {
            Ok(Ok(Some(mut data))) => Some((Ok(data.copy_to_bytes(data.remaining())), recv)),
            Ok(Ok(None)) => None,
            Ok(Err(e)) => Some((Err(Box::new(e) as fyrqo::body::BoxError), recv)),
            Err(_) => Some((Err("request timeout".into()), recv)),
        }
    });
    let (parts, ()) = request.into_parts();
    let response = server.fetch_on(http::Request::from_parts(parts, Body::stream(chunks)), peer).await;
    let (parts, mut body) = response.into_parts();
    send.send_response(http::Response::from_parts(parts, ())).await?;
    while let Some(frame) = body.frame().await {
        let Ok(frame) = frame else { break };
        if let Ok(data) = frame.into_data() {
            send.send_data(data).await?;
        }
    }
    send.finish().await
}
