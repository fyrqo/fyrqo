//! One request, from its connection to its answer. What only some servers do with a request (a record of it, a file, a
//! proxy's word) has a function of its own, which the others do not enter.

use super::{Conn, LogEntry, Server, now_iso, search_of, too_large};
use crate::capacity::Permit;
use crate::files::{serve_file, wants_whole};
use crate::platform::ServerPlatform;
use crate::proxy::{Trust, client_address, trusted_forwarded, valid_host};
use crate::visitor::while_here;
use bytes::Bytes;
use futures_util::{FutureExt, StreamExt};
use fyrqo::defaults as d;
use fyrqo::{Body, Platform, Request, Response};
use http::uri::{Authority, Scheme};
use http::{HeaderValue, header};
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

/// The host that the last request of a connection named: the next one names it as well, and it is read once.
#[derive(Clone, Debug, Default)]
pub(crate) struct Known(Arc<Mutex<Option<Authority>>>);

impl Known {
    /// Whether `host` is a host.
    pub(crate) fn is(&self, host: &str) -> bool {
        let same = |known: &Option<Authority>| known.as_ref().is_some_and(|known| known.as_str() == host);
        self.0.lock().is_ok_and(|known| same(&known)) || self.read(host).is_some()
    }

    /// `host` as an address has it; `None` when it is none.
    fn read(&self, host: &str) -> Option<Authority> {
        let mut known = self.0.lock().ok()?;
        if let Some(same) = known.as_ref().filter(|known| known.as_str() == host) {
            return Some(same.clone());
        }
        let read = authority(host)?;
        *known = Some(read.clone());
        Some(read)
    }
}

fn authority(host: &str) -> Option<Authority> {
    Authority::try_from(host).ok().filter(|_| valid_host(host))
}

/// What the server makes of a request as it comes.
struct Received {
    /// `server.requestId`.
    id: Option<String>,
    /// It names a host, and one alone.
    placed: bool,
}

impl Server {
    /// Handles one request. `remote`: the socket peer address.
    pub async fn fetch(&self, request: Request, remote: Option<String>) -> Response {
        self.fetch_on(request, Conn { remote, ..Conn::default() }).await
    }

    /// Handles one request that came on `conn`.
    pub async fn fetch_on(&self, mut request: Request, mut conn: Conn) -> Response {
        self.fetch_from(&mut request, &mut conn).await
    }

    /// The same, of a request that its caller keeps until the app takes it: each future that had it as its own would be
    /// as much larger.
    pub(crate) async fn fetch_from(&self, request: &mut Request, conn: &mut Conn) -> Response {
        let _inflight = self.inflight.begin();
        // `Server-Timing` for this request; the phases are measured for it, and for every request with `slow`.
        let timed = crate::observe::timing_allowed(self.profile.as_ref(), request.headers());
        // The route is asked for only where it is used: nothing extra on a response nobody counts or logs.
        let route = self.metrics.is_some() || self.telemetry.is_some() || self.logs.is_some() || self.slow().is_some();
        let response = if route || timed {
            Box::pin(self.recorded(request, conn, route, timed)).await
        } else {
            let client = Client::of(self, request);
            let received = self.receive(request, conn);
            let mut response = self.respond(request, conn, &received, None).await;
            crate::observe::untell(&mut response);
            self.dressed(response, &client, received.id.as_deref(), conn.over).await
        };
        self.until_sent(response)
    }

    /// `profile.slow`: requests that take longer are logged.
    fn slow(&self) -> Option<f64> {
        self.profile.as_ref().and_then(|p| p.slow)
    }

