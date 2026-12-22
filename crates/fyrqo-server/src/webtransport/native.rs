//! A dedicated HTTP/3 endpoint for channel sessions. wtransport owns QUIC, TLS and CONNECT.

use crate::Server;
use fyrqo::defaults::CHANNEL_PREFIX;
use fyrqo::realtime::{WebTransport, WebTransportUpgrade};
use http::{StatusCode, Uri, header, uri::Authority};
use std::future::Future;
use std::io::{self, ErrorKind};
use std::net::{SocketAddr, UdpSocket};
use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinSet;
use tokio::time::timeout;
pub use wtransport::Identity;
use wtransport::endpoint::{IncomingSession, SessionRequest, endpoint_side};
use wtransport::{Connection, Endpoint, ServerConfig};

/// Explicit limits and trust boundary of one dedicated UDP listener.
pub struct Policy {
    /// The public endpoint's HTTPS authority, including a nonstandard port.
    pub authority: Authority,
    /// Exact browser origins allowed to connect. Missing and opaque origins fail closed.
    pub origins: Vec<String>,
    /// Total running and handshaking sessions. Excess connections are refused before spawning.
    pub max_sessions: usize,
    /// Bounds admission and opening the first stream, then bounds the channel preface.
    pub handshake_timeout: Duration,
    /// Maximum QUIC idle time.
    pub idle_timeout: Duration,
}

/// A native WebTransport endpoint on a dedicated socket. It never shares an HTTP/3 listener.
pub struct Listener {
    endpoint: Endpoint<endpoint_side::Server>,
    policy: Arc<Policy>,
}

impl Listener {
    /// Bind a local UDP socket using a PEM-backed server identity and the host's policy.
    pub fn new(socket: UdpSocket, identity: Identity, policy: Policy) -> io::Result<Self> {
        if policy.max_sessions == 0
            || policy.handshake_timeout.is_zero()
            || policy.idle_timeout.is_zero()
            || policy.authority.as_str().contains('@')
            || policy.origins.is_empty()
            || policy.origins.iter().any(|origin| {
                !origin.parse::<Uri>().is_ok_and(|uri| {
                    matches!(uri.scheme_str(), Some("https" | "http"))
                        && uri.authority().is_some_and(|a| !a.as_str().contains('@'))
                        && uri.path() == "/"
                        && uri.query().is_none()
                        && !origin.ends_with('/')
                })
            })
        {
            return Err(io::Error::new(ErrorKind::InvalidInput, "invalid WebTransport policy"));
        }
        socket.set_nonblocking(true)?;
        let config = ServerConfig::builder()
            .with_bind_socket(socket)
            .with_identity(identity)
            .max_idle_timeout(Some(policy.idle_timeout))
            .map_err(|_| io::Error::new(ErrorKind::InvalidInput, "invalid WebTransport idle timeout"))?
            .build();
        Ok(Self { endpoint: Endpoint::server(config)?, policy: Arc::new(policy) })
    }

    /// The actual UDP address, including the OS-assigned port when bound to port zero.
    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.endpoint.local_addr()
    }

    /// Accept until shutdown, then terminate connections and release all channel registrations.
    /// The caller owns the shared server's application start and stop hooks.
    pub async fn run(self, server: Arc<Server>, shutdown: impl Future<Output = ()>) -> io::Result<()> {
        let mut tasks = JoinSet::new();
        tokio::pin!(shutdown);
        loop {
            tokio::select! {
                biased;
                _ = &mut shutdown => break,
                result = tasks.join_next(), if !tasks.is_empty() => {
                    if let Some(Err(error)) = result {
                        return Err(io::Error::other(error));
                    }
                }
                incoming = self.endpoint.accept() => {
                    if server.draining() || tasks.len() >= self.policy.max_sessions {
                        incoming.refuse();
                    } else if !incoming.remote_address_validated() {
                        incoming.retry();
                    } else {
                        tasks.spawn(session(incoming, server.clone(), self.policy.clone()));
                    }
                }
            }
        }
        self.endpoint.close(0u32.into(), b"shutting down");
        tasks.shutdown().await;
        let _ = timeout(self.policy.handshake_timeout, self.endpoint.wait_idle()).await;
        Ok(())
    }
}

/// Construct a channel GET only from the authenticated transport metadata. Never forward
/// proxy credentials, private channel headers or a client-supplied Host/Upgrade.
fn request(session: &SessionRequest, policy: &Policy) -> Option<fyrqo::Request> {
    let origin = session.origin()?;
    if !session.authority().eq_ignore_ascii_case(policy.authority.as_str())
        || !policy.origins.iter().any(|allowed| allowed == origin)
    {
        return None;
    }
    let uri = Uri::builder()
        .scheme("https")
        .authority(policy.authority.clone())
        .path_and_query(session.path())
        .build()
        .ok()?;
    let name = uri.path().strip_prefix(CHANNEL_PREFIX)?;
    let decoded = fyrqo::router::decode_uri_component(name).ok()?;
    if name.contains('/')
        || decoded.contains('\\')
        || decoded.chars().any(char::is_control)
        || decoded.split('/').any(|segment| matches!(segment, "" | "." | ".."))
    {
        return None;
    }
    let mut get = http::Request::get(uri)
        .version(http::Version::HTTP_3)
        .header(header::HOST, policy.authority.as_str())
        .header(header::ORIGIN, origin);
    for name in [header::AUTHORIZATION, header::COOKIE, header::USER_AGENT] {
        if let Some(value) = session.headers().get(name.as_str()) {
            get = get.header(name, value);
        }
    }
    let mut request = get.body(fyrqo::Body::Empty).ok()?;
    request.extensions_mut().insert(WebTransport);
    Some(request)
}

