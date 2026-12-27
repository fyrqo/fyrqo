//! The socket side: hyper (HTTP/1.1 and HTTP/2) on tokio, timeouts and graceful shutdown.

use crate::args::{parse_args, with_deploy_args};
use crate::beside::front::{Front, public_address};
use crate::connections::{Connections, Flushed, Held, Leaving, to_close, to_cut, unless_closed};
use crate::http2::{Sent, Streams};
use crate::idle::OpenStreams;
use crate::options::ServeOptions;
use crate::server::{Conn, Fetch, Server};
use futures_util::{FutureExt, StreamExt};
use fyrqo::defaults as d;
use fyrqo::{Body, BoxFuture};
use hyper::body::Incoming;
use hyper_util::rt::{TokioIo, TokioTimer};
use hyper_util::server::conn::auto::Builder;
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

/// The end of what serves, for all who wait for it.
type Done = futures_util::future::Shared<BoxFuture<'static, ()>>;

/// Runs `serving` beside its caller.
fn beside(serving: impl Future<Output = ()> + Send + 'static) -> Done {
    let task = tokio::spawn(serving);
    let done: BoxFuture<'static, ()> = Box::pin(async move { drop(task.await) });
    done.shared()
}

/// A running server.
pub struct Running {
    /// The first TCP address it listens on (`0.0.0.0:0` with none: `--jobs only`, or Unix sockets alone).
    pub addr: SocketAddr,
    /// Every address it listens on, as bound: `127.0.0.1:3000`, `[::1]:3000`, `unix:/run/app.sock`.
    pub addresses: Vec<String>,
    /// The admin listener (`server.admin`), when there is one.
    pub admin: Option<SocketAddr>,
    pub server: Arc<Server>,
    stop: tokio::sync::watch::Sender<bool>,
    done: Done,
}

impl Running {
    pub fn url(&self) -> String {
        let ip = crate::listen::ip_text(&self.addr.ip());
        let host = if self.addr.ip().is_unspecified() {
            "localhost".to_string()
        } else if ip.contains(':') {
            format!("[{ip}]")
        } else {
            ip
        };
        let scheme = if crate::options::tls_of(&self.server.options).is_some() { "https" } else { "http" };
        format!("{scheme}://{host}:{}/", self.addr.port())
    }
    /// The line a started server prints: where it listens, or that it runs jobs alone (`--jobs only`).
    pub fn banner(&self) -> String {
        if self.addresses.is_empty() {
            return "fyrqo: running jobs, no HTTP (--jobs only)".to_string();
        }
        let mut line = if self.addr.port() == 0 {
            format!("fyrqo listening on {}", self.addresses.join(", "))
        } else {
            let mut all = vec![self.url()];
            all.extend(self.addresses.iter().skip(1).cloned());
            format!("fyrqo listening on {}", all.join(", "))
        };
        if let Some(admin) = self.admin {
            line.push_str(&format!(" (admin: http://{admin}/)"));
        }
        line
    }
    /// Graceful stop: no new connections; in-flight requests and background tasks finish
    /// (up to the shutdown timeout), then the rest are dropped.
    pub async fn stop(self) {
        let _ = self.stop.send(true);
        self.done.await;
    }
    /// Waits until the server stops (on a signal).
    pub async fn wait(self) {
        self.done.await;
    }
    /// As a program of its own: says where it listens, and waits until it stops.
    pub(crate) async fn run(self) {
        // A signal may have stopped it while `onStart` worked.
        if self.done.peek().is_none() {
            println!("{}", self.banner());
        }
        self.wait().await;
    }
    /// Waits for `onStart`: whether the server goes on. A failed one ends it. When a signal ends it first, nobody
    /// waits for `onStart` any more.
    async fn started(&self, starting: impl Future<Output = Result<(), String>>) -> std::io::Result<bool> {
        let started = tokio::select! {
            started = starting => started,
            () = self.done.clone() => return Ok(false),
        };
        if let Err(e) = started {
            // A failed start closes the listeners again: nothing stays running.
            let _ = self.stop.send(true);
            self.done.clone().await;
            return Err(std::io::Error::other(e));
        }
        Ok(true)
    }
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
    if hyper::body::Body::is_end_stream(&body) {
        return Body::Empty;
    }
    let deadline = tokio::time::Instant::now() + request_timeout;
    let stream = http_body_util::BodyStream::new(body).filter_map(|frame| async move {
        match frame {
            Ok(f) => f.into_data().ok().map(Ok),
            Err(e) => Some(Err(broken(e))),
        }
    });
    let timed = futures_util::stream::unfold((Box::pin(stream), deadline), |(mut s, deadline)| async move {
        match tokio::time::timeout_at(deadline, s.next()).await {
            Ok(Some(item)) => Some((item, (s, deadline))),
            Ok(None) => None,
            Err(_) => Some((Err(fyrqo::body::TOO_SLOW.into()), (s, deadline))),
        }
    });
    Body::stream(timed)
}

