//! WebSocket upgrades for realtime channels: the app answers 101 with a
//! `fyrqo::realtime::WsUpgrade`; this completes the handshake and pumps frames both ways.

use crate::connections::Busy;
use futures_util::{FutureExt, SinkExt, StreamExt};
use fyrqo::defaults::WEBSOCKET_IDLE_TIMEOUT;
use fyrqo::realtime::{self, WsSession, WsUpgrade};
use fyrqo::{Body, Response};
use http::{HeaderMap, HeaderValue, StatusCode, header};
use hyper::upgrade::OnUpgrade;
use hyper_util::rt::TokioIo;
use std::pin::pin;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};
use tokio::task::unconstrained;
use tokio::time::{MissedTickBehavior, interval, timeout};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role, WebSocketConfig, frame::coding::CloseCode};
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_util::task::TaskTracker;

/// The one version of the protocol there is (RFC 6455).
const VERSION: HeaderValue = HeaderValue::from_static("13");

/// What a request that asks for a WebSocket says of it.
pub struct Asked {
    key: HeaderValue,
    version: Option<HeaderValue>,
}

impl Asked {
    /// `None` for a request without a key.
    pub fn of(headers: &HeaderMap) -> Option<Asked> {
        let key = headers.get(header::SEC_WEBSOCKET_KEY)?.clone();
        Some(Asked { key, version: headers.get(header::SEC_WEBSOCKET_VERSION).cloned() })
    }
}

/// Finishes a WebSocket upgrade the app asked for, which `sockets` then has; other responses pass through. The
/// WebSocket takes `busy` with it: its connection is not idle before its end.
pub fn finish_upgrade(
    mut response: Response,
    asked: Option<Asked>,
    on_upgrade: Option<OnUpgrade>,
    sockets: &TaskTracker,
    busy: &mut Option<Busy>,
) -> Response {
    if response.status() != StatusCode::SWITCHING_PROTOCOLS {
        return response;
    }
    let Some(WsUpgrade(ws)) = response.extensions_mut().remove::<WsUpgrade>() else { return response };
    let Some(Asked { key, version }) = asked else {
        let mut r = Response::new(Body::from("Missing Sec-WebSocket-Key"));
        *r.status_mut() = StatusCode::BAD_REQUEST;
        return r;
    };
    if version != Some(VERSION) {
        let mut r = Response::new(Body::Empty);
        *r.status_mut() = StatusCode::UPGRADE_REQUIRED;
        r.headers_mut().insert(header::SEC_WEBSOCKET_VERSION, VERSION);
        r.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
        return r;
    }
    let h = response.headers_mut();
    h.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    h.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    if let Ok(v) = HeaderValue::from_str(&derive_accept_key(key.as_bytes())) {
        h.insert("sec-websocket-accept", v);
    }
    let busy = busy.take();
    sockets.spawn(async move {
        let _busy = busy;
        let Some(on_upgrade) = on_upgrade else { return };
        if let Ok(upgraded) = on_upgrade.await {
            pump(TokioIo::new(upgraded), &ws, Duration::from_secs(WEBSOCKET_IDLE_TIMEOUT)).await;
        }
    });
    response
}