async fn admit(
    incoming: IncomingSession,
    server: &Server,
    policy: &Policy,
) -> Option<(Connection, fyrqo::Response, wtransport::RecvStream, wtransport::SendStream)> {
    let session = incoming.await.ok()?;
    let Some(req) = request(&session, policy) else {
        session.forbidden().await;
        return None;
    };
    let remote = session.remote_address().ip().to_string();
    let response = server.fetch(req, Some(remote)).await;
    if response.status() != StatusCode::NO_CONTENT || response.extensions().get::<WebTransportUpgrade>().is_none() {
        match response.status() {
            StatusCode::NOT_FOUND => session.not_found().await,
            StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE => session.too_many_requests().await,
            _ => session.forbidden().await,
        }
        return None;
    }
    let connection = session.accept().await.ok()?;
    let (send, recv) = connection.accept_bi().await.ok()?;
    Some((connection, response, recv, send))
}

async fn session(incoming: IncomingSession, server: Arc<Server>, policy: Arc<Policy>) {
    let limit = policy.handshake_timeout;
    let Ok(Some((connection, mut response, recv, send))) = timeout(limit, admit(incoming, &server, &policy)).await
    else {
        return;
    };
    // A channel has exactly one ordered stream. A second stream or datagram ends this session.
    tokio::select! {
        _ = super::serve(&mut response, recv, send, limit) => {}
        _ = connection.accept_bi() => {}
        _ = connection.accept_uni() => {}
        _ = connection.receive_datagram() => {}
        _ = connection.closed() => {}
    }
    connection.close(0u32.into(), b"channel closed");
}

#[cfg(test)]
mod tests {
    use super::*;
    use fyrqo::realtime::{Channel, RealtimeOptions, Transport};
    use std::time::SystemTime;
    use tokio::io::AsyncWriteExt;
    use wtransport::ClientConfig;
    use wtransport::endpoint::ConnectOptions;
    use wtransport::error::ConnectingError;
    use wtransport::tls::{Certificate, CertificateChain, PrivateKey};

    #[tokio::test]
    async fn native_connect_checks_origin_and_drives_channel_over_quic() {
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
        let origin = "https://example.test";
        let policy = Policy {
            authority: addr.to_string().parse().unwrap(),
            origins: vec![origin.into()],
            max_sessions: 8,
            handshake_timeout: Duration::from_secs(4),
            idle_timeout: Duration::from_secs(10),
        };
        let listener = Listener::new(socket, identity, policy).unwrap();
        assert_eq!(listener.local_addr().unwrap(), addr);
        let app = fyrqo::App::builder()
            .options(fyrqo::AppOptions {
                trusted_origins: vec![origin.into()],
                realtime: Some(RealtimeOptions {
                    transports: Some(vec![Transport::Webtransport]),
                    ..Default::default()
                }),
                ..Default::default()
            })
            .channel(Channel::new("chat"))
            .build()
            .unwrap();
        let server = Arc::new(Server::new(Arc::new(app), Default::default()));
        assert!(server.start().await);
        let (end, stop) = tokio::sync::oneshot::channel();
        let running = tokio::spawn(listener.run(server, async move {
            let _ = stop.await;
        }));
        let config = ClientConfig::builder()
            .with_bind_address("127.0.0.1:0".parse().unwrap())
            .with_server_certificate_hashes([pin])
            .build();
        let client = Endpoint::client(config).unwrap();
        let connect = |path: &str, from: &str| {
            ConnectOptions::builder(format!("https://{addr}{path}")).add_header("origin", from).build()
        };
        timeout(Duration::from_secs(15), async {
            let path = format!("{CHANNEL_PREFIX}chat?room=demo");
            for refused in [connect(&path, "https://other.test"), connect("/admin", origin)] {
                assert!(matches!(client.connect(refused).await, Err(ConnectingError::SessionRejected)));
            }
            let connection = client.connect(connect(&path, origin)).await.unwrap();
            let (mut tx, mut rx) = connection.open_bi().await.unwrap().await.unwrap();
            tx.write_u32(0).await.unwrap();
            let hello = super::super::read_frame(&mut rx, 1024).await.unwrap();
            assert!(hello.contains(r#""hello""#));
            super::super::write_frame(&mut tx, r#"{"t":"ping"}"#, 1024).await.unwrap();
            assert_eq!(super::super::read_frame(&mut rx, 1024).await.unwrap(), r#"{"t":"pong"}"#);
            end.send(()).unwrap();
            connection.closed().await;
            running.await.unwrap().unwrap();
        })
        .await
        .unwrap();
    }
}