/// Starts `app` with `options`, applying flags from `argv`.
pub async fn serve(app: Arc<dyn Fetch>, options: ServeOptions, argv: Vec<String>) -> std::io::Result<Running> {
    serve_behind(None, app, options, argv).await
}

/// [`serve`], with the program `front` at the public address: a server in Duoryn (RFC 0046).
pub(crate) async fn serve_behind(
    front: Option<std::path::PathBuf>,
    app: Arc<dyn Fetch>,
    options: ServeOptions,
    argv: Vec<String>,
) -> std::io::Result<Running> {
    let args = parse_args(argv).map_err(std::io::Error::other)?;
    let env_port = std::env::var(d::ENV_PORT).ok();
    let deploy_port = crate::args::deploy_port(&args, env_port.as_deref()).map_err(std::io::Error::other)?;
    let (_, deploy_host) = crate::args::deploy_address(&args);
    let (options, _, _) = with_deploy_args(options, &args);
    // Before anything listens: a server that lacks a variable it needs must not take requests.
    let missing = options.missing_env();
    if !missing.is_empty() {
        return Err(std::io::Error::other(crate::options::missing_env_message(&missing)));
    }
    let (list, notes) = crate::listen::addresses(&crate::listen::Inputs {
        deploy_port,
        deploy_host,
        listen: options.listen.as_deref(),
        port: options.port,
        host: options.host.as_deref(),
    })
    .map_err(std::io::Error::other)?;
    let tls = crate::options::tls_settings(&options).map_err(std::io::Error::other)?;
    let tls_note = crate::options::tls_ignored(&options);
    let limits = Limits::of(&options);
    let signals = match &options.shutdown.signals {
        Some(fyrqo::spec::Toggle::Off) => Vec::new(),
        Some(fyrqo::spec::Toggle::On(list)) => list.clone(),
        None => d::SHUTDOWN_SIGNALS.iter().map(|s| (*s).to_string()).collect(),
    };
    // A collector the server can't send to stops the start, like a missing variable.
    crate::server::telemetry_of(&options).map_err(std::io::Error::other)?;
    let jobs_mode = crate::jobs::mode(&args, &options);
    let proxied = options.proxy_protocol == Some(true);
    // It can't run jobs alone: that is this server's work.
    let front = match front.filter(|_| jobs_mode != crate::spec::JobsMode::Only) {
        Some(file) => {
            let public = public_address(&list, tls.is_some(), proxied).map_err(std::io::Error::other)?;
            Some((Front::new(file, public.clone(), &options)?, public))
        }
        None => None,
    };
    let admin_address = options.admin.as_ref().map(|a| {
        let host = a.host.clone().or_else(|| options.host.clone()).unwrap_or_else(|| d::SERVER_HOST.to_string());
        crate::listen::parse_address(&if host.contains(':') {
            format!("[{host}]:{}", a.port)
        } else {
            format!("{host}:{}", a.port)
        })
    });
    let server = Arc::new(Server::new(app, options));
    if let Some(every) = server.telemetry_interval() {
        let srv = Arc::downgrade(&server);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(every.max(Duration::from_millis(1)));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            tick.tick().await;
            loop {
                tick.tick().await;
                let Some(server) = srv.upgrade() else { break };
                server.flush_telemetry().await;
            }
        });
    }
    if let Some(c) = server.capacity() {
        crate::capacity::watch(c, crate::capacity::interval(&server.options));
    }
    if jobs_mode == crate::spec::JobsMode::Only {
        // `onStart` (RFC 0031 §5) before `init` and the jobs; an `Err` stops the start.
        let jobs = Arc::new(crate::jobs::Jobs::default());
        let running = jobs_only(server.clone(), jobs.clone(), signals);
        if running.started(server.on_start()).await? {
            start_init(&server, jobs, jobs_mode);
        }
        return Ok(running);
    }
    let mode = crate::args::mode_gone(std::env::var("FYRQO_MODE").ok().as_deref());
    for note in notes.iter().chain(tls_note.iter()).chain(mode.iter()) {
        eprintln!("{note}");
    }
    // Every address opens before `init` starts, so one that can't stops the start with nothing running.
    let mut bound = Vec::new();
    let list = front.as_ref().map_or(list, |(front, _)| vec![front.socket()]);
    let attempts = std::env::var("FYRQO_PREVIEW_PORT_ATTEMPTS").ok().and_then(|v| v.parse().ok()).unwrap_or(1);
    for address in &list {
        bound.push(crate::listeners::bind_preview(address, attempts).await?);
    }
    let admin = match admin_address {
        Some(a) => Some(crate::listeners::bind(&a.map_err(std::io::Error::other)?).await?),
        None => None,
    };
    let (stop_tx, stop_rx) = tokio::sync::watch::channel(false);
    let (quit_tx, quit_rx) = tokio::sync::watch::channel(false);
    let mut endpoints = Vec::new();
    let connections = Connections::from_options(&server.options);
    let mut quic = JoinSet::new();
    let secure = match tls {
        Some(t) => Some(secure(&t, &list, &server)?),
        None => None,
    };
    for b in &bound {
        let alt_svc = match (&secure, b.local_addr()) {
            (Some(sec), Some(addr)) => {
                sec.http3(addr, &server, (limits, connections.clone()), quit_rx.clone(), &mut quic)?
            }
            _ => None,
        };
        endpoints.push(Endpoint { secure: secure.clone(), alt_svc, admin: false });
    }
    let addresses = bound.iter().map(crate::listeners::Bound::text).collect();
    let addr =
        bound.iter().find_map(crate::listeners::Bound::local_addr).unwrap_or(SocketAddr::from(([0, 0, 0, 0], 0)));
    let admin_addr = admin.as_ref().and_then(crate::listeners::Bound::local_addr);
    if let Some(a) = admin {
        bound.push(a);
        endpoints.push(Endpoint { secure: None, alt_svc: None, admin: true });
    }
    let jobs = Arc::new(crate::jobs::Jobs::default());
    // `onStart` (RFC 0031 §5) once every listener is open (the listen addresses, HTTP/3, the admin port): made before
    // they accept, so a request that comes meanwhile waits for this one start, and readiness says `starting`.
    let starting = server.on_start();
    let shared = Arc::new(Shared { srv: server.clone(), limits, proxied, behind: front.is_some(), connections });
    let listeners = bound.into_iter().zip(endpoints).collect();
    let ahead = front.as_ref().map(|(front, _)| front.clone());
    let done =
        beside(accept_loop(listeners, shared, signals, stop_rx, (quit_tx, quit_rx), jobs.clone(), (quic, ahead)));
    let mut running = Running { addr, addresses, admin: admin_addr, server: server.clone(), stop: stop_tx, done };
    // `init` starts now that the ports are open and `onStart` has run: readiness is 503 until it has. The jobs start
    // after it.
    if running.started(starting).await? {
        start_init(&server, jobs, jobs_mode);
        if let Some((front, public)) = front {
            running.started(front.start()).await?;
            (running.addr, running.addresses) = seen(public, front.port().unwrap_or(0));
        }
    }
    Ok(running)
}