    /// Answers a request, and tells those who record it: the metrics, the exporter, the logs, `Server-Timing`.
    async fn recorded(&self, request: &mut Request, conn: &mut Conn, route_used: bool, timed: bool) -> Response {
        let method = request.method().clone();
        let client = Client::of(self, request);
        let trace = self.telemetry.as_ref().map(|t| {
            let header = request.headers().get("traceparent").and_then(|v| v.to_str().ok());
            Arc::new(crate::trace::trace_for(header, t.sample))
        });
        let span_start = trace.as_ref().map(|_| crate::otlp::now_nanos());
        let span_facts = trace.as_ref().map(|_| {
            let h = request.headers();
            // Each byte is a character, as `fetch` reads a header.
            let text =
                |k| h.get(k).map(|v: &HeaderValue| v.as_bytes().iter().map(|&b| char::from(b)).collect::<String>());
            (
                request.uri().scheme_str().unwrap_or("http").to_string(),
                text(header::HOST).unwrap_or_default(),
                text(header::USER_AGENT),
            )
        });
        let slow = self.slow();
        let observe = fyrqo::timing::Observe { route: route_used, timing: timed || slow.is_some() };
        let started = std::time::Instant::now();
        let took = || started.elapsed().as_secs_f64();
        // For the logs and the metrics.
        let path = request.uri().path_and_query().map_or("/", |target| target.as_str());
        // A `?` with nothing behind it is no search, as in `URL`.
        let path = if request.uri().query() == Some("") { path.trim_end_matches('?') } else { path }.to_string();
        let received = self.receive(request, conn);
        let ip = conn.remote.clone();
        let mut response = self.respond(request, conn, &received, Some((trace.clone(), observe))).await;
        let id = received.id;
        let (route, entries) = crate::observe::told(&mut response);
        if let (Some(t), Some(tr), Some((scheme, host, agent))) = (&self.telemetry, &trace, span_facts)
            && response.status() != http::StatusCode::SWITCHING_PROTOCOLS
        {
            let status = response.status().as_u16();
            let mut attributes = vec![("http.request.method", serde_json::json!(method.as_str()))];
            if !route.is_empty() {
                attributes.push(("http.route", serde_json::json!(route)));
            }
            attributes.extend([
                ("url.path", serde_json::json!(path.split('?').next().unwrap_or(&path))),
                ("url.scheme", serde_json::json!(scheme)),
                ("server.address", serde_json::json!(host.rsplit_once(':').map_or(host.as_str(), |(h, _)| h))),
                ("http.response.status_code", serde_json::json!(status)),
            ]);
            if let Some(ip) = &ip {
                attributes.push(("client.address", serde_json::json!(ip)));
            }
            if let Some(a) = agent {
                attributes.push(("user_agent.original", serde_json::json!(a)));
            }
            t.exporter.record(crate::otlp::ServerSpan {
                trace: fyrqo::trace::TraceContext::clone(tr),
                // OpenTelemetry's HTTP conventions: `{method} {route}` when a route matched.
                name: if route.is_empty() { method.to_string() } else { format!("{method} {route}") },
                start: span_start.unwrap_or_default(),
                end: crate::otlp::now_nanos(),
                attributes,
                error: status >= 500,
            });
        }
        let mut response = self.dressed(response, &client, id.as_deref(), conn.over).await;
        if let Some(m) = &self.metrics {
            let bare = path.split('?').next().unwrap_or(&path);
            // The checks themselves are not traffic, and an upgraded WebSocket is not a response.
            let check = self.metrics_path.as_ref().is_some_and(|(mp, _)| bare == mp)
                || self.profile.as_ref().is_some_and(|p| bare == p.path)
                || Some(bare) == self.health_path.as_deref()
                || Some(bare) == self.ready_path.as_deref();
            if !check && response.status() != http::StatusCode::SWITCHING_PROTOCOLS {
                let cache = response.headers().get(fyrqo::defaults::CACHE_STATE_HEADER).and_then(|v| v.to_str().ok());
                m.observe(method.as_str(), &route, response.status().as_u16(), took(), cache);
            }
        }
        let ms = took() * 1000.0;
        if timed {
            crate::observe::add_server_timing(&mut response, &entries, ms);
        }
        let status = response.status().as_u16();
        if let Some(limit) = slow
            && ms > limit
        {
            let path = self.log_path(&path);
            let e = crate::observe::SlowEntry::new(now_iso(), id.clone(), method.as_str(), path, &route, status);
            (self.slow_log)(&e.with_times(&entries, ms));
        }
        if let Some(log) = &self.logs {
            log(&LogEntry {
                time: now_iso(),
                id,
                method: method.to_string(),
                path: self.log_path(&path),
                route: (!route.is_empty()).then_some(route),
                status,
                ms: (ms * 10.0).round() / 10.0,
                ip,
                runtime: "rust",
                trace_id: trace.as_ref().map(|t| t.trace_id.clone()),
                span_id: trace.as_ref().map(|t| t.span_id.clone()),
            });
        }
        response
    }

    /// An answer as this server sends each: compressed, with the request's id.
    async fn dressed(&self, mut response: Response, client: &Client, id: Option<&str>, over: bool) -> Response {
        #[cfg(feature = "compression")]
        if let (Some(c), Some((method, headers))) = (&self.compressor, &client.0) {
            response = c.compress(method, headers, response).await;
        }
        #[cfg(not(feature = "compression"))]
        let Client() = client;
        if let (Some(id), Some(h)) = (id, &self.id_header)
            && let (Ok(k), Ok(v)) = (http::HeaderName::try_from(h.as_str()), HeaderValue::from_str(id))
        {
            response.headers_mut().insert(k, v);
        }
        self.closing(response, over)
    }

