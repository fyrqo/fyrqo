//! The socket side: hyper (HTTP/1.1 and HTTP/2) on tokio, timeouts and graceful shutdown.

use crate::args::{parse_args, with_deploy_args};
use crate::options::ServeOptions;
use crate::server::{Fetch, Server};
use futures_util::StreamExt;
use fyrqo::Body;
use fyrqo::defaults as d;
use hyper::body::Incoming;
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use hyper_util::server::conn::auto::Builder;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

/// A running server.
pub struct Running {
    pub addr: SocketAddr,
    pub server: Arc<Server>,
    stop: tokio::sync::watch::Sender<bool>,
    done: tokio::task::JoinHandle<()>,
}

impl Running {
    pub fn url(&self) -> String {
        let host = if self.addr.ip().is_unspecified() { "localhost".to_string() } else { self.addr.ip().to_string() };
        let scheme = if crate::options::tls_of(&self.server.options).is_some() { "https" } else { "http" };
        format!("{scheme}://{host}:{}/", self.addr.port())
    }
    /// The line a started server prints: where it listens, or that it runs jobs alone (`--jobs only`).
    pub fn banner(&self) -> String {
        if self.addr.port() == 0 {
            "fyrqo: running jobs, no HTTP (--jobs only)".to_string()
        } else {
            format!("fyrqo listening on {}", self.url())
        }
    }
    /// Graceful stop: no new connections; in-flight requests and background tasks finish
    /// (up to the shutdown timeout), then the rest are dropped.
    pub async fn stop(self) {
        let _ = self.stop.send(true);
        let _ = self.done.await;
    }
    /// Waits until the server stops (on a signal).
    pub async fn wait(self) {
        let _ = self.done.await;
    }
}

fn incoming_body(body: Incoming, request_timeout: Duration) -> Body {
    let deadline = tokio::time::Instant::now() + request_timeout;
    let stream = http_body_util::BodyStream::new(body).filter_map(|frame| async move {
        match frame {
            Ok(f) => f.into_data().ok().map(Ok),
            Err(e) => Some(Err(Box::new(e) as fyrqo::body::BoxError)),
        }
    });
    let timed = futures_util::stream::unfold((Box::pin(stream), deadline), |(mut s, deadline)| async move {
        match tokio::time::timeout_at(deadline, s.next()).await {
            Ok(Some(item)) => Some((item, (s, deadline))),
            Ok(None) => None,
            Err(_) => Some((Err("request timeout".into()), (s, deadline))),
        }
    });
    Body::stream(timed)
}

/// Starts `app` with `options`, applying flags from `argv`.
pub async fn serve(app: Arc<dyn Fetch>, options: ServeOptions, argv: Vec<String>) -> std::io::Result<Running> {
    let args = parse_args(argv).map_err(std::io::Error::other)?;
    let (options, port, host) = with_deploy_args(options, &args);
    // Before anything listens: a server that lacks a variable it needs must not take requests.
    let missing = options.missing_env();
    if !missing.is_empty() {
        return Err(std::io::Error::other(crate::options::missing_env_message(&missing)));
    }
    let headers_timeout = Duration::from_millis(options.limits.headers_timeout.unwrap_or(d::HEADERS_TIMEOUT));
    let request_timeout = Duration::from_millis(options.limits.request_timeout.unwrap_or(d::REQUEST_TIMEOUT));
    let keep_alive = Duration::from_secs(options.limits.keep_alive_timeout.unwrap_or(d::KEEP_ALIVE_TIMEOUT));
    let shutdown_timeout = Duration::from_millis(options.shutdown.timeout.unwrap_or(d::SHUTDOWN_TIMEOUT));
    let signals = match &options.shutdown.signals {
        Some(fyrqo::spec::Toggle::Off) => Vec::new(),
        Some(fyrqo::spec::Toggle::On(list)) => list.clone(),
        None => d::SHUTDOWN_SIGNALS.iter().map(|s| (*s).to_string()).collect(),
    };
    // A collector the server can't send to stops the start, like a missing variable.
    crate::server::telemetry_of(&options).map_err(std::io::Error::other)?;
    let jobs_mode = crate::jobs::mode(&args, &options);
    let server = Arc::new(Server::new(app, options));
    if let Some(every) = server.telemetry_interval() {
        let srv = server.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(every);
            tick.tick().await;
            loop {
                tick.tick().await;
                srv.flush_telemetry().await;
            }
        });
    }
    if let Some(c) = server.capacity() {
        crate::capacity::watch(c);
    }
    // `init` starts now, while the port opens: readiness is 503 until it has run. The jobs start after it.
    let starting = server.clone();
    let jobs = Arc::new(crate::jobs::Jobs::default());
    let runner = jobs.clone();
    tokio::spawn(async move {
        if starting.start().await {
            runner.start(&starting, jobs_mode);
        }
    });
    if jobs_mode == crate::spec::JobsMode::Only {
        return Ok(jobs_only(server, jobs, signals, shutdown_timeout));
    }
    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
    let addr = listener.local_addr()?;
    let (stop_tx, stop_rx) = tokio::sync::watch::channel(false);
    // HTTPS: the TCP side gets HTTP/2 or HTTP/1.1 by ALPN; HTTP/3 listens on the same port over UDP.
    let tls = match crate::options::tls_of(&server.options) {
        Some(t) => Some(secure(&t, addr, &server, request_timeout, stop_rx.clone())?),
        None => None,
    };
    let limits = Limits { headers_timeout, request_timeout, keep_alive, shutdown_timeout };
    let done = tokio::spawn(accept_loop(listener, server.clone(), tls, limits, signals, stop_rx, jobs));
    Ok(Running { addr, server, stop: stop_tx, done })
}

