//! HTTP/3 (QUIC, over UDP) on the TCP port: the same server, the same app, the same certificate. Each connection
//! carries many requests at once; each request is its own task.

use crate::connections::{Connections, Held, to_close, to_cut, unless_closed};
use crate::host::Limits;
use crate::http2::PIECE;
use crate::server::{Conn, Server};
use bytes::{Buf, Bytes};
use fyrqo::Body;
use fyrqo::defaults as d;
use h3::error::Code;
use http_body_util::BodyExt;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

/// A QUIC endpoint on `addr` that speaks HTTP/3 with this TLS config. `unread`: `server.limits.unreadBytes`.
pub fn endpoint(addr: SocketAddr, mut tls: rustls::ServerConfig, unread: u32) -> Result<quinn::Endpoint, String> {
    tls.alpn_protocols = vec![b"h3".to_vec()];
    tls.max_early_data_size = 0;
    let crypto = quinn::crypto::rustls::QuicServerConfig::try_from(tls).map_err(|e| format!("[fyrqo] HTTP/3: {e}"))?;
    let mut config = quinn::ServerConfig::with_crypto(Arc::new(crypto));
    let mut transport = quinn::TransportConfig::default();
    transport.receive_window(unread.into()).stream_receive_window(unread.into());
    config.transport_config(Arc::new(transport));
    quinn::Endpoint::server(config, addr).map_err(|e| format!("[fyrqo] HTTP/3 on UDP {addr}: {e}"))
}

/// Stop accepting connections on shutdown. Each existing connection drains under the host's deadline, at which `stop`
/// changes once more. `client`: mutual TLS's verifier, for `ctx.tls.peer`.
pub(crate) async fn serve(
    endpoint: quinn::Endpoint,
    server: Arc<Server>,
    (limits, limit): (Limits, Option<Arc<Connections>>),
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
                let held = limit.as_ref().map(Connections::open);
                connections.spawn(connection(incoming, server.clone(), (limits, held), client.clone(), stop.clone()));
            }
        }
    }
    endpoint.set_server_config(None);
    tokio::select! {
        () = async { while connections.join_next().await.is_some() {} } => {}
        _ = stop.changed() => {}
    }
    endpoint.close(0u32.into(), b"shutting down");
    // Each client hears of the end, also at the deadline: over UDP nobody else tells it. That is sent at once. Quinn
    // would answer late packets for three timeouts of the line more, seconds on a slow one.
    let _ = tokio::time::timeout(look(), endpoint.wait_idle()).await;
}

/// How often `arrived` looks within `HTTP3_SILENCE`.
const LOOKS: u32 = 8;

fn look() -> Duration {
    Duration::from_millis(d::HTTP3_SILENCE) / LOOKS
}