/// What a server with a program in front says of where it listens: the program's address, with the port it has.
fn seen(public: crate::listen::Address, port: u16) -> (SocketAddr, Vec<String>) {
    use crate::listen::Address;
    match public {
        Address::Tcp { host, v6_only, .. } => {
            let ip = host.parse().unwrap_or(std::net::IpAddr::from([127, 0, 0, 1]));
            (SocketAddr::new(ip, port), vec![Address::Tcp { host, port, v6_only }.to_string()])
        }
        unix @ Address::Unix(_) => (SocketAddr::from(([0, 0, 0, 0], 0)), vec![unix.to_string()]),
    }
}

/// Runs `init` until it works, then the jobs and schedules (as `jobs_mode` says).
pub fn start_init(server: &Arc<Server>, jobs: Arc<crate::jobs::Jobs>, jobs_mode: crate::spec::JobsMode) {
    let starting = server.clone();
    tokio::spawn(async move {
        if starting.start_until_ready().await {
            jobs.start(&starting, jobs_mode);
        }
    });
}

/// `--jobs only`: no listener; `init`, then the jobs and schedules, until a stop or a signal.
fn jobs_only(server: Arc<Server>, jobs: Arc<crate::jobs::Jobs>, signals: Vec<String>) -> Running {
    let (stop, mut stop_rx) = tokio::sync::watch::channel(false);
    let srv = server.clone();
    let done = beside(async move {
        let _interrupts = stop_or_signal(&mut stop_rx, &signals).await;
        stop_work(&srv, &jobs).await;
    });
    Running { addr: SocketAddr::from(([0, 0, 0, 0], 0)), addresses: Vec::new(), admin: None, server, stop, done }
}