/// `--jobs only`: no listener; `init`, then the jobs and schedules, until a stop or a signal.
fn jobs_only(
    server: Arc<Server>,
    jobs: Arc<crate::jobs::Jobs>,
    signals: Vec<String>,
    shutdown_timeout: Duration,
) -> Running {
    let (stop, mut stop_rx) = tokio::sync::watch::channel(false);
    let srv = server.clone();
    let done = tokio::spawn(async move {
        tokio::select! {
            _ = stop_rx.changed() => {}
            () = wait_signal(signals) => {}
        }
        srv.drain();
        jobs.stop(shutdown_timeout).await;
        let _ = tokio::time::timeout(shutdown_timeout, srv.idle()).await;
    });
    Running { addr: SocketAddr::from(([0, 0, 0, 0], 0)), server, stop, done }
}

/// Timeouts the TCP side applies.
#[derive(Clone, Copy)]
struct Limits {
    headers_timeout: Duration,
    request_timeout: Duration,
    keep_alive: Duration,
    shutdown_timeout: Duration,
}

/// What HTTPS adds to the TCP side: the handshake, and `Alt-Svc` when HTTP/3 runs.
#[cfg(feature = "tls")]
struct Secure {
    acceptor: tokio_rustls::TlsAcceptor,
    alt_svc: Option<http::HeaderValue>,
}

/// A server built without the `tls` feature never has one.
#[cfg(not(feature = "tls"))]
enum Secure {}

impl Secure {
    fn alt_svc(&self) -> Option<http::HeaderValue> {
        #[cfg(feature = "tls")]
        return self.alt_svc.clone();
        #[cfg(not(feature = "tls"))]
        match *self {}
    }
}

/// Loads the certificate, watches it for renewal, and starts HTTP/3 next to TCP unless turned off.
#[cfg(feature = "tls")]
fn secure(
    tls: &crate::spec::TlsOptions,
    addr: SocketAddr,
    server: &Arc<Server>,
    request_timeout: Duration,
    stop: tokio::sync::watch::Receiver<bool>,
) -> std::io::Result<Secure> {
    let certs = crate::tls::Certs::new(tls.clone()).map_err(std::io::Error::other)?;
    certs.watch();
    let config = crate::tls::server_config(certs, &[b"h2", b"http/1.1"]).map_err(std::io::Error::other)?;
    let mut alt_svc = None;
    if crate::tls::http3(tls) {
        let endpoint = crate::h3::endpoint(addr, config.clone()).map_err(std::io::Error::other)?;
        tokio::spawn(crate::h3::serve(endpoint, server.clone(), request_timeout, stop));
        alt_svc = Some(crate::tls::alt_svc(addr.port()));
    }
    Ok(Secure { acceptor: tokio_rustls::TlsAcceptor::from(Arc::new(config)), alt_svc })
}

/// Without the `tls` feature, TLS options stop the start: serving plain HTTP where HTTPS was asked for is worse.
#[cfg(not(feature = "tls"))]
fn secure(
    _tls: &crate::spec::TlsOptions,
    _addr: SocketAddr,
    _server: &Arc<Server>,
    _request_timeout: Duration,
    _stop: tokio::sync::watch::Receiver<bool>,
) -> std::io::Result<Secure> {
    Err(std::io::Error::other(
        "[fyrqo] server.tls (or FYRQO_TLS_CERT / FYRQO_TLS_KEY) is set, and this server was built without TLS: set `server.tls` in fyrqo.config.ts and build again (it adds fyrqo-server's `tls` feature)",
    ))
}