/// How a connection ends.
enum End {
    Closed,
    /// The server's reason, which the client is told.
    Refused(CloseCode, &'static str),
    /// The client takes nothing any more, so it is not told.
    OutOfReach,
}

/// Moves frames both ways until one side ends, or until the client has been silent for `idle`.
async fn pump<S: AsyncRead + AsyncWrite + Unpin>(stream: S, ws: &WsSession, idle: Duration) {
    let mut config = WebSocketConfig::default();
    config.max_message_size = Some(ws.max_bytes);
    config.max_frame_size = Some(ws.max_bytes);
    let (mut tx, mut rx) = WebSocketStream::from_raw_socket(stream, Role::Server, Some(config)).await.split();
    let outgoing = ws.outgoing.lock().ok().and_then(|mut o| o.take());
    let Some(mut outgoing) = outgoing else { return };
    let (session, max) = (&ws.session, ws.max_bytes);
    // A handler that takes longer goes on by itself. The next messages wait for it, and when more wait than may, they
    // are not read, so that the client waits too.
    let next = async |rx: &mut futures_util::stream::SplitStream<WebSocketStream<S>>| {
        session.room().await;
        rx.next().await
    };
    // A client out of reach closes nothing. After two thirds of the time it is asked, and then it is let go.
    let mut watch = interval(idle / 3);
    watch.set_missed_tick_behavior(MissedTickBehavior::Delay);
    watch.tick().await;
    let mut silent = 0;
    let end = loop {
        let (message, bytes) = tokio::select! {
            message = next(&mut rx) => {
                silent = 0;
                match message {
                    Some(Ok(Message::Text(text))) => {
                        session.accept(text.as_str(), max);
                        continue;
                    }
                    Some(Ok(Message::Binary(bytes))) => {
                        session.accept(&String::from_utf8_lossy(&bytes), max);
                        continue;
                    }
                    Some(Ok(Message::Ping(payload))) => (Message::Pong(payload), 0),
                    Some(Ok(Message::Pong(_) | Message::Frame(_))) => continue,
                    Some(Err(Error::Capacity(_))) => break End::Refused(CloseCode::Size, "Message too large"),
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break End::Closed,
                }
            }
            text = outgoing.next() => match text {
                Some(text) => {
                    let bytes = text.len();
                    (Message::text(text), bytes)
                }
                None if session.fell_behind() => break End::Refused(CloseCode::Again, "Too far behind"),
                None if session.refused() => break End::Refused(CloseCode::Policy, realtime::REFUSED),
                None if session.dismissed() => break End::Refused(CloseCode::Away, "Going away"),
                None => break End::Closed,
            },
            _ = watch.tick() => {
                // Nobody reads what it says while too much waits. For a client that left, the network takes no ping.
                silent = if session.is_full() { 0 } else { silent + 1 };
                match silent {
                    1 => continue,
                    0 | 2 => (Message::Ping(bytes::Bytes::new()), 0),
                    _ => break End::OutOfReach,
                }
            }
        };
        let mut sends = pin!(tx.send(message));
        // Unconstrained: only the network makes it wait, not how much this task has done already.
        let sent = match unconstrained(sends.as_mut()).now_or_never() {
            Some(sent) => Ok(sent),
            None => {
                let sent = timeout(idle, sends).await;
                // The client made room for it, so it is there and has all of its time again.
                silent = 0;
                watch.reset();
                sent
            }
        };
        match sent {
            Ok(Ok(())) => {}
            Ok(Err(_)) => break End::Closed,
            Err(_) => break End::OutOfReach,
        }
        if bytes > 0 {
            session.delivered(bytes);
        }
    };
    let last = async move {
        let why = match end {
            End::OutOfReach => return,
            End::Refused(code, reason) => Some(CloseFrame { code, reason: reason.into() }),
            End::Closed => None,
        };
        let Ok(mut socket) = tx.reunite(rx) else { return };
        let _ = match why {
            Some(_) => socket.close(why).await,
            // Also the answer to a client that closed, which `close(None)` would not send.
            None => SinkExt::close(&mut socket).await,
        };
        // A client that is still sending would lose the reason if the connection just ended.
        let mut stream = socket.into_inner();
        let _ = stream.shutdown().await;
        let _ = tokio::io::copy(&mut stream, &mut tokio::io::sink()).await;
    };
    // The app hears of it when what has come is handled, however long the client takes.
    let _ = tokio::join!(session.left(), timeout(idle, last));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::ServerPlatform;
    use fyrqo::realtime::{Channel, Conn, handler_fn};
    use fyrqo::{App, AppOptions, Value};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, DuplexStream, duplex};
    use tokio::time::{Instant, sleep};

    /// How long a client may be silent: it has a third of this to answer a ping. The clock of a test stands still while
    /// something works, so no test depends on how busy the machine is.
    const IDLE: Duration = Duration::from_millis(1500);
    const WORK: &str = r#"{"t":"emit","e":"work"}"#;
    const TELL: &str = r#"{"t":"emit","e":"tell"}"#;

    type Log = Arc<Mutex<Vec<String>>>;
    type Client = WebSocketStream<DuplexStream>;

