//! The native WebTransport listener over real QUIC on the loopback interface: who is let in, and that one client,
//! whatever it does, changes nothing for the others.
#![cfg(feature = "webtransport")]
#![forbid(unsafe_code)]

use futures_util::future::join_all;
use fyrqo::defaults::{CHANNEL_PREFIX, REALTIME_MAX_MESSAGE_BYTES};
use fyrqo::realtime::{Channel, Conn, RealtimeOptions, Transport, handler_fn};
use fyrqo::{Result, Value};
use fyrqo_server::Server;
use fyrqo_server::webtransport::{Identity, Listener, Policy};
use std::io;
use std::net::{SocketAddr, UdpSocket};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, SystemTime};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{Notify, oneshot};
use tokio::task::JoinHandle;
use tokio::time::{sleep, timeout};
use wtransport::endpoint::{ConnectOptions, endpoint_side};
use wtransport::error::ConnectingError;
use wtransport::tls::{Certificate, CertificateChain, PrivateKey, Sha256Digest};
use wtransport::{ClientConfig, Connection, Endpoint, RecvStream, SendStream, quinn};

const ORIGIN: &str = "https://example.test";
const PING: &str = r#"{"t":"ping"}"#;
const PONG: &str = r#"{"t":"pong"}"#;

/// Everything here answers in milliseconds: this only ends a test that would hang.
async fn within<T>(run: impl Future<Output = T>) -> T {
    timeout(Duration::from_secs(20), run).await.expect("an answer in time")
}

/// A listener on a free port, with the certificate hash its clients pin.
struct Host {
    addr: SocketAddr,
    pin: Sha256Digest,
    running: JoinHandle<io::Result<()>>,
    stop: oneshot::Sender<()>,
}

async fn host(channel: Channel, max_sessions: usize, handshake_timeout: Duration) -> Host {
    let mut params = rcgen::CertificateParams::new(vec!["127.0.0.1".into()]).unwrap();
    let now = SystemTime::now();
    params.not_before = (now - Duration::from_secs(60)).into();
    params.not_after = (now + Duration::from_secs(3600)).into();
    // WebTransport certificate hashes require P-256. rcgen's default key is P-384.
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
    let cert = Certificate::from_der(params.self_signed(&key).unwrap().der().to_vec()).unwrap();
    let pin = cert.hash();
    let identity = Identity::new(CertificateChain::single(cert), PrivateKey::from_der_pkcs8(key.serialize_der()));
    let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
    let addr = socket.local_addr().unwrap();
    let policy = Policy {
        authority: addr.to_string().parse().unwrap(),
        origins: vec![ORIGIN.into()],
        max_sessions,
        handshake_timeout,
        idle_timeout: Duration::from_secs(10),
    };
    let listener = Listener::new(socket, identity, policy).unwrap();
    assert_eq!(listener.local_addr().unwrap(), addr);
    let realtime = RealtimeOptions { transports: Some(vec![Transport::Webtransport]), ..Default::default() };
    let app = fyrqo::App::builder()
        .options(fyrqo::AppOptions {
            trusted_origins: vec![ORIGIN.into()],
            realtime: Some(realtime),
            ..Default::default()
        })
        .channel(channel)
        .build()
        .unwrap();
    let server = Arc::new(Server::new(Arc::new(app), Default::default()));
    assert!(server.start().await);
    let (stop, stopped) = oneshot::channel();
    let running = tokio::spawn(listener.run(server, async move {
        let _ = stopped.await;
    }));
    Host { addr, pin, running, stop }
}

impl Host {
    fn client(&self) -> ClientConfig {
        ClientConfig::builder()
            .with_bind_address("127.0.0.1:0".parse().unwrap())
            .with_server_certificate_hashes([self.pin.clone()])
            .build()
    }

    fn endpoint(&self) -> Endpoint<endpoint_side::Client> {
        Endpoint::client(self.client()).unwrap()
    }

    async fn connect(&self, path: &str, origin: &str) -> std::result::Result<Connection, ConnectingError> {
        let url = format!("https://{}{path}", self.addr);
        within(self.endpoint().connect(ConnectOptions::builder(url).add_header("origin", origin).build())).await
    }

