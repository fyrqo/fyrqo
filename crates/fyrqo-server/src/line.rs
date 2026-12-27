//! The requests of one HTTP/1.1 or HTTP/2 connection, from hyper to the server and back.

use crate::connections::{AtWork, Busy, Held, Leaving};
use crate::http2::Sent;
use crate::idle::{Open, OpenStreams};
use crate::platform::ServerPlatform;
use crate::server::{Conn, Server};
use fyrqo::app::Direct;
use fyrqo::defaults as d;
use fyrqo::{Body, Response};
use http::header;
use http::request::Parts;
use hyper::body::{Body as _, Incoming};
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio::time::{Instant, Sleep};

/// An answer as hyper takes it.
type Out = http::Response<Sent>;

/// What the requests of a connection have in common. Each has it from the connection, so that it writes to no counter
/// that other processors write to (`fyrqo::near`).
pub(crate) struct Line {
    srv: Arc<Server>,
    conn: Conn,
    request_timeout: Duration,
    /// Over TLS: an HTTP/1.1 request's URL is `https` (its request line has no scheme), and with HTTP/3 on, each answer
    /// says where to find it (`Alt-Svc`).
    secure: Option<Option<http::HeaderValue>>,
    streams: OpenStreams,
    limit: Option<(Arc<Held>, Leaving)>,
    runs: Arc<Semaphore>,
    /// The platform of its requests that only read, made with the first one that goes straight to its route.
    platform: OnceLock<Arc<ServerPlatform>>,
}

/// What an answer takes along until it is out.
struct Leaves {
    version: http::Version,
    stream: Option<Open>,
    busy: Option<Busy>,
}

impl Line {
    pub(crate) fn new(
        srv: Arc<Server>,
        conn: Conn,
        request_timeout: Duration,
        secure: Option<Option<http::HeaderValue>>,
        (streams, limit): (OpenStreams, Option<(Arc<Held>, Leaving)>),
    ) -> Line {
        let (runs, platform) = (crate::visitor::runs(), OnceLock::new());
        Line { srv, conn, request_timeout, secure, streams, limit, runs, platform }
    }

    /// Answers a request.
    // What it needs is found before there is a future, which would have to have room for the rest as well.
    pub(crate) fn answer(
        self: Arc<Self>,
        request: hyper::Request<Incoming>,
    ) -> impl Future<Output = Result<Out, Infallible>> + Send {
        let busy = self.limit.as_ref().map(|(held, _)| held.begin());
        let leaves = Leaves { version: request.version(), stream: self.streams.open(request.version()), busy };
        let work = match self.straight(&request, &leaves) {
            Some(route) => {
                let (mut parts, body) = request.into_parts();
                fyrqo::http_rules::one_line_each(&mut parts.headers);
                Ok((route, parts, incoming_body(body, self.request_timeout), leaves))
            }
            // Its future is far larger.
            None => Err(Box::pin(self.clone().with_all(request, leaves))),
        };
        async move {
            Ok(match work {
                Ok((route, parts, body, mut leaves)) => {
                    let response = if parts.method == http::Method::GET {
                        let platform = self.platform.get_or_init(|| Arc::new(self.srv.platform_of(&self.conn, None)));
                        self.srv.straight_to(route, (parts, body), self.scheme(), platform.clone()).await
                    } else {
                        Box::pin(self.changing(route, parts, body)).await
                    };
                    // None of these asks for a WebSocket.
                    let sockets = &self.srv.sockets;
                    let response = crate::ws::finish_upgrade(response, None, None, sockets, &mut leaves.busy);
                    self.sent(response, leaves)
                }
                Err(answer) => answer.await,
            })
        }
    }