async fn connection(
    incoming: quinn::Incoming,
    server: Arc<Server>,
    (limits, held): (Limits, Option<Arc<Held>>),
    client: Option<Arc<dyn rustls::server::danger::ClientCertVerifier>>,
    mut stop: tokio::sync::watch::Receiver<bool>,
) {
    let opening = tokio::time::timeout(limits.headers_timeout, async {
        let conn = incoming.await.ok()?;
        let mut builder = h3::server::builder();
        builder.max_field_section_size(d::HTTP3_HEADER_BYTES);
        let h3 = builder.build::<_, Bytes>(h3_quinn::Connection::new(conn.clone())).await.ok()?;
        Some((conn, h3))
    });
    let (conn, mut h3) = tokio::select! {
        _ = stop.changed() => return,
        opened = unless_closed(held.as_ref(), opening) => match opened { Some(Ok(Some(open))) => open, _ => return },
    };
    let certificate = client.as_ref().and_then(|verifier| {
        let chain = conn.peer_identity()?.downcast::<Vec<rustls_pki_types::CertificateDer<'static>>>().ok()?;
        crate::tls::peer_of_chain(&chain, verifier).map(Arc::new)
    });
    let peer = Conn { remote: Some(conn.remote_address().ip().to_string()), peer: certificate, ..Conn::default() };
    let turns = Arc::new(Semaphore::new(usize::try_from(d::HTTP3_HEADERS_AT_ONCE).unwrap_or(1)));
    let runs = crate::visitor::runs();
    let mut requests = JoinSet::new();
    let mut asked = false;
    // The last answer that Quinn may still hold a part of. Its request is at work until the client has it.
    let mut leaving = None;
    loop {
        let resolver = tokio::select! {
            biased;
            _ = stop.changed() => break,
            () = to_close(held.as_ref()) => break,
            Some(done) = requests.join_next(), if !requests.is_empty() => {
                leaving = done.ok().flatten().or(leaving);
                continue;
            }
            () = arrived(&conn), if leaving.is_some() => {
                leaving = None;
                continue;
            }
            accepted = h3.accept() => {
                let Ok(Some(resolver)) = accepted else { return };
                resolver
            }
        };
        asked = true;
        let server = server.clone();
        let (peer, held) = (peer.clone(), held.clone());
        let (turns, runs) = (turns.clone(), runs.clone());
        requests.spawn(async move {
            // A header block is in memory as a whole before its size is known, so a connection has few of them there
            // at once. What its other requests have sent waits in the transport, within `unreadBytes`.
            let headers = async {
                let _turn = turns.acquire().await.ok()?;
                resolver.resolve_request().await.ok()
            };
            let Ok(Some((request, stream))) = tokio::time::timeout(limits.headers_timeout, headers).await else {
                return None;
            };
            let busy = held.as_ref().map(Held::begin);
            let peer = Conn { over: busy.as_ref().is_some_and(|b| b.over), ..peer };
            let large = respond(request, stream, &server, peer, &runs, limits.request_timeout).await;
            busy.filter(|_| large.unwrap_or(false))
        });
    }
    // GOAWAY names the first unaccepted stream.
    let _ = h3.shutdown(1).await;
    let ended = async {
        while requests.join_next().await.is_some() {}
        arrived(&conn).await;
    };
    if asked {
        tokio::select! {
            () = ended => {}
            () = to_cut(held.as_ref()) => {}
        }
    }
}

/// Waits until the client has what it was sent, also of answers whose tasks are done: their bytes wait in Quinn, which
/// lets them go with the connection. The client closes then, or has nothing more to acknowledge.
async fn arrived(conn: &quinn::Connection) {
    let heard = || conn.stats().udp_rx.datagrams;
    let (mut last, mut silent) = (heard(), 0);
    while silent < LOOKS && tokio::time::timeout(look(), conn.closed()).await.is_err() {
        let now = heard();
        silent = if now == last { silent + 1 } else { 0 };
        last = now;
    }
}

/// One request: its body streams to the app as it arrives; the answer streams back frame by frame. Says whether that was
/// more than a piece, so that some of it may still wait for the client.
async fn respond<S>(
    request: http::Request<()>,
    stream: h3::server::RequestStream<S, Bytes>,
    server: &Arc<Server>,
    mut peer: Conn,
    runs: &Arc<Semaphore>,
    request_timeout: Duration,
) -> Result<bool, h3::error::StreamError>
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
            Err(_) => Some((Err(fyrqo::body::TOO_SLOW.into()), recv)),
        }
    });
    let (parts, ()) = request.into_parts();
    let mut request = http::Request::from_parts(parts, Body::stream(chunks));
    let response = server.answer(&mut request, &mut peer, runs).await;
    let (mut parts, mut body) = response.into_parts();
    // They say something of an HTTP/1.1 connection. A client refuses an HTTP/3 answer that has one (RFC 9114, section
    // 4.2). hyper leaves them out over HTTP/2.
    for name in ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade"] {
        parts.headers.remove(name);
    }
    send.send_response(http::Response::from_parts(parts, ())).await?;
    let mut sent_bytes = 0;
    while let Some(frame) = body.frame().await {
        let Ok(frame) = frame else {
            // What the client has so far must not pass for the whole answer.
            send.stop_stream(Code::H3_INTERNAL_ERROR);
            return Ok(false);
        };
        let mut data = frame.into_data().unwrap_or_default();
        sent_bytes += data.len();
        while !data.is_empty() {
            let piece = data.split_to(data.len().min(PIECE));
            match tokio::time::timeout(request_timeout, send.send_data(piece)).await {
                Ok(sent) => sent?,
                Err(_) => {
                    // The client takes nothing of it.
                    send.stop_stream(Code::H3_REQUEST_CANCELLED);
                    return Ok(false);
                }
            }
        }
    }
    send.finish().await?;
    Ok(sent_bytes > PIECE)
}
