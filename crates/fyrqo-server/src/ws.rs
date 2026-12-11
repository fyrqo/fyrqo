//! WebSocket upgrades for realtime channels: the app answers 101 with a
//! `fyrqo::realtime::WsUpgrade`; this completes the handshake and pumps frames both ways.

use futures_util::{SinkExt, StreamExt};
use fyrqo::realtime::WsUpgrade;
use fyrqo::{Body, Response};
use http::{HeaderValue, StatusCode, header};
use hyper::upgrade::OnUpgrade;
use hyper_util::rt::TokioIo;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};

/// Finishes a WebSocket upgrade the app asked for; other responses pass through.
pub fn finish_upgrade(mut response: Response, key: Option<HeaderValue>, on_upgrade: OnUpgrade) -> Response {
    if response.status() != StatusCode::SWITCHING_PROTOCOLS {
        return response;
    }
    let Some(WsUpgrade(ws)) = response.extensions_mut().remove::<WsUpgrade>() else { return response };
    let Some(key) = key else {
        let session = ws.session.clone();
        tokio::spawn(async move { session.close().await });
        let mut r = Response::new(Body::from("Missing Sec-WebSocket-Key"));
        *r.status_mut() = StatusCode::BAD_REQUEST;
        return r;
    };
    let h = response.headers_mut();
    h.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    h.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    if let Ok(v) = HeaderValue::from_str(&derive_accept_key(key.as_bytes())) {
        h.insert("sec-websocket-accept", v);
    }
    tokio::spawn(async move {
        let session = ws.session.clone();
        let Ok(upgraded) = on_upgrade.await else {
            session.close().await;
            return;
        };
        let mut config = WebSocketConfig::default();
        config.max_message_size = Some(ws.max_bytes);
        config.max_frame_size = Some(ws.max_bytes);
        let socket = WebSocketStream::from_raw_socket(TokioIo::new(upgraded), Role::Server, Some(config)).await;
        let (mut tx, mut rx) = socket.split();
        let outgoing = ws.outgoing.lock().ok().and_then(|mut o| o.take());
        let Some(mut outgoing) = outgoing else {
            session.close().await;
            return;
        };
        let max = ws.max_bytes;
        loop {
            tokio::select! {
                msg = rx.next() => match msg {
                    Some(Ok(Message::Text(text))) => session.receive(text.as_str(), max).await,
                    Some(Ok(Message::Binary(b))) => session.receive(&String::from_utf8_lossy(&b), max).await,
                    Some(Ok(Message::Ping(p))) => { let _ = tx.send(Message::Pong(p)).await; }
                    Some(Ok(Message::Pong(_) | Message::Frame(_))) => {}
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                },
                out = outgoing.next() => match out {
                    Some(text) => {
                        let bytes = text.len();
                        if tx.send(Message::text(text)).await.is_err() { break }
                        session.delivered(bytes);
                    }
                    None => break,
                },
            }
        }
        let _ = tx.close().await;
        session.close().await;
    });
    response
}