/// Ends the work of a server without a listener: `--jobs only`, and an app in a window of its own (`fyrqo-tauri`).
pub async fn stop_work(srv: &Server, jobs: &crate::jobs::Jobs) {
    let timeout = Limits::of(&srv.options).shutdown_timeout;
    let deadline = tokio::time::Instant::now() + timeout;
    srv.drain();
    wind_down(srv, jobs, timeout, deadline).await;
}

/// What work that is open has of the `timeout` of a stop.
fn grace(timeout: Duration) -> Duration {
    timeout - Duration::from_millis(d::SHUTDOWN_RESERVE).min(timeout / 2)
}

/// Ends the channels, waits for in-flight requests, `waitUntil` tasks and jobs, then runs `onStop` (RFC 0031 §5). What works for too long
/// leaves the last steps `SHUTDOWN_RESERVE` of `timeout`.
async fn wind_down(srv: &Server, jobs: &crate::jobs::Jobs, timeout: Duration, deadline: tokio::time::Instant) {
    let grace = grace(timeout);
    let jobs = jobs.stop(grace).shared();
    let _ = tokio::time::timeout(grace, async {
        tokio::join!(jobs.clone(), srv.close_channels(), srv.idle());
        // Once more, for a connection whose request was at work when the stop began.
        srv.close_channels().await;
        // `leave`, and a job that failed for good (`handleError`), may have handed over work of their own.
        srv.idle().await;
    })
    .await;
    // Jobs that were cut off go back to the queue before `onStop`, which may close their database. A queue that is away
    // leaves it half of the time.
    let left = deadline.saturating_duration_since(tokio::time::Instant::now());
    // The requests that still run may never end. Who waits for their place hears it, and asks another server.
    if let Some(capacity) = srv.capacity() {
        capacity.close();
    }
    let _ = tokio::time::timeout(left / 2, jobs).await;
    stop_app(srv, deadline).await;
}

/// The app's `onStop` (RFC 0031 §5), then the end of its JavaScript and the last of the telemetry, all by `deadline`: a
/// collector that is away never takes the time the app needs.
async fn stop_app(srv: &Server, deadline: tokio::time::Instant) {
    if tokio::time::timeout_at(deadline, srv.on_stop()).await.is_err() {
        eprintln!("[fyrqo] shutdown timeout: onStop did not finish in time");
    }
    srv.stop_beside(deadline).await;
    srv.stop_telemetry(deadline.saturating_duration_since(tokio::time::Instant::now())).await;
}

/// Timeouts the listeners apply.
#[derive(Clone, Copy)]
pub(crate) struct Limits {
    pub headers_timeout: Duration,
    pub request_timeout: Duration,
    keep_alive: Duration,
    shutdown_timeout: Duration,
}

impl Limits {
    fn of(options: &ServeOptions) -> Limits {
        let set = &options.limits;
        // 0 is no limit, as on Node and Bun: a time that never comes (136 years).
        let limit = |time: Duration| if time.is_zero() { Duration::from_secs(1 << 32) } else { time };
        // A connection that waits costs little where it makes room for another one.
        let limited = set.connections.unwrap_or(d::LIMIT_CONNECTIONS) > 0;
        let keep_alive = if limited { d::KEEP_ALIVE_TIMEOUT_LIMITED } else { d::KEEP_ALIVE_TIMEOUT };
        Limits {
            headers_timeout: limit(Duration::from_millis(set.headers_timeout.unwrap_or(d::HEADERS_TIMEOUT))),
            request_timeout: limit(Duration::from_millis(set.request_timeout.unwrap_or(d::REQUEST_TIMEOUT))),
            keep_alive: limit(Duration::from_secs(set.keep_alive_timeout.unwrap_or(keep_alive))),
            shutdown_timeout: Duration::from_millis(options.shutdown.timeout.unwrap_or(d::SHUTDOWN_TIMEOUT)),
        }
    }
}

/// What every listener shares.
struct Shared {
    srv: Arc<Server>,
    limits: Limits,
    /// `server.proxyProtocol`: every connection to a public address starts with a PROXY header.
    proxied: bool,
    /// A server in Duoryn has the public address, and every connection but those of the admin listener is its.
    behind: bool,
    /// `limits.connections`, for every listener but the admin one.
    connections: Option<Arc<Connections>>,
}

/// What one listener adds: TLS (with `Alt-Svc` when HTTP/3 runs on its port), or the admin side.
struct Endpoint {
    secure: Option<Arc<Secure>>,
    /// Read on the TLS side only: without the `tls` feature there is no HTTP/3 to announce.
    #[cfg_attr(not(feature = "tls"), allow(dead_code))]
    alt_svc: Option<http::HeaderValue>,
    admin: bool,
}