    fn noted(log: &Log) -> Vec<String> {
        std::mem::take(&mut *log.lock().unwrap())
    }

    /// A connection to the app's channel. `work` keeps the app busy for longer than a client may be silent, `hang` for
    /// ever, `note` notes its data, `file` answers with 400 letters and `tell` sends three large frames.
    async fn connection(log: &Log, max_queued: usize) -> Arc<WsSession> {
        let note = |word: &'static str| {
            let log = log.clone();
            handler_fn(move |_: Conn, data: Value| {
                log.lock().unwrap().push(format!("{word}{}", data.to_js_string()));
                async { Ok(Value::Undefined) }
            })
        };
        let work = handler_fn(|conn: Conn, _| async move {
            sleep(IDLE * 2).await;
            conn.emit(&Value::str("done"), &Value::Null);
            Ok(Value::Undefined)
        });
        let tell = handler_fn(|conn: Conn, _| async move {
            for _ in 0..3 {
                conn.emit(&Value::str("board"), &Value::str("x".repeat(2000)));
            }
            Ok(Value::Undefined)
        });
        let file = handler_fn(|_, _| async {
            tokio::task::yield_now().await;
            Ok(Value::str("x".repeat(400)))
        });
        let channel = Channel::new("test")
            .handler("work", work)
            .handler("hang", handler_fn(|_, _| std::future::pending()))
            .handler("tell", tell)
            .handler("file", file)
            .handler("note", note(""))
            .handler("leave", note("left "));
        let options = format!(r#"{{"realtime":{{"maxQueuedBytes":{max_queued}}}}}"#);
        let app = App::builder().channel(channel).options(AppOptions::from_json(&options).unwrap()).build().unwrap();
        let client = Arc::new(crate::outbound::Client::new(None));
        let platform = ServerPlatform::background(Arc::default(), tokio_util::task::TaskTracker::new(), client);
        let request = http::Request::get("https://site.test/_fyrqo/ch/test").header("upgrade", "websocket");
        let mut opened = app.fetch(request.body(Body::Empty).unwrap(), Arc::new(platform)).await;
        opened.extensions_mut().remove::<WsUpgrade>().unwrap().0
    }

    /// The two ends of a network that takes `room` bytes without being read.
    async fn network(room: usize) -> (DuplexStream, Client) {
        let (server, client) = duplex(room);
        (server, WebSocketStream::from_raw_socket(client, Role::Client, None).await)
    }

    /// How long the server keeps a client that first sends `text` and then reads nothing.
    async fn kept(text: Option<&str>, room: usize) -> Duration {
        let log = Log::default();
        let (server, mut client) = network(room).await;
        if let Some(text) = text {
            client.send(Message::text(text)).await.unwrap();
        }
        let from = Instant::now();
        pump(server, &*connection(&log, 1000).await, IDLE).await;
        assert_eq!(noted(&log), ["left undefined"]);
        from.elapsed()
    }

    #[tokio::test(start_paused = true)]
    async fn a_client_out_of_reach_is_let_go() {
        let (server, client) = network(1024).await;
        keeps(server, &*connection(&Log::default(), 1000).await, async { client }).await;
        let (silent, takes_nothing, busy) = tokio::join!(kept(None, 1024), kept(None, 16), kept(Some(WORK), 1024));
        for time in [silent, takes_nothing] {
            assert!(time >= IDLE && time < IDLE * 2, "{time:?}");
        }
        // The app may work for longer: the client could have answered meanwhile. `leave` waits for that work.
        assert!(busy >= IDLE * 2 && busy < IDLE * 3, "{busy:?}");
    }