    /// An answer that ends its connection, when that has to end.
    pub(super) fn closing(&self, mut response: Response, over: bool) -> Response {
        if self.draining() || over {
            response.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
        }
        response
    }

    /// Reads who sends a request, and to where. `conn.remote` is the visitor's address from here on.
    fn receive(&self, request: &mut Request, conn: &mut Conn) -> Received {
        fyrqo::http_rules::one_line_each(request.headers_mut());
        let uri = request.uri();
        let plain = self.trust == Trust::None && uri.authority().is_none();
        let (scheme, authority) = if plain {
            let https = uri.scheme_str() == Some("https");
            let scheme = if https { Scheme::HTTPS } else { Scheme::HTTP };
            let host = request.headers().get(header::HOST).map_or("localhost", |h| h.to_str().unwrap_or_default());
            (scheme, conn.known.read(host))
        } else {
            self.forwarded(request, conn)
        };
        // Built part by part, never parsed from a string: the path always comes from the request
        // line, whatever `Host` or a forwarded host holds.
        let mut uri = std::mem::take(request.uri_mut()).into_parts();
        uri.path_and_query.get_or_insert_with(|| http::uri::PathAndQuery::from_static("/"));
        uri.scheme = Some(scheme);
        uri.authority = authority;
        let built = uri.authority.is_some().then(|| http::Uri::from_parts(uri).ok()).flatten();
        // RFC 9112 §3.2: a request with two `Host` lines names none.
        let hosts = || request.headers().get_all(header::HOST).iter().nth(1).is_some();
        let placed = built.is_some() && !(request.headers().len() != request.headers().keys_len() && hosts());
        *request.uri_mut() = built.unwrap_or_default();
        let id = self.id_header.as_ref().map(|name| self.id_of(request, name));
        Received { id, placed }
    }

    /// The scheme and the host of a request whose own line names it, or that came through a proxy; `conn.remote` as the
    /// proxy says it.
    #[cold]
    fn forwarded(&self, request: &Request, conn: &mut Conn) -> (Scheme, Option<Authority>) {
        let (uri, headers) = (request.uri(), request.headers());
        let mut https = uri.scheme_str() == Some("https");
        let own = |name: &http::uri::Authority| name.to_string();
        let said = || headers.get(header::HOST).map(|h| h.to_str().unwrap_or_default().to_string());
        let mut host = uri.authority().map(own).or_else(said).unwrap_or_else(|| "localhost".to_string());
        if self.trust != Trust::None {
            let standard = self.options.forwarded_headers.as_ref().is_some_and(|mode| mode.as_str() == "forwarded");
            let fwd = trusted_forwarded(headers, self.trust, standard);
            conn.remote = client_address(&fwd, conn.remote.as_deref(), self.trust);
            if let Some(p) = fwd.proto.filter(|p| p == "http" || p == "https") {
                https = p == "https";
            }
            // An entry of `Forwarded` is the proxy's as a whole. `X-Forwarded-Host` passes through one that does not
            // know it.
            let asked = self.options.forwarded_host;
            if let Some(h) = fwd.host.filter(|h| valid_host(h)) {
                if standard || asked.unwrap_or(fyrqo::defaults::FORWARDED_HOST) {
                    host = h;
                } else if asked.is_none() && host != h {
                    self.told_host.call_once(|| {
                        eprintln!("[fyrqo] X-Forwarded-Host is {h} and Host is {host}: the server goes by Host, as a visitor can send the other one too. Set `server.forwardedHost: true` when your proxy writes it, or `false` to end this message.");
                    });
                }
            }
        }
        (if https { Scheme::HTTPS } else { Scheme::HTTP }, authority(&host))
    }

    /// The id of a request: the one a trusted proxy gave it in the header `name`, else a new one.
    fn id_of(&self, request: &Request, name: &str) -> String {
        let sent = || request.headers().get(name).and_then(|v| v.to_str().ok());
        let incoming = if self.trust == Trust::None { None } else { sent() };
        match incoming.filter(|v| fyrqo::http_rules::is_request_id(v)) {
            Some(v) => v.to_string(),
            None => uuid::Uuid::new_v4().to_string(),
        }
    }