fn builder(limits: Limits) -> Builder<Streams> {
    let mut builder = Builder::new(Streams(limits.request_timeout));
    builder
        .http1()
        .timer(crate::header_timer::HeaderTimer::new(limits.keep_alive))
        .header_read_timeout(limits.headers_timeout);
    builder.http2().timer(TokioTimer::new()).keep_alive_interval(limits.keep_alive);
    builder
}

/// What HTTPS adds to the TCP side: the handshake, and mutual TLS's verifier.
#[cfg(feature = "tls")]
struct Secure {
    acceptor: tokio_rustls::TlsAcceptor,
    config: Arc<rustls::ServerConfig>,
    http3: bool,
    /// What `Alt-Svc` says of HTTP/3 (`altSvcMaxAge`), on each port it runs on.
    tls: crate::spec::TlsOptions,
    client: Option<Arc<dyn rustls::server::danger::ClientCertVerifier>>,
}

/// A server built without the `tls` feature never has one.
#[cfg(not(feature = "tls"))]
enum Secure {}

#[cfg(feature = "tls")]
impl Secure {
    /// Starts HTTP/3 on `addr`'s port (UDP) when it is on; the `Alt-Svc` that says so.
    fn http3(
        &self,
        addr: SocketAddr,
        server: &Arc<Server>,
        limits: (Limits, Option<Arc<Connections>>),
        stop: tokio::sync::watch::Receiver<bool>,
        tasks: &mut JoinSet<()>,
    ) -> std::io::Result<Option<http::HeaderValue>> {
        if !self.http3 {
            return Ok(None);
        }
        let endpoint = crate::h3::endpoint(addr, (*self.config).clone()).map_err(std::io::Error::other)?;
        tasks.spawn(crate::h3::serve(endpoint, server.clone(), limits, stop, self.client.clone()));
        Ok(Some(crate::tls::alt_svc(addr.port(), &self.tls)))
    }
}

#[cfg(not(feature = "tls"))]
impl Secure {
    fn http3(
        &self,
        _addr: SocketAddr,
        _server: &Arc<Server>,
        _limits: (Limits, Option<Arc<Connections>>),
        _stop: tokio::sync::watch::Receiver<bool>,
        _tasks: &mut JoinSet<()>,
    ) -> std::io::Result<Option<http::HeaderValue>> {
        match *self {}
    }
}

/// Loads (or makes) the certificate and watches it for renewal; mutual TLS when `clientCa` is set.
#[cfg(feature = "tls")]
fn secure(
    tls: &crate::spec::TlsOptions,
    list: &[crate::listen::Address],
    server: &Server,
) -> std::io::Result<Arc<Secure>> {
    let dir = crate::tls::self_signed_dir(&server.options.env);
    let material =
        crate::tls::material(tls, &crate::listen::certificate_names(list), &dir).map_err(std::io::Error::other)?;
    // In `dev` and `preview` a self-signed certificate is what was asked for; in production, clients won't trust it.
    if let Some(path) = &material.self_signed
        && crate::options::stage() == "production"
    {
        eprintln!(
            "[fyrqo] server.tls: a self-signed certificate ({}), which clients won't trust. Give cert and key (or {} / {}) where real clients connect.",
            path.display(),
            d::ENV_TLS_CERT,
            d::ENV_TLS_KEY
        );
    }
    if crate::tls::http3(tls) && list.iter().any(|a| matches!(a, crate::listen::Address::Unix(_))) {
        eprintln!("[fyrqo] server.tls.http3: HTTP/3 runs on the TCP addresses only, not on Unix sockets");
    }
    let client = material.client.clone();
    let certs = crate::tls::Certs::from_material(material, tls.reload).map_err(std::io::Error::other)?;
    certs.watch();
    let config = Arc::new(
        crate::tls::server_config(certs, &[b"h2", b"http/1.1"], client.as_ref()).map_err(std::io::Error::other)?,
    );
    Ok(Arc::new(Secure {
        acceptor: tokio_rustls::TlsAcceptor::from(config.clone()),
        config,
        http3: crate::tls::http3(tls),
        tls: tls.clone(),
        client: client.map(|(v, _)| v),
    }))
}

/// Without the `tls` feature, TLS options stop the start: serving plain HTTP where HTTPS was asked for is worse.
#[cfg(not(feature = "tls"))]
fn secure(
    _tls: &crate::spec::TlsOptions,
    _list: &[crate::listen::Address],
    _server: &Server,
) -> std::io::Result<Arc<Secure>> {
    Err(std::io::Error::other(
        "[fyrqo] server.tls (or FYRQO_TLS_CERT / FYRQO_TLS_KEY) is set, and this server was built without TLS: set `server.tls` in fyrqo.config.ts and build again (it adds fyrqo-server's `tls` feature)",
    ))
}