    /// A visitor of the channel `room`, past the server's hello.
    async fn visit(&self) -> Visitor {
        let connection = self.connect(&format!("{CHANNEL_PREFIX}room?a=1"), ORIGIN).await.unwrap();
        let (mut tx, rx) = within(async { connection.open_bi().await.unwrap().await.unwrap() }).await;
        tx.write_u32(0).await.unwrap();
        let mut visitor = Visitor { connection, tx, rx };
        assert!(visitor.read().await.contains(r#""hello""#));
        visitor
    }

    /// A client that shakes hands, stays, and never asks for a session. It opens every stream it may, begins the
    /// first ones with half a number, and sends as much as the listener takes on the others, up to a megabyte.
    async fn silent(&self) -> Silent {
        let mut config = self.client().quic_config().clone();
        let mut transport = quinn::TransportConfig::default();
        transport.keep_alive_interval(Some(Duration::from_millis(200)));
        config.transport_config(Arc::new(transport));
        let endpoint = quinn::Endpoint::client("127.0.0.1:0".parse().unwrap()).unwrap();
        let connection = within(endpoint.connect_with(config, self.addr, "127.0.0.1").unwrap()).await.unwrap();
        // What a listener does not allow waits forever.
        let soon = Duration::from_millis(300);
        let (one_way, both_ways) = tokio::join!(
            join_all((0..100).map(|_| timeout(soon, connection.open_uni()))),
            join_all((0..100).map(|_| timeout(soon, connection.open_bi()))),
        );
        let mut one_way: Vec<_> = one_way.into_iter().flatten().flatten().collect();
        let mut both_ways: Vec<_> = both_ways.into_iter().flatten().flatten().collect();
        let mut senders: Vec<_> = both_ways.iter_mut().map(|(send, _)| send).collect();
        senders.splice(1..1, one_way.iter_mut());
        let (first, others) = senders.split_at_mut(5);
        for stream in first {
            stream.write_all(&[0x40]).await.unwrap();
        }
        let share = 1_000_000 / others.len();
        let filled = others.iter_mut().map(|stream| async move {
            let mut taken = 0;
            let filling = async {
                while taken < share {
                    taken += stream.write(&[0; 1024]).await.unwrap();
                }
            };
            let _ = timeout(soon, filling).await;
            taken
        });
        let taken = join_all(filled).await.into_iter().sum();
        Silent { connection, taken, _streams: (one_way, both_ways) }
    }

    /// Ends the listener as the process that runs it does.
    async fn stop(self) {
        self.stop.send(()).unwrap();
        within(self.running).await.unwrap().unwrap();
    }
}

struct Silent {
    connection: quinn::Connection,
    /// The bytes the listener let it send.
    taken: usize,
    _streams: (Vec<quinn::SendStream>, Vec<(quinn::SendStream, quinn::RecvStream)>),
}

struct Visitor {
    connection: Connection,
    tx: SendStream,
    rx: RecvStream,
}

fn frame(text: &str) -> Vec<u8> {
    let size = u32::try_from(text.len()).unwrap();
    [&size.to_be_bytes(), text.as_bytes()].concat()
}

async fn read(rx: &mut RecvStream) -> String {
    within(async {
        let mut frame = vec![0; rx.read_u32().await.unwrap() as usize];
        AsyncReadExt::read_exact(rx, &mut frame).await.unwrap();
        String::from_utf8(frame).unwrap()
    })
    .await
}

impl Visitor {
    async fn send(&mut self, text: &str) {
        self.tx.write_all(&frame(text)).await.unwrap();
    }

    async fn read(&mut self) -> String {
        read(&mut self.rx).await
    }

    async fn ask(&mut self, frame: &str) -> String {
        self.send(frame).await;
        self.read().await
    }
}

#[tokio::test]
async fn a_visitor_is_let_in_by_origin_and_path_and_talks_to_the_channel() {
    let history = handler_fn(|_, _| async { Ok(Value::str("x".repeat(100_000))) });
    let host = host(Channel::new("room").handler("history", history), 8, Duration::from_secs(4)).await;
    let path = format!("{CHANNEL_PREFIX}room");
    for (path, origin) in [(path.as_str(), "https://other.test"), ("/admin", ORIGIN)] {
        assert!(matches!(host.connect(path, origin).await, Err(ConnectingError::SessionRejected)));
    }
    let mut visitor = host.visit().await;
    assert_eq!(visitor.ask(PING).await, PONG);
    // An answer larger than what a client may send.
    let answer = visitor.ask(r#"{"t":"rpc","id":1,"m":"history","d":null}"#).await;
    assert_eq!(answer, format!(r#"{{"t":"rpc","id":1,"d":"{}"}}"#, "x".repeat(100_000)));
    host.stop().await;
    within(visitor.connection.closed()).await;
}

#[tokio::test]
async fn a_handler_that_panics_ends_neither_its_visitor_nor_the_listener() {
    fn boom() -> Result<Value> {
        panic!("a handler panicked, as this test wants")
    }
    let room = Channel::new("room")
        .handler(
            "join",
            handler_fn(|conn: Conn, _| async move {
                conn.join(&Value::str("lobby"));
                Ok(Value::Undefined)
            }),
        )
        .handler("boom", handler_fn(|_, _| async { boom() }))
        .handler("present", handler_fn(|conn: Conn, _| async move { Ok(conn.presence(&Value::str("lobby"))) }));
    let host = host(room, 8, Duration::from_secs(4)).await;
    let mut bystander = host.visit().await;
    let mut visitor = host.visit().await;
    let answer = visitor.ask(r#"{"t":"rpc","id":1,"m":"boom","d":null}"#).await;
    assert!(answer.starts_with(r#"{"t":"error","id":1,"#) && answer.contains(r#""status":500"#), "{answer}");
    assert_eq!(visitor.ask(PING).await, PONG);
    assert_eq!(bystander.ask(PING).await, PONG);
    let mut third = host.visit().await;
    let present = third.ask(r#"{"t":"rpc","id":1,"m":"present","d":null}"#).await;
    assert_eq!(present, r#"{"t":"rpc","id":1,"d":[null,null,null]}"#);
    host.stop().await;
}

/// What this process has in memory, where the system says it. The heap profiler's allocator writes every zeroed
/// buffer, also the clients' own of 3 MB each: with it, this says nothing.
fn resident_bytes() -> Option<usize> {
    if cfg!(feature = "memory-profile") {
        return None;
    }
    let pages: usize = std::fs::read_to_string("/proc/self/statm").ok()?.split(' ').nth(1)?.parse().ok()?;
    Some(pages * 4096)
}

#[tokio::test]
async fn clients_without_a_session_hold_little_memory_and_count_like_any_other() {
    const SILENT: usize = 50;
    let host = host(Channel::new("room"), SILENT, Duration::from_secs(60)).await;
    let before = resident_bytes();
    let silent = join_all((0..SILENT).map(|_| host.silent())).await;
    let held = resident_bytes().zip(before).map(|(after, before)| after.saturating_sub(before));
    let most = silent.iter().map(|client| client.taken).max().unwrap();
    println!("{SILENT} silent clients: {most} bytes taken from one, {held:?} bytes of memory for all, theirs included");
    // All streams of a client together: one message of the default size.
    assert!(most as u64 <= REALTIME_MAX_MESSAGE_BYTES, "{most} bytes taken from a client nobody let in");
    assert!(held.is_none_or(|held| held < SILENT * 1_000_000), "{held:?} bytes held for them");
    assert!(host.connect(&format!("{CHANNEL_PREFIX}room"), ORIGIN).await.is_err(), "one more than the listener allows");
    host.stop().await;
}

#[tokio::test]
async fn a_client_that_opens_no_channel_in_time_is_closed_and_makes_room() {
    let host = host(Channel::new("room"), 1, Duration::from_secs(3)).await;
    let path = format!("{CHANNEL_PREFIX}room");
    let silent = host.silent().await;
    assert!(host.connect(&path, ORIGIN).await.is_err(), "the only place is taken");
    let reason = within(silent.connection.closed()).await;
    assert!(matches!(reason, quinn::ConnectionError::ApplicationClosed(_)), "{reason}");
    // The place is free when the last packets of the connection are through.
    let next = within(async {
        loop {
            match host.connect(&path, ORIGIN).await {
                Ok(connection) => return connection,
                Err(_) => sleep(Duration::from_millis(20)).await,
            }
        }
    });
    // This one has a session, and never opens the channel's stream.
    within(next.await.closed()).await;
    host.stop().await;
}

/// A channel whose handlers take a moment, and how often `leave` began and ended, then `work`.
fn slow_room() -> (Channel, Arc<[AtomicUsize; 4]>) {
    let seen: Arc<[AtomicUsize; 4]> = Arc::default();
    let slow = |at: usize| {
        let seen = seen.clone();
        handler_fn(move |conn: Conn, _| {
            let seen = seen.clone();
            async move {
                seen[at].fetch_add(1, Ordering::SeqCst);
                for _ in 0..3 {
                    sleep(Duration::from_millis(10)).await;
                    conn.emit(&Value::str("news"), &Value::Null);
                }
                seen[at + 1].fetch_add(1, Ordering::SeqCst);
                Ok(Value::Undefined)
            }
        })
    };
    (Channel::new("room").handler("leave", slow(0)).handler("work", slow(2)), seen)
}

#[tokio::test]
async fn what_arrived_is_handled_and_leave_runs_to_its_end_when_the_connection_is_over() {
    const GONE: usize = 20;
    const STAYING: usize = 5;
    let (room, seen) = slow_room();
    let counted = |at: usize, count: usize| {
        let seen = &seen;
        within(async move {
            while seen[at].load(Ordering::SeqCst) < count {
                sleep(Duration::from_millis(1)).await;
            }
        })
    };
    let host = host(room, 64, Duration::from_secs(10)).await;
    for gone in 0..GONE {
        let mut visitor = host.visit().await;
        // Three messages in one packet: when the first is handled, all are here.
        visitor.tx.write_all(&frame(r#"{"t":"emit","e":"work","d":null}"#).repeat(3)).await.unwrap();
        counted(2, gone * 3 + 1).await;
        if gone % 2 == 0 {
            // The client goes.
            drop(visitor);
        } else {
            // The listener ends the session.
            let _second = visitor.connection.open_bi().await.unwrap().await.unwrap();
            within(visitor.connection.closed()).await;
        }
        counted(3, gone * 3 + 3).await;
    }
    // Those who are there when the listener stops leave as well.
    let staying = join_all((0..STAYING).map(|_| host.visit())).await;
    host.stop().await;
    let seen: Vec<usize> = seen.iter().map(|n| n.load(Ordering::SeqCst)).collect();
    assert_eq!(seen, [GONE + STAYING, GONE + STAYING, GONE * 3, GONE * 3]);
    drop(staying);
}

#[tokio::test]
async fn a_handler_that_never_ends_keeps_neither_its_session_nor_its_place() {
    let left = Arc::new(Notify::new());
    let leave = left.clone();
    let room = Channel::new("room").handler("forever", handler_fn(|_, _| std::future::pending())).handler(
        "leave",
        handler_fn(move |_, _| {
            leave.notify_one();
            async { Ok(Value::Undefined) }
        }),
    );
    let host = host(room, 1, Duration::from_secs(2)).await;
    for _ in 0..2 {
        // The second one gets the only place.
        let mut visitor = host.visit().await;
        visitor.send(r#"{"t":"emit","e":"forever","d":null}"#).await;
        drop(visitor);
        within(left.notified()).await;
        sleep(Duration::from_millis(100)).await;
    }
    host.stop().await;
}

#[tokio::test]
async fn a_second_stream_or_a_datagram_ends_only_the_session_it_belongs_to() {
    let host = host(Channel::new("room"), 8, Duration::from_secs(4)).await;
    let mut bystander = host.visit().await;
    for extra in ["both ways", "one way", "datagram"] {
        let Visitor { connection, .. } = host.visit().await;
        let _stream = match extra {
            "both ways" => Some(connection.open_bi().await.unwrap().await.unwrap().0),
            "one way" => Some(connection.open_uni().await.unwrap().await.unwrap()),
            _ => {
                connection.send_datagram(b"hello").unwrap();
                None
            }
        };
        within(connection.closed()).await;
    }
    assert_eq!(bystander.ask(PING).await, PONG);
    host.stop().await;
}

/// More bytes both ways than any window holds, and more answers than may wait for a client. The calls wait for that.
#[tokio::test]
async fn a_long_burst_of_large_messages_arrives_whole_and_in_order() {
    const MESSAGES: usize = 60;
    let room = Channel::new("room").handler("echo", handler_fn(|_, data: Value| async move { Ok(data) }));
    let host = host(room, 8, Duration::from_secs(4)).await;
    let Visitor { connection: _connection, mut tx, mut rx } = host.visit().await;
    let filler = "x".repeat(60_000);
    let sending = async {
        for id in 1..=MESSAGES {
            let call = format!(r#"{{"t":"rpc","id":{id},"m":"echo","d":"{id} {filler}"}}"#);
            tx.write_all(&frame(&call)).await.unwrap();
        }
    };
    let reading = async {
        for id in 1..=MESSAGES {
            assert_eq!(read(&mut rx).await, format!(r#"{{"t":"rpc","id":{id},"d":"{id} {filler}"}}"#));
        }
    };
    within(async { tokio::join!(sending, reading) }).await;
    host.stop().await;
}

#[tokio::test]
async fn a_client_that_ends_its_stream_still_hears_every_answer() {
    const CALLS: usize = 20;
    let room = Channel::new("room").handler("echo", handler_fn(|_, data: Value| async move { Ok(data) }));
    let host = host(room, 8, Duration::from_secs(4)).await;
    let filler = "x".repeat(30_000);
    let call = |id| frame(&format!(r#"{{"t":"rpc","id":{id},"m":"echo","d":"{filler}"}}"#));
    let calls: Vec<u8> = (1..=CALLS).flat_map(call).collect();
    for _ in 0..10 {
        let Visitor { connection: _connection, mut tx, mut rx } = host.visit().await;
        let sending = async {
            tx.write_all(&calls).await.unwrap();
            let _ = tx.finish().await;
        };
        let reading = async {
            for id in 1..=CALLS {
                assert!(read(&mut rx).await.starts_with(&format!(r#"{{"t":"rpc","id":{id},"#)));
            }
        };
        within(async { tokio::join!(sending, reading) }).await;
    }
    host.stop().await;
}
