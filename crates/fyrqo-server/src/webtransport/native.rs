//! A dedicated HTTP/3 endpoint for channel sessions: who may connect, how many, and how much one of them may hold.

use super::http3::{self, Session};
use crate::Server;
use fyrqo::defaults::{CHANNEL_PREFIX, REALTIME_MAX_MESSAGE_BYTES, REALTIME_MAX_QUEUED_BYTES};
use fyrqo::realtime::{WebTransport, WebTransportUpgrade};
use http::{StatusCode, Uri, header, uri::Authority};
use std::future::Future;
use std::io::{self, ErrorKind};
use std::net::{SocketAddr, UdpSocket};
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};
pub use wtransport::Identity;
use wtransport::ServerConfig;
use wtransport::proto::session::{SessionRequest, SessionResponse};
use wtransport::quinn::{
    Connection, Endpoint, EndpointConfig, Incoming, RecvStream, SendStream, TokioRuntime, TransportConfig, VarInt,
};

/// Explicit limits and trust boundary of one dedicated UDP listener.
pub struct Policy {
    /// The public endpoint's HTTPS authority, including a nonstandard port.
    pub authority: Authority,
    /// Exact browser origins allowed to connect. Missing and opaque origins fail closed.
    pub origins: Vec<String>,
    /// Connections at one time, each from its first packet to its end. More are refused.
    pub max_sessions: usize,
    /// How long a client may take to be admitted and open its stream, and once more to send the first bytes on it.
    /// Later its connection is closed. The end of a session has as long for each of its steps.
    pub handshake_timeout: Duration,
    /// Maximum QUIC idle time.
    pub idle_timeout: Duration,
}

/// A native WebTransport endpoint on a dedicated socket. It never shares an HTTP/3 listener.
pub struct Listener {
    endpoint: Endpoint,
    policy: Arc<Policy>,
}

fn window(bytes: u64) -> VarInt {
    VarInt::from_u64(bytes).unwrap_or(VarInt::MAX)
}

/// All streams of a client nobody has let in share room for one message.
const STRANGER_BYTES: u64 = REALTIME_MAX_MESSAGE_BYTES;
/// The channel's stream may then have as much waiting as may wait for the client on the way out. The room for one
/// message stays beside it: a client that leaves says so on another stream, however full the channel's is.
const VISITOR_BYTES: u64 = REALTIME_MAX_QUEUED_BYTES + REALTIME_MAX_MESSAGE_BYTES;