/// Serves every listener until a stop or a signal, then drains: in-flight requests and background tasks finish
/// (up to the shutdown timeout).
async fn accept_loop(
    listeners: Vec<(crate::listeners::Bound, Endpoint)>,
    shared: Arc<Shared>,
    signals: Vec<String>,
    mut stop_rx: tokio::sync::watch::Receiver<bool>,
    (quit_tx, quit_rx): (tokio::sync::watch::Sender<bool>, tokio::sync::watch::Receiver<bool>),
    jobs: Arc<crate::jobs::Jobs>,
    (mut quic, front): (JoinSet<()>, Option<Arc<Front>>),
) {
    let open = Accepted::default();
    let accepting: Vec<_> = listeners
        .into_iter()
        .map(|(bound, endpoint)| {
            tokio::spawn(accept_on(bound, Arc::new(endpoint), shared.clone(), open.clone(), quit_rx.clone()))
        })
        .collect();
    let _interrupts = stop_or_signal(&mut stop_rx, &signals).await;
    let deadline = tokio::time::Instant::now() + shared.limits.shutdown_timeout;
    // It may still ask this server while it answers what it has. A stream ends with its channel, or it would wait for it.
    if let Some(front) = front {
        let grace = grace(shared.limits.shutdown_timeout);
        let _ = tokio::join!(
            front.stop(tokio::time::Instant::now() + grace),
            tokio::time::timeout(grace, shared.srv.close_channels()),
        );
    }
    let _ = quit_tx.send(true);
    for task in accepting {
        let _ = task.await;
    }
    let srv = &shared.srv;
    srv.drain();
    // Before the connections still open (keep-alive, WebSocket, a stream) close; all within the shutdown timeout.
    let left = deadline.saturating_duration_since(tokio::time::Instant::now());
    wind_down(srv, &jobs, left, deadline).await;
    let tcp = async {
        open.end.cancel();
        open.tasks.close();
        open.tasks.wait().await;
    };
    // A response can still have a streaming body after the handler has returned. Keep both
    // transports alive until they drain. Dropping the QUIC task set cancels any stragglers.
    let finished = tokio::time::timeout_at(deadline, async {
        srv.sockets.close();
        tokio::join!(tcp, srv.sockets.wait(), async { while quic.join_next().await.is_some() {} });
    })
    .await;
    if finished.is_err() {
        eprintln!("[fyrqo] shutdown timeout: dropping open connections");
        // The system tells the clients over TCP. Those over QUIC hear it from here, or wait for their own timeout.
        let _ = quit_tx.send(true);
        let told = async { while quic.join_next().await.is_some() {} };
        let _ = tokio::time::timeout(Duration::from_millis(250), told).await;
    }
}

/// The connections of every TCP and Unix listener, and what tells them to end once their answers are out.
#[derive(Clone, Default)]
struct Accepted {
    tasks: TaskTracker,
    end: CancellationToken,
}

/// The line in the log on a connection that could not be accepted.
fn not_accepted(address: &str, e: &std::io::Error) -> String {
    // `EMFILE` and `ENFILE`.
    let no_file_left = cfg!(unix) && matches!(e.raw_os_error(), Some(23 | 24));
    let help = if no_file_left {
        ". New visitors wait until others leave: let the process open more files (`LimitNOFILE` in a systemd unit, `ulimit -n` in a shell)"
    } else {
        ""
    };
    format!("[fyrqo] can't accept connections on {address}: {e}{help}")
}

/// Accepts on one listener until `quit`, then closes it (a Unix socket's file goes too).
async fn accept_on(
    bound: crate::listeners::Bound,
    endpoint: Arc<Endpoint>,
    shared: Arc<Shared>,
    open: Accepted,
    mut quit: tokio::sync::watch::Receiver<bool>,
) {
    use std::io::ErrorKind::{ConnectionAborted, ConnectionReset, Interrupted};
    let mut told: Option<tokio::time::Instant> = None;
    loop {
        tokio::select! {
            accepted = bound.accept() => {
                let (stream, peer) = match accepted {
                    Ok(accepted) => accepted,
                    // A client that left before its turn.
                    Err(e) if matches!(e.kind(), ConnectionAborted | ConnectionReset | Interrupted) => continue,
                    Err(e) => {
                        if told.is_none_or(|at| at.elapsed() >= Duration::from_millis(d::ACCEPT_LOG_MS)) {
                            told = Some(tokio::time::Instant::now());
                            eprintln!("{}", not_accepted(&bound.text(), &e));
                        }
                        tokio::select! {
                            () = tokio::time::sleep(Duration::from_millis(d::ACCEPT_RETRY_MS)) => continue,
                            _ = quit.changed() => break,
                        }
                    }
                };
                // A token of its own: asking a shared one takes a lock that all connections share.
                let end = open.end.child_token();
                // `limits.connections` counts those of visitors.
                let visitor = !endpoint.admin && !shared.behind;
                let held = shared.connections.as_ref().filter(|_| visitor).map(Connections::open);
                open.tasks.spawn(connection(stream, peer, endpoint.clone(), shared.clone(), (end, held)));
            }
            _ = quit.changed() => break,
        }
    }
    bound.close();
}