    fn scheme(&self) -> &'static str {
        if self.secure.is_some() { "https" } else { "http" }
    }

    /// The route of a request that has nothing to it but its path: what else a server looks at is not there.
    fn straight(&self, request: &hyper::Request<Incoming>, leaves: &Leaves) -> Option<Arc<Direct>> {
        let (uri, headers) = (request.uri(), request.headers());
        let conn = &self.conn;
        let own = conn.admin || conn.behind || leaves.busy.as_ref().is_some_and(|busy| busy.over);
        // hyper puts there what a request to upgrade needs, and nothing for another.
        if own || uri.authority().is_some() || !request.extensions().is_empty() {
            return None;
        }
        let route = self.srv.straight()?.find(request.method(), uri.path())?;
        let host = headers.get(header::HOST)?.to_str().ok()?;
        let plain = headers.len() == headers.keys_len()
            && conn.known.is(host)
            && !headers.contains_key(header::SEC_WEBSOCKET_KEY)
            && (request.method() != http::Method::GET || !headers.contains_key(&crate::visitor::IDEMPOTENCY_KEY));
        plain.then(|| route.clone())
    }

    /// The answer to a request that may change something ([`crate::visitor::to_its_end`]).
    async fn changing(self: &Arc<Self>, route: Arc<Direct>, parts: Parts, body: Body) -> Response {
        let line = self.clone();
        let request = http::Request::from_parts(parts, body);
        crate::visitor::in_its_place(&self.runs, &self.srv.tasks, request, |request, gone| async move {
            let platform = Arc::new(line.srv.platform_of(&line.conn, gone));
            line.srv.straight_to(route, request.into_parts(), line.scheme(), platform).await
        })
        .await
    }

    /// Answers a request with everything that a server may have to do for one.
    async fn with_all(self: Arc<Self>, mut request: hyper::Request<Incoming>, mut leaves: Leaves) -> Out {
        let mut conn = Conn { over: leaves.busy.as_ref().is_some_and(|b| b.over), ..self.conn.clone() };
        let on_upgrade = (!request.extensions().is_empty()).then(|| hyper::upgrade::on(&mut request));
        let socket = crate::ws::Asked::of(request.headers());
        let (mut parts, body) = request.into_parts();
        if self.secure.is_some() && parts.uri.scheme().is_none() {
            parts.uri = https_uri(&parts);
        }
        if conn.behind {
            let peer = parts.headers.remove(d::PEER_HEADER);
            conn.remote = peer.and_then(|peer| Some(peer.to_str().ok()?.to_string())).filter(|peer| !peer.is_empty());
        }
        let mut request = http::Request::from_parts(parts, incoming_body(body, self.request_timeout));
        let response = self.srv.answer(&mut request, &mut conn, &self.runs).await;
        let response = crate::ws::finish_upgrade(response, socket, on_upgrade, &self.srv.sockets, &mut leaves.busy);
        self.sent(response, leaves)
    }

    fn sent(&self, mut response: Response, Leaves { version, stream, busy }: Leaves) -> Out {
        if let Some(Some(alt)) = &self.secure {
            response.headers_mut().insert(header::ALT_SVC, alt.clone());
        }
        let busy: AtWork = match self.limit.as_ref().filter(|_| version != http::Version::HTTP_2) {
            Some((_, leaving)) => leaving.after(busy),
            None => busy.into(),
        };
        response.map(|body| Sent::new(body, version, stream, busy))
    }
}

/// An origin-form URI (`/path`) as `https://<Host>/path`; the URI as it was when `Host` is missing or not valid.
fn https_uri(parts: &http::request::Parts) -> http::Uri {
    let host = parts.headers.get(http::header::HOST).and_then(|h| h.to_str().ok());
    let path = parts.uri.path_and_query().map_or("/", |p| p.as_str());
    host.and_then(|h| http::Uri::builder().scheme("https").authority(h).path_and_query(path).build().ok())
        .unwrap_or_else(|| parts.uri.clone())
}

/// Why a body ended early: its visitor left, or sent bytes that are no body.
fn broken(e: hyper::Error) -> fyrqo::body::BoxError {
    let io = std::error::Error::source(&e).and_then(|e| e.downcast_ref::<std::io::Error>());
    match io.map(std::io::Error::kind) {
        Some(std::io::ErrorKind::InvalidInput | std::io::ErrorKind::InvalidData) => fyrqo::body::MALFORMED.into(),
        _ => Box::new(e),
    }
}

fn incoming_body(body: Incoming, request_timeout: Duration) -> Body {
    // Most requests have none.
    if body.is_end_stream() {
        return Body::Empty;
    }
    Body::stream(Arriving { body, until: Instant::now() + request_timeout, timer: None })
}

/// The body of a request as it comes in, which has to be there by a time.
struct Arriving {
    body: Incoming,
    until: Instant,
    /// Only where a piece is waited for: the first ones are often there.
    timer: Option<Pin<Box<Sleep>>>,
}

impl futures_util::Stream for Arriving {
    type Item = Result<bytes::Bytes, fyrqo::body::BoxError>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        while let Poll::Ready(frame) = Pin::new(&mut self.body).poll_frame(cx) {
            match frame.map(|frame| frame.map(hyper::body::Frame::into_data)) {
                Some(Ok(Ok(data))) => return Poll::Ready(Some(Ok(data))),
                // Trailers: nobody reads them.
                Some(Ok(Err(_))) => {}
                Some(Err(e)) => return Poll::Ready(Some(Err(broken(e)))),
                None => return Poll::Ready(None),
            }
        }
        let until = self.until;
        let timer = self.timer.get_or_insert_with(|| Box::pin(tokio::time::sleep_until(until)));
        timer.as_mut().poll(cx).map(|()| Some(Err(fyrqo::body::TOO_SLOW.into())))
    }
}