/// What a client can make the server hold.
fn limits(policy: &Policy) -> io::Result<TransportConfig> {
    let invalid = |_| io::Error::new(ErrorKind::InvalidInput, "invalid WebTransport idle timeout");
    let mut limits = TransportConfig::default();
    limits
        .max_idle_timeout(Some(policy.idle_timeout.try_into().map_err(invalid)?))
        .max_concurrent_bidi_streams(http3::BIDI_STREAMS.into())
        .max_concurrent_uni_streams(http3::UNI_STREAMS.into())
        .datagram_receive_buffer_size(Some(http3::DATAGRAM_BYTES))
        .receive_window(window(STRANGER_BYTES))
        .stream_receive_window(window(REALTIME_MAX_QUEUED_BYTES))
        .send_window(REALTIME_MAX_QUEUED_BYTES);
    Ok(limits)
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
        // Only TLS and the limits are taken from it: the endpoint gets its socket below.
        let config = ServerConfig::builder().with_bind_default(0).with_custom_transport(identity, limits(&policy)?);
        let config = config.build().quic_config().clone();
        let endpoint = Endpoint::new(EndpointConfig::default(), Some(config), socket, Arc::new(TokioRuntime))?;
        Ok(Self { endpoint, policy: Arc::new(policy) })
    }

    /// The actual UDP address, including the OS-assigned port when bound to port zero.
    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.endpoint.local_addr()
    }

    /// Accept until shutdown, then close every connection. The handlers that run may take as long as a handshake to
    /// end, and then `leave` as well. The caller owns the shared server's application start and stop hooks.
    pub async fn run(self, server: Arc<Server>, shutdown: impl Future<Output = ()>) -> io::Result<()> {
        let mut tasks = JoinSet::new();
        tokio::pin!(shutdown);
        loop {
            tokio::select! {
                biased;
                _ = &mut shutdown => break,
                result = tasks.join_next(), if !tasks.is_empty() => {
                    // A connection that failed ends alone: the other visitors keep the listener.
                    if let Some(Err(error)) = result {
                        eprintln!("[fyrqo] a WebTransport connection failed: {error}");
                    }
                }
                incoming = self.endpoint.accept() => {
                    let Some(incoming) = incoming else {
                        return Err(io::Error::new(ErrorKind::NotConnected, "the WebTransport socket failed"));
                    };
                    // `leave` may outlive its connection, and a closed connection its task by a few packets.
                    let open = tasks.len().max(self.endpoint.open_connections());
                    if server.draining() || open >= self.policy.max_sessions {
                        incoming.refuse();
                    } else if incoming.remote_address_validated() {
                        tasks.spawn(visit(incoming, server.clone(), self.policy.clone()));
                    } else {
                        let _ = incoming.retry();
                    }
                }
            }
        }
        self.endpoint.close(0u32.into(), b"shutting down");
        let _ = timeout(self.policy.handshake_timeout.saturating_mul(2), async {
            while tasks.join_next().await.is_some() {}
            self.endpoint.wait_idle().await;
        })
        .await;
        tasks.shutdown().await;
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
        if let Some(value) = session.get(name.as_str()) {
            get = get.header(name, value);
        }
    }
    let mut request = get.body(fyrqo::Body::Empty).ok()?;
    request.extensions_mut().insert(WebTransport);
    Some(request)
}

/// The session, the application's answer and the channel's stream of a client that may connect.
async fn admit(
    connection: &Connection,
    server: &Server,
    policy: &Policy,
) -> Option<(Session, fyrqo::Response, SendStream, RecvStream)> {
    let mut session = Session::accept(connection).await?;
    let Some(req) = request(&session.request, policy) else {
        session.refuse(SessionResponse::forbidden()).await;
        return None;
    };
    let remote = connection.remote_address().ip().to_string();
    let response = server.fetch(req, Some(remote)).await;
    if response.status() != StatusCode::NO_CONTENT || response.extensions().get::<WebTransportUpgrade>().is_none() {
        let refusal = match response.status() {
            StatusCode::NOT_FOUND => SessionResponse::not_found(),
            StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE => SessionResponse::too_many_requests(),
            _ => SessionResponse::forbidden(),
        };
        session.refuse(refusal).await;
        return None;
    }
    connection.set_receive_window(window(VISITOR_BYTES));
    session.answer(SessionResponse::ok()).await?;
    let (send, recv) = session.stream(connection).await?;
    Some((session, response, send, recv))
}

/// One connection, from its first packet to its end.
async fn visit(incoming: Incoming, server: Arc<Server>, policy: Arc<Policy>) {
    let limit = policy.handshake_timeout;
    let mut late = pin!(sleep(limit));
    let accepted = tokio::select! {
        accepted = incoming.into_future() => accepted,
        () = &mut late => return,
    };
    let Ok(connection) = accepted else { return };
    let mut beside = pin!(http3::beside(&connection));
    let admitted = tokio::select! {
        admitted = admit(&connection, &server, &policy) => admitted,
        () = &mut beside => None,
        () = &mut late => None,
    };
    let Some((mut session, mut response, send, recv)) = admitted else { return };
    // A channel has exactly one ordered stream. A second stream or a datagram ends this session, as its client can.
    let mut over = pin!(async {
        tokio::select! {
            () = &mut beside => {}
            () = session.ended() => {}
            _ = connection.accept_bi() => {}
        }
        connection.close(0u32.into(), b"channel closed");
    });
    let served = super::serve_until(&mut response, recv, send, limit, &mut over).await;
    if served.is_ok() && connection.close_reason().is_none() {
        // The stream has ended. Its client reads the rest of it, and then ends the session.
        let _ = timeout(limit, over).await;
    }
}