/// One connection: its PROXY header (with `proxyProtocol`), the TLS handshake (bounded by the headers timeout),
/// then HTTP/1.1 or HTTP/2 until it closes.
async fn connection(
    stream: Box<dyn crate::listeners::Io>,
    peer: Option<SocketAddr>,
    endpoint: Arc<Endpoint>,
    shared: Arc<Shared>,
    (end, held): (CancellationToken, Option<Arc<Held>>),
) {
    let mut stream = crate::listeners::Taken::new(stream, shared.limits.request_timeout);
    let mut conn = Conn {
        remote: peer.map(|p| p.ip().to_string()),
        admin: endpoint.admin,
        behind: shared.behind && !endpoint.admin,
        ..Conn::default()
    };
    // The admin listener is for the cluster's own probes and scrapers, not behind the load balancer.
    if shared.proxied && !endpoint.admin {
        let header = crate::proxy_protocol::read_header(&mut stream, shared.limits.headers_timeout);
        match unless_closed(held.as_ref(), header).await {
            Some(Ok(Some((address, _)))) => conn.remote = Some(address),
            // LOCAL (the balancer's own check) or UNKNOWN: the socket's peer stays.
            Some(Ok(None)) => {}
            Some(Err(_)) | None => return,
        }
    }
    match &endpoint.secure {
        #[cfg(feature = "tls")]
        Some(t) => {
            let handshake = tokio::time::timeout(shared.limits.headers_timeout, t.acceptor.accept(stream));
            let Some(Ok(Ok(stream))) = unless_closed(held.as_ref(), handshake).await else {
                return;
            };
            if let Some(verifier) = &t.client {
                conn.peer = crate::tls::peer(stream.get_ref().1, verifier).map(Arc::new);
            }
            let h2 = stream.get_ref().1.alpn_protocol() == Some(b"h2");
            requests(stream, conn, &shared, Some(endpoint.alt_svc.clone()), h2, (end, held)).await;
        }
        #[cfg(not(feature = "tls"))]
        Some(t) => match **t {},
        None => requests(stream, conn, &shared, None, false, (end, held)).await,
    }
}

/// Answers the requests of a connection until it closes. It ends once its answers are out when the server stops, and when
/// it has been idle over HTTP/2 for too long, or `held` says so. `h2`: the handshake chose HTTP/2. `secure`: as for [`service`].
async fn requests(
    stream: impl crate::listeners::Io,
    conn: Conn,
    shared: &Shared,
    secure: Option<Option<http::HeaderValue>>,
    h2: bool,
    (end, held): (CancellationToken, Option<Arc<Held>>),
) {
    let mut limits = shared.limits;
    if conn.behind {
        // The program in front keeps its connections. One that ends as a request comes would lose the request.
        limits.keep_alive = Duration::from_secs(1 << 32);
    }
    let streams = OpenStreams::new(h2, limits.headers_timeout, limits.keep_alive);
    let leaving = held.as_ref().map(|_| Leaving::default());
    let stream = Flushed { stream, leaving: leaving.clone() };
    let limit = held.clone().zip(leaving);
    let service = service(shared.srv.clone(), conn, limits.request_timeout, secure, (streams.clone(), limit));
    let builder = builder(limits);
    let mut served = std::pin::pin!(builder.serve_connection_with_upgrades(TokioIo::new(stream), service));
    tokio::select! {
        biased;
        _ = served.as_mut() => return,
        () = end.cancelled() => {}
        () = streams.idle() => {}
        () = to_close(held.as_ref()) => {}
    }
    served.as_mut().graceful_shutdown();
    tokio::select! {
        _ = served => {}
        () = to_cut(held.as_ref()) => {}
    }
}

/// One connection's service. Over TLS, an HTTP/1.1 request's URL is `https` (its request line has no scheme), and
/// with HTTP/3 on, each answer says where to find it (`Alt-Svc`).
fn service(
    srv: Arc<Server>,
    conn: Conn,
    request_timeout: Duration,
    secure: Option<Option<http::HeaderValue>>,
    (streams, limit): (OpenStreams, Option<(Arc<Held>, Leaving)>),
) -> impl hyper::service::Service<
    hyper::Request<Incoming>,
    Response = http::Response<Sent>,
    Error = Infallible,
    Future = impl std::future::Future<Output = Result<http::Response<Sent>, Infallible>> + Send,
