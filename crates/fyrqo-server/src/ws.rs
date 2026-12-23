//! WebSocket upgrades for realtime channels: the app answers 101 with a
//! `fyrqo::realtime::WsUpgrade`; this completes the handshake and pumps frames both ways.

use futures_util::{SinkExt, StreamExt};
use fyrqo::defaults::WEBSOCKET_IDLE_TIMEOUT;
use fyrqo::realtime::{WsSession, WsUpgrade};
use fyrqo::{Body, Response};
use http::{HeaderValue, StatusCode, header};
use hyper::upgrade::OnUpgrade;
use hyper_util::rt::TokioIo;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::time::{interval, timeout};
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
        if let Ok(upgraded) = on_upgrade.await {
            pump(TokioIo::new(upgraded), &ws, Duration::from_secs(WEBSOCKET_IDLE_TIMEOUT)).await;
        }
        ws.session.close().await;
    });
    response
}

/// How a connection ends.
enum End {
    Closed,
    Oversized,
    /// The client takes nothing any more, so it is not told.
    OutOfReach,
}

/// Moves frames both ways until one side ends, or until the client has been silent for `idle`.
async fn pump<S: AsyncRead + AsyncWrite + Unpin>(stream: S, ws: &WsSession, idle: Duration) {
    let mut config = WebSocketConfig::default();
    config.max_message_size = Some(ws.max_bytes);
    config.max_frame_size = Some(ws.max_bytes);
    let (mut tx, rx) = WebSocketStream::from_raw_socket(stream, Role::Server, Some(config)).await.split();
    let outgoing = ws.outgoing.lock().ok().and_then(|mut o| o.take());
    let Some(mut outgoing) = outgoing else { return };
    let (session, max) = (&ws.session, ws.max_bytes);
    // While the app works on a message the next ones wait, so the client is not silent then.
    let working = &AtomicBool::new(false);
    // StreamExt::then keeps a single ordered incoming handler in flight while select can
    // keep draining messages (including progress events from that handler) independently.
    let incoming = rx.then(async |msg| {
        working.store(true, Ordering::Relaxed);
        let seen = match msg {
            Ok(Message::Text(text)) => {
                session.receive(text.as_str(), max).await;
                Incoming::Handled
            }
            Ok(Message::Binary(b)) => {
                session.receive(&String::from_utf8_lossy(&b), max).await;
                Incoming::Handled
            }
            Ok(Message::Ping(p)) => Incoming::Pong(Message::Pong(p)),
            Ok(Message::Pong(_) | Message::Frame(_)) => Incoming::Handled,
            Err(tokio_tungstenite::tungstenite::Error::Capacity(_)) => Incoming::Oversized,
            Ok(Message::Close(_)) | Err(_) => Incoming::Closed,
        };
        working.store(false, Ordering::Relaxed);
        seen
    });
    tokio::pin!(incoming);
    // A client out of reach closes nothing. After two thirds of the time it is asked, and then it is let go.
    let mut watch = interval(idle / 3);
    watch.tick().await;
    let mut silent = 0;
    let end = loop {
        let (message, bytes) = tokio::select! {
            seen = incoming.next() => {
                silent = 0;
                match seen {
                    Some(Incoming::Handled) => continue,
                    Some(Incoming::Pong(reply)) => (reply, 0),
                    Some(Incoming::Oversized) => break End::Oversized,
                    Some(Incoming::Closed) | None => break End::Closed,
                }
            }
            text = outgoing.next() => match text {
                Some(text) => {
                    let bytes = text.len();
                    (Message::text(text), bytes)
                }
                None => break End::Closed,
            },
            _ = watch.tick() => {
                silent = if working.load(Ordering::Relaxed) { 0 } else { silent + 1 };
                match silent {
                    0 | 1 => continue,
                    2 => (Message::Ping(bytes::Bytes::new()), 0),
                    _ => break End::OutOfReach,
                }
            }
        };
        match timeout(idle, tx.send(message)).await {
            Ok(Ok(())) => {}
            Ok(Err(_)) => break End::Closed,
            Err(_) => break End::OutOfReach,
        }
        if bytes > 0 {
            session.delivered(bytes);
        }
    };
    let last = async {
        if let End::Oversized = end {
            let close = CloseFrame { code: CloseCode::Size, reason: "Message too large".into() };
            let _ = tx.send(Message::Close(Some(close))).await;
        }
        let _ = tx.close().await;
    };
    if !matches!(end, End::OutOfReach) {
        // The app hears of it at once, however long the client takes.
        let _ = tokio::join!(session.close(), timeout(idle, last));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use fyrqo::realtime::{Channel, connect, handler_fn};
    use fyrqo::{Url, Value};
    use std::sync::{Arc, Mutex};
    use std::time::Instant;
    use tokio::io::duplex;

    /// Long enough for a busy machine: a client has a third of it to answer.
    const IDLE: Duration = Duration::from_millis(1500);

    /// A channel's connection. Its event `work` keeps the app busy for longer than a client may be silent.
    async fn connection() -> WsSession {
        let work = handler_fn(|_conn, _data| async {
            tokio::time::sleep(IDLE * 2).await;
            Ok(Value::Undefined)
        });
        let channel = Arc::new(Channel::new("test").handler("work", work));
        let url = Url::new("https", "site.test", "/_fyrqo/ch/test");
        let (session, outgoing) = connect(&channel, url, Value::Undefined, 0.0).await.unwrap();
        WsSession { session, outgoing: Mutex::new(Some(outgoing)), max_bytes: 1024 }
    }

    /// How long the server keeps a client that first sends `text` and then reads nothing. `room` is what the connection
    /// takes without being read.
    async fn kept(text: Option<&str>, room: usize) -> Duration {
        let (server, client) = duplex(room);
        let mut client = WebSocketStream::from_raw_socket(client, Role::Client, None).await;
        if let Some(text) = text {
            client.send(Message::text(text)).await.unwrap();
        }
        let from = Instant::now();
        pump(server, &connection().await, IDLE).await;
        from.elapsed()
    }

    #[tokio::test]
    async fn a_client_out_of_reach_is_let_go() {
        let answers = async {
            let (server, client) = duplex(1024);
            let client = WebSocketStream::from_raw_socket(client, Role::Client, None).await;
            // Reading is all it does: the answers to pings go out with it.
            let reads = client.for_each(async |_| {});
            let open = connection().await;
            tokio::select! {
                () = pump(server, &open, IDLE) => panic!("let go of a client that answers"),
                () = reads => panic!("the server closed"),
                () = tokio::time::sleep(IDLE * 3) => {}
            }
        };
        let (silent, takes_nothing, busy, ()) =
            tokio::join!(kept(None, 1024), kept(None, 16), kept(Some(r#"{"t":"emit","e":"work"}"#), 1024), answers);
        for time in [silent, takes_nothing] {
            assert!(time >= IDLE && time < IDLE * 2, "{time:?}");
        }
        assert!(busy >= IDLE * 3, "let go while the app worked on its message: {busy:?}");
    }
}