/// Serves TCP connections until a stop or a signal, then drains: in-flight requests and background tasks finish
/// (up to the shutdown timeout).
async fn accept_loop(
    listener: tokio::net::TcpListener,
    srv: Arc<Server>,
    tls: Option<Secure>,
    limits: Limits,
    signals: Vec<String>,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
    jobs: Arc<crate::jobs::Jobs>,
) {
    let graceful = hyper_util::server::graceful::GracefulShutdown::new();
    let mut builder = Builder::new(TokioExecutor::new());
    builder
        .http1()
        .timer(TokioTimer::new())
        .header_read_timeout(limits.headers_timeout.min(limits.keep_alive.max(limits.headers_timeout)))
        .keep_alive(true);
    builder.http2().timer(TokioTimer::new()).keep_alive_interval(Some(limits.keep_alive));
    let builder = Arc::new(builder);
    let tls = tls.map(Arc::new);
    let signal = wait_signal(signals);
    tokio::pin!(signal);
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((stream, peer)) = accepted else { continue };
                let _ = stream.set_nodelay(true);
                let service = service(srv.clone(), peer, limits.request_timeout, tls.as_ref().map(|t| t.alt_svc()));
                let (builder, tls, watcher) = (builder.clone(), tls.clone(), graceful.watcher());
                tokio::spawn(async move {
                    match tls {
                        // The handshake runs in the connection's own task, bounded by the headers timeout.
                        #[cfg(feature = "tls")]
                        Some(t) => {
                            let Ok(Ok(stream)) = tokio::time::timeout(limits.headers_timeout, t.acceptor.accept(stream)).await
                            else {
                                return;
                            };
                            let conn = builder.serve_connection_with_upgrades(TokioIo::new(stream), service);
                            let _ = watcher.watch(conn.into_owned()).await;
                        }
                        #[cfg(not(feature = "tls"))]
                        Some(t) => match *t {},
                        None => {
                            let conn = builder.serve_connection_with_upgrades(TokioIo::new(stream), service);
                            let _ = watcher.watch(conn.into_owned()).await;
                        }
                    }
                });
            }
            _ = stop_rx.changed() => break,
            () = &mut signal => break,
        }
    }
    drop(listener);
    srv.drain();
    let finished = tokio::time::timeout(limits.shutdown_timeout, async {
        tokio::join!(graceful.shutdown(), jobs.stop(limits.shutdown_timeout));
        srv.idle().await;
    })
    .await;
    if finished.is_err() {
        eprintln!("[fyrqo] shutdown timeout: dropping open connections");
    }
}

/// One connection's service. Over TLS, an HTTP/1.1 request's URL is `https` (its request line has no scheme), and
/// with HTTP/3 on, each answer says where to find it (`Alt-Svc`).
fn service(
    srv: Arc<Server>,
    peer: SocketAddr,
    request_timeout: Duration,
    secure: Option<Option<http::HeaderValue>>,
) -> impl hyper::service::Service<
    hyper::Request<Incoming>,
    Response = http::Response<Body>,
    Error = Infallible,
    Future = impl std::future::Future<Output = Result<http::Response<Body>, Infallible>> + Send,
> + Clone {
    hyper::service::service_fn(move |mut req: hyper::Request<Incoming>| {
        let srv = srv.clone();
        let secure = secure.clone();
        async move {
            let on_upgrade = hyper::upgrade::on(&mut req);
            let key = req.headers().get("sec-websocket-key").cloned();
            let (mut parts, body) = req.into_parts();
            if secure.is_some() && parts.uri.scheme().is_none() {
                parts.uri = https_uri(&parts);
            }
            let request = http::Request::from_parts(parts, incoming_body(body, request_timeout));
            let mut response = srv.fetch(request, Some(peer.ip().to_string())).await;
            if let Some(Some(alt)) = &secure {
                response.headers_mut().insert(http::header::ALT_SVC, alt.clone());
            }
            Ok::<_, Infallible>(crate::ws::finish_upgrade(response, key, on_upgrade))
        }
    })
}

/// An origin-form URI (`/path`) as `https://<Host>/path`; the URI as it was when `Host` is missing or not valid.
fn https_uri(parts: &http::request::Parts) -> http::Uri {
    let host = parts.headers.get(http::header::HOST).and_then(|h| h.to_str().ok());
    let path = parts.uri.path_and_query().map_or("/", |p| p.as_str());
    host.and_then(|h| http::Uri::builder().scheme("https").authority(h).path_and_query(path).build().ok())
        .unwrap_or_else(|| parts.uri.clone())
}

async fn wait_signal(signals: Vec<String>) {
    if signals.is_empty() {
        return futures_util::future::pending().await;
    }
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut streams = Vec::new();
        for s in &signals {
            let kind = match s.as_str() {
                "SIGTERM" => SignalKind::terminate(),
                "SIGINT" => SignalKind::interrupt(),
                "SIGHUP" => SignalKind::hangup(),
                "SIGQUIT" => SignalKind::quit(),
                _ => continue,
            };
            if let Ok(st) = signal(kind) {
                streams.push(st);
            }
        }
        let waits = streams.iter_mut().map(|s| Box::pin(async move { s.recv().await }));
        let _ = futures_util::future::select_all(waits).await;
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
