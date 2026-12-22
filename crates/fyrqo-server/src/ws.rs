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
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role, WebSocketConfig, frame::coding::CloseCode};

enum Incoming {
    Handled,
    Pong(Message),
    Oversized,
    Closed,
}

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
        let (mut tx, rx) = socket.split();
        let outgoing = ws.outgoing.lock().ok().and_then(|mut o| o.take());
        let Some(mut outgoing) = outgoing else {
            session.close().await;
            return;
        };
        let max = ws.max_bytes;
        // StreamExt::then keeps a single ordered incoming handler in flight while select can
        // keep draining messages (including progress events from that handler) independently.
        let receiving = &session;
        let incoming = rx.then(move |msg| async move {
            match msg {
                Ok(Message::Text(text)) => receiving.receive(text.as_str(), max).await,
                Ok(Message::Binary(b)) => receiving.receive(&String::from_utf8_lossy(&b), max).await,
                Ok(Message::Ping(p)) => return Incoming::Pong(Message::Pong(p)),
                Ok(Message::Pong(_) | Message::Frame(_)) => {}
                Err(tokio_tungstenite::tungstenite::Error::Capacity(_)) => return Incoming::Oversized,
                Ok(Message::Close(_)) | Err(_) => return Incoming::Closed,
            }
            Incoming::Handled
        });
        tokio::pin!(incoming);
        loop {
            tokio::select! {
                msg = incoming.next() => match msg {
                    Some(Incoming::Pong(reply)) => if tx.send(reply).await.is_err() { break },
                    Some(Incoming::Handled) => {}
                    Some(Incoming::Oversized) => {
                        let close=CloseFrame{code:CloseCode::Size,reason:"Message too large".into()};
                        let _=tx.send(Message::Close(Some(close))).await;
                        break;
                    }
                    Some(Incoming::Closed) | None => break,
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