    /// The answer to a request: the server's own, or the app's. `told`: the trace of the request, and what is to be told
    /// of it.
    async fn respond(
        &self,
        request: &mut Request,
        conn: &mut Conn,
        received: &Received,
        told: Option<(Option<Arc<fyrqo::trace::TraceContext>>, fyrqo::timing::Observe)>,
    ) -> Response {
        if !received.placed {
            return fyrqo::text("Bad Request: invalid Host header", 400);
        }
        let method = request.method();
        if let Some(status) = fyrqo::http_rules::method_refusal(method.as_str()) {
            return fyrqo::response::empty(status);
        }
        let read = method == http::Method::GET || method == http::Method::HEAD;
        // With an admin listener (`server.admin`), the internal endpoints answer there only, and nothing else does.
        let own = read && (!self.admin || conn.admin);
        let path = fyrqo::url::path_of(request.uri().path());
        let closed = self.draining() && method == http::Method::GET && path.starts_with(d::CHANNEL_PREFIX);
        if (own && self.is_internal(&path) || cfg!(feature = "test"))
            && let Some(answer) = Box::pin(self.internally(request, own)).await
        {
            return answer;
        }
        if conn.admin {
            return fyrqo::text("Not Found", 404);
        }
        if conn.over {
            return crate::capacity::busy(self.retry_after());
        }
        // Its channels are closed. The client tries again, and another server answers.
        if closed {
            return crate::capacity::busy(d::START_RETRY_AFTER);
        }
        // Past the internal endpoints, which answer at once: the reserve (RFC 0026) and `limits.requests`. The permit is
        // held until the answer is there, not until the client has it: one who reads slowly keeps nobody waiting.
        let _permit = match self.admitted(conn.gone.as_ref()).await {
            Ok(permit) => permit,
            Err(refused) => return refused,
        };
        // Body size: refuse declared oversize bodies up front; count streamed ones as they come.
        if self.is_too_large(request.headers()) {
            return too_large(self.limit);
        }
        let exceeded = self.counted(request.body_mut());
        let files = self.options.r#static.as_ref().filter(|s| s.dir.as_deref().is_some_and(|d| !d.is_empty()));
        if let Some(s) = files
            && let Some(file) = Box::pin(self.file(s, request)).await
        {
            return file;
        }
        // `onStart` (RFC 0031 §5) and `init`: a request that comes in while they run waits. An `init` that failed keeps
        // the instance out of rotation until a later try works.
        if !self.has_started() {
            let ready = async {
                self.started().await;
                self.ready().await
            };
            match Box::pin(while_here(conn.gone.as_ref(), ready)).await {
                Some(true) => {}
                Some(false) => {
                    let mut r = fyrqo::schema::error_json(503, "Service Unavailable");
                    r.headers_mut().insert(header::RETRY_AFTER, d::START_RETRY_AFTER.into());
                    return r;
                }
                None => return fyrqo::response::empty(499),
            }
        }
        let (trace, observe) = told.unwrap_or_default();
        let gone = conn.gone.take();
        let platform: Arc<dyn Platform> = Arc::new(ServerPlatform {
            request_id: received.id.clone(),
            trace,
            observe,
            ..self.platform_of(conn, gone)
        });
        // The app reads the request in the call: a panic there is one of the app as well.
        let answer = async { self.app.fetch_read(std::mem::take(request), platform).await };
        let response = unless_panic(answer).await;
        if exceeded.is_some_and(|e| e.load(Ordering::SeqCst)) {
            return too_large(self.limit);
        }
        response
    }

    /// What the app gets of the server and of who sent a request on `conn`.
    pub(crate) fn platform_of(&self, conn: &Conn, gone: Option<CancellationToken>) -> ServerPlatform {
        ServerPlatform { client: conn.remote.clone(), peer: conn.peer.clone(), gone, ..self.background() }
    }