    /// Fails when the server lets go of a client that comes back from `away`, reads on and answers what it is asked.
    async fn keeps(server: DuplexStream, open: &WsSession, away: impl Future<Output = Client>) {
        let client = async {
            // The answer to a ping goes out with the next read.
            away.await.for_each(async |_| sleep(Duration::from_millis(100)).await).await
        };
        tokio::select! {
            () = pump(server, open, IDLE) => panic!("let go of a client that answers"),
            () = client => panic!("the server closed"),
            () = sleep(IDLE * 5) => {}
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_client_that_reads_nothing_for_a_while_is_kept() {
        let (server, mut client) = network(1024).await;
        let open = connection(&Log::default(), 100_000).await;
        let away = async {
            client.next().await.unwrap().unwrap();
            sleep(Duration::from_millis(450)).await;
            client.send(Message::text(TELL)).await.unwrap();
            // The first large frame waits meanwhile.
            sleep(Duration::from_millis(1100)).await;
            client
        };
        keeps(server, &open, away).await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_client_has_its_time_from_when_the_ping_went_out() {
        let mut frames = connection(&Log::default(), 1000).await.outgoing.lock().unwrap().take().unwrap();
        let hello = frames.next().await.unwrap();
        for away in [1000, 1100] {
            // Full with the `hello`: the ping after 1,000 ms waits until the client reads that.
            let (server, mut client) = network(hello.len() + 2).await;
            let open = connection(&Log::default(), 1000).await;
            let away = async {
                sleep(Duration::from_millis(450)).await;
                client.send(Message::text(r#"{"t":"emit","e":"note"}"#)).await.unwrap();
                sleep(Duration::from_millis(away)).await;
                client
            };
            keeps(server, &open, away).await;
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_server_that_stood_still_asks_before_it_lets_go() {
        let (server, client) = network(1024).await;
        let open = connection(&Log::default(), 1000).await;
        let away = async {
            sleep(Duration::from_millis(250)).await;
            tokio::time::advance(IDLE).await;
            client
        };
        keeps(server, &open, away).await;
    }

    #[tokio::test(start_paused = true)]
    async fn it_reads_on_while_the_app_works_until_too_much_waits() {
        let log = Log::default();
        let (server, client) = network(1024).await;
        let open = connection(&log, 1000).await;
        let (mut say, mut hear) = client.split();
        let sent = Mutex::new(0);
        let from = Instant::now();
        let client = async {
            say.send(Message::text(WORK)).await.unwrap();
            say.send(Message::text(fyrqo::realtime::PING)).await.unwrap();
            for i in 0..100 {
                *sent.lock().unwrap() = i;
                say.send(Message::text(format!(r#"{{"t":"emit","e":"note","d":{i}}}"#))).await.unwrap();
            }
            // It stays until the server has everything.
            sleep(IDLE * 2).await;
            say.close().await.unwrap();
        };
        let heard = async {
            let mut heard = Vec::new();
            while let Some(Ok(message)) = hear.next().await {
                let Message::Text(text) = message else { continue };
                if text.contains("pong") {
                    assert!(from.elapsed() < IDLE, "the ping waited for the handler");
                    assert_eq!(noted(&log), Vec::<String>::new());
                }
                heard.push(["hello", "pong", "done"].into_iter().find(|word| text.contains(word)).unwrap());
            }
            heard
        };
        let early = async {
            sleep(IDLE).await;
            *sent.lock().unwrap()
        };
        let ((), (), heard, sent) = tokio::join!(pump(server, &open, IDLE), client, heard, early);
        // Some 1,000 bytes wait for the handler and some more on the way: then the client waits too, and is not let go
        // for the silence.
        assert!((10..60).contains(&sent), "{sent} messages were taken");
        assert_eq!(heard, ["hello", "pong", "done"]);
        let all: Vec<_> = (0..100).map(|i| i.to_string()).chain(["left undefined".into()]).collect();
        assert_eq!(noted(&log), all);
    }

    #[tokio::test(start_paused = true)]
    async fn a_client_that_reads_slowly_gets_the_answers_to_all_calls_it_sent_at_once() {
        const CALLS: usize = 60;
        let log = Log::default();
        let (server, mut client) = network(4096).await;
        let open = connection(&log, 1000).await;
        let asks = async {
            for id in 0..CALLS {
                client.send(Message::text(format!(r#"{{"t":"rpc","id":{id},"m":"file"}}"#))).await.unwrap();
            }
            let mut answered = 0;
            while answered < CALLS {
                sleep(Duration::from_millis(10)).await;
                match client.next().await {
                    Some(Ok(Message::Text(text))) if text.contains("hello") => {}
                    Some(Ok(Message::Text(text))) => {
                        assert!(text.starts_with(&format!(r#"{{"t":"rpc","id":{answered},"#)), "{text}");
                        answered += 1;
                    }
                    end => panic!("{end:?} after {answered} answers"),
                }
            }
            client.close(None).await.unwrap();
        };
        tokio::join!(pump(server, &open, IDLE), asks);
        assert_eq!(noted(&log), ["left undefined"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_client_that_left_is_let_go_also_when_too_much_waits_for_a_handler_that_never_ends() {
        let log = Log::default();
        let (server, mut client) = network(100_000).await;
        let open = connection(&log, 1000).await;
        let leaves = async {
            client.next().await.unwrap().unwrap();
            client.send(Message::text(r#"{"t":"emit","e":"hang"}"#)).await.unwrap();
            for i in 0..100 {
                client.send(Message::text(format!(r#"{{"t":"emit","e":"note","d":{i}}}"#))).await.unwrap();
            }
            sleep(IDLE).await;
            drop(client);
        };
        let kept = timeout(IDLE * 10, pump(server, &open, IDLE));
        assert!(tokio::join!(kept, leaves).0.is_ok(), "it stays for ever");
        assert_eq!(noted(&log), ["left undefined"]);
    }

    #[tokio::test(start_paused = true)]
    async fn what_comes_with_the_end_is_handled_before_leave() {
        let log = Log::default();
        let (server, mut client) = network(4096).await;
        for text in [WORK, r#"{"t":"emit","e":"note","d":1}"#, r#"{"t":"emit","e":"note","d":2}"#] {
            client.send(Message::text(text)).await.unwrap();
        }
        client.close(None).await.unwrap();
        let from = Instant::now();
        let open = connection(&log, 1000).await;
        let answered = async {
            let mut end = None;
            while let Some(message) = client.next().await {
                end = Some(message.expect("a connection that is closed, and not cut"));
            }
            assert!(matches!(end, Some(Message::Close(_))), "{end:?}");
            from.elapsed()
        };
        let ((), answered) = tokio::join!(pump(server, &open, IDLE), answered);
        assert!(answered < IDLE, "the client waited for the handlers: {answered:?}");
        assert_eq!(noted(&log), ["1", "2", "left undefined"]);
    }

    #[tokio::test]
    async fn who_sends_too_large_a_message_hears_why() {
        let log = Log::default();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut client = tokio::net::TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
        let (server, _) = listener.accept().await.unwrap();
        let open = connection(&log, 1000).await;
        let (mut hear, mut say) = client.split();
        // More than the network holds, so most of it is still to come when the server refuses it: a connection that
        // ended then would be reset, and the reason lost on some systems.
        let large = vec![0; 30_000_000];
        let sends = async {
            say.write_all(&[0x81, 0xff]).await?;
            say.write_all(&(large.len() as u64).to_be_bytes()).await?;
            say.write_all(&[0; 4]).await?;
            say.write_all(&large).await?;
            say.shutdown().await
        };
        let hears = async {
            let mut heard = Vec::new();
            hear.read_to_end(&mut heard).await.map(|_| heard)
        };
        // On a real network, whose time goes on.
        let ((), sent, heard) = tokio::join!(pump(server, &open, Duration::from_secs(60)), sends, hears);
        sent.unwrap();
        assert!(heard.unwrap().ends_with(b"\x88\x13\x03\xf1Message too large"));
        assert_eq!(noted(&log), ["left undefined"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_client_that_does_not_keep_up_hears_why() {
        let log = Log::default();
        let (server, mut client) = network(1024).await;
        client.send(Message::text(TELL)).await.unwrap();
        let open = connection(&log, 1000).await;
        let hears = async {
            sleep(IDLE / 3).await;
            let (mut frames, mut end) = (0, None);
            while let Some(Ok(message)) = client.next().await {
                match message {
                    Message::Text(_) => frames += 1,
                    Message::Close(why) => end = why,
                    _ => {}
                }
            }
            let end = end.unwrap();
            (frames, u16::from(end.code), end.reason.to_string())
        };
        let ((), heard) = tokio::join!(pump(server, &open, IDLE), hears);
        // `hello`, and one large frame.
        assert_eq!(heard, (2, 1013, "Too far behind".into()));
        assert_eq!(noted(&log), ["left undefined"]);
    }
}