> + Clone {
    // The connection's own, so that a request writes to no counter that other processors write to (`fyrqo::near`).
    let own = Arc::new((srv, secure, crate::visitor::runs()));
    hyper::service::service_fn(move |mut req: hyper::Request<Incoming>| {
        let own = own.clone();
        let mut busy = limit.as_ref().map(|(held, _)| held.begin());
        let leaving = limit.as_ref().map(|(_, leaving)| leaving.clone());
        let mut conn = Conn { over: busy.as_ref().is_some_and(|b| b.over), ..conn.clone() };
        let stream = streams.open(req.version());
        async move {
            let (srv, secure, runs) = &*own;
            let on_upgrade = hyper::upgrade::on(&mut req);
            let key = req.headers().get("sec-websocket-key").cloned();
            let (mut parts, body) = req.into_parts();
            if secure.is_some() && parts.uri.scheme().is_none() {
                parts.uri = https_uri(&parts);
            }
            if conn.behind {
                let peer = parts.headers.remove(d::PEER_HEADER);
                conn.remote =
                    peer.and_then(|peer| Some(peer.to_str().ok()?.to_string())).filter(|peer| !peer.is_empty());
            }
            let version = parts.version;
            let request = http::Request::from_parts(parts, incoming_body(body, request_timeout));
            let mut response = srv.answer(request, conn, runs).await;
            if let Some(Some(alt)) = secure {
                response.headers_mut().insert(http::header::ALT_SVC, alt.clone());
            }
            let response = crate::ws::finish_upgrade(response, key, on_upgrade, &srv.sockets, &mut busy);
            let busy = match leaving.filter(|_| version != http::Version::HTTP_2) {
                Some(leaving) => leaving.after(busy),
                None => busy.into(),
            };
            Ok::<_, Infallible>(response.map(|body| Sent::new(body, version, stream, busy)))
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

/// Waits for a stop or one of `signals`. A signal that comes again changes nothing: a service manager sends it to every
/// process of a group, and tokio's handlers stay. Only a second Ctrl+C at a terminal ends the process at once, for as
/// long as the caller keeps what this returns.
async fn stop_or_signal(stop: &mut tokio::sync::watch::Receiver<bool>, signals: &[String]) -> JoinSet<()> {
    let pressed = tokio::select! {
        _ = stop.changed() => None,
        pressed = wait_signal(signals) => pressed,
    };
    let mut interrupts = JoinSet::new();
    if signals.iter().any(|s| s == "SIGINT") {
        interrupts.spawn(end_on_interrupt(pressed));
    }
    interrupts
}

/// Ends the process on a Ctrl+C that comes after the first one, `pressed`. Sooner than `SHUTDOWN_AGAIN` it is the same
/// key press: a process gets it from the terminal and from the command that started it.
async fn end_on_interrupt(mut pressed: Option<std::time::Instant>) {
    use std::io::IsTerminal;
    while tokio::signal::ctrl_c().await.is_ok() {
        let again = pressed.get_or_insert_with(std::time::Instant::now).elapsed();
        let at_terminal = std::io::stdin().is_terminal() || std::io::stdout().is_terminal();
        if again > Duration::from_millis(d::SHUTDOWN_AGAIN) && (at_terminal || std::io::stderr().is_terminal()) {
            std::process::exit(130);
        }
    }
}

/// Waits for one of `signals`. When it was Ctrl+C: since when.
async fn wait_signal(signals: &[String]) -> Option<std::time::Instant> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut streams = Vec::new();
        for s in signals {
            let kind = match s.as_str() {
                "SIGTERM" => SignalKind::terminate(),
                "SIGINT" => SignalKind::interrupt(),
                "SIGHUP" => SignalKind::hangup(),
                "SIGQUIT" => SignalKind::quit(),
                _ => continue,
            };
            if let Ok(st) = signal(kind) {
                streams.push((st, kind == SignalKind::interrupt()));
            }
        }
        if !streams.is_empty() {
            let waits = streams.iter_mut().map(|(st, interrupt)| {
                Box::pin(async move {
                    st.recv().await;
                    *interrupt
                })
            });
            let (interrupt, ..) = futures_util::future::select_all(waits).await;
            return interrupt.then(std::time::Instant::now);
        }
    }
    #[cfg(not(unix))]
    if !signals.is_empty() && tokio::signal::ctrl_c().await.is_ok() {
        return Some(std::time::Instant::now());
    }
    futures_util::future::pending().await
}