    /// Waits until a request may start. `Err` is the answer to one that may not.
    pub(super) async fn admitted(&self, gone: Option<&CancellationToken>) -> Result<Option<Permit<'_>>, Response> {
        let Some(capacity) = &self.capacity else { return Ok(None) };
        if let Some(permit) = capacity.at_once() {
            return Ok(Some(permit));
        }
        match Box::pin(while_here(gone, capacity.admit())).await {
            Some(Some(permit)) => Ok(Some(permit)),
            Some(None) => Err(crate::capacity::busy(self.retry_after())),
            None => Err(fyrqo::response::empty(499)),
        }
    }

    /// Whether a request says that its body is larger than one may be.
    pub(super) fn is_too_large(&self, headers: &http::HeaderMap) -> bool {
        let declared = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok());
        declared.and_then(|v| v.parse::<u64>().ok()).is_some_and(|n| n > self.limit)
    }

    /// The answer of an internal endpoint (`own`: they answer here), or of the test kit's.
    async fn internally(&self, request: &mut Request, own: bool) -> Option<Response> {
        let (parts, body) = std::mem::take(request).into_parts();
        let path = fyrqo::url::path_of(parts.uri.path());
        #[cfg(feature = "test")]
        if crate::test_hooks::claims(self, &path, &parts.headers) {
            return Some(crate::test_hooks::answer(self, &parts.method, &path, body).await);
        }
        let answer = if own { self.internal(&parts, &path).await } else { None };
        drop(path);
        *request = Request::from_parts(parts, body);
        answer
    }

    /// Counts a body as it comes, which breaks off past the limit: whether it did.
    pub(super) fn counted(&self, body: &mut Body) -> Option<Arc<AtomicBool>> {
        if !matches!(body, Body::Stream(_)) {
            return None;
        }
        let Body::Stream(s) = std::mem::take(body) else { return None };
        let limit = self.limit;
        let exceeded = Arc::new(AtomicBool::new(false));
        let flag = exceeded.clone();
        let mut seen = 0u64;
        *body = Body::stream(s.map(move |chunk| {
            let chunk = chunk?;
            seen += chunk.len() as u64;
            if seen > limit {
                flag.store(true, Ordering::SeqCst);
                return Err::<Bytes, fyrqo::body::BoxError>(format!("Request body over {limit} bytes").into());
            }
            Ok(chunk)
        }));
        Some(exceeded)
    }

    /// The file a request asks for, when there is one.
    async fn file(&self, s: &crate::options::StaticOptions, request: &mut Request) -> Option<Response> {
        let whole = wants_whole(request.method(), request.headers());
        if whole && let Some(answer) = self.files.get(&fyrqo::url::path_of(request.uri().path())) {
            return Some(answer);
        }
        let (parts, body) = std::mem::take(request).into_parts();
        let page = |address: &str| {
            let env = |name: &str| self.env.get(name).cloned().or_else(|| std::env::var(name).ok());
            self.app.page(&parts, address, &env)
        };
        let path = fyrqo::url::path_of(parts.uri.path());
        let search = search_of(&parts.uri);
        let mut file = serve_file(&parts.method, &path, &search, &parts.headers, (s, Some(&self.names)), &page).await;
        if let Some(answer) = file.as_mut().filter(|_| whole) {
            self.files.keep(&path, answer);
        }
        drop(path);
        *request = Request::from_parts(parts, body);
        file
    }
}

/// The app's answer, or a 500 when it panics.
pub(super) async fn unless_panic(answer: impl Future<Output = Response>) -> Response {
    AssertUnwindSafe(answer).catch_unwind().await.unwrap_or_else(|_| {
        eprintln!("[fyrqo] the app panicked");
        fyrqo::text("Internal Server Error", 500)
    })
}

/// What compression goes by, once the request is gone: made only for a server that compresses.
#[cfg(feature = "compression")]
struct Client(Option<(http::Method, http::HeaderMap)>);
#[cfg(not(feature = "compression"))]
struct Client();

impl Client {
    #[cfg(feature = "compression")]
    fn of(server: &Server, request: &Request) -> Client {
        Client(server.compressor.as_ref().map(|_| (request.method().clone(), request.headers().clone())))
    }
    #[cfg(not(feature = "compression"))]
    fn of(_: &Server, _: &Request) -> Client {
        Client()
    }
}

#[cfg(test)]
mod tests {
    use super::Known;

    #[test]
    fn a_connection_that_changes_its_host_gets_the_one_it_names() {
        let known = Known::default();
        let read = |host: &str| known.read(host).map(|a| a.to_string());
        assert_eq!(read("one.test").as_deref(), Some("one.test"));
        assert_eq!(read("one.test").as_deref(), Some("one.test"));
        assert_eq!(read("two.test:81").as_deref(), Some("two.test:81"));
        // What is no host stays none, also after a good one, and does not take its place.
        for bad in ["", "a b", "two.test:81/x", "x:", "user@two.test"] {
            assert_eq!(read(bad), None, "{bad}");
        }
        assert_eq!(read("two.test:81").as_deref(), Some("two.test:81"));
        // As it was sent: `Host` may be in any case.
        assert_eq!(read("TWO.test:81").as_deref(), Some("TWO.test:81"));
    }
}
