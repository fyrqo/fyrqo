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
        format!("http://{host}:{}/", self.addr.port())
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
    // `init` starts now, while the port opens: readiness is 503 until it has run.
    let starting = server.clone();
    tokio::spawn(async move { starting.start().await });
    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
    let addr = listener.local_addr()?;
    let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);
    let srv = server.clone();
    let done = tokio::spawn(async move {
        let graceful = hyper_util::server::graceful::GracefulShutdown::new();
        let mut builder = Builder::new(TokioExecutor::new());
        builder
            .http1()
            .timer(TokioTimer::new())
            .header_read_timeout(headers_timeout.min(keep_alive.max(headers_timeout)))
            .keep_alive(true);
        builder.http2().timer(TokioTimer::new()).keep_alive_interval(Some(keep_alive));
        let signal = wait_signal(signals);
        tokio::pin!(signal);
        loop {
            tokio::select! {
                accepted = listener.accept() => {
                    let Ok((stream, peer)) = accepted else { continue };
                    let _ = stream.set_nodelay(true);
                    let srv = srv.clone();
                    let service = hyper::service::service_fn(move |mut req: hyper::Request<Incoming>| {
                        let srv = srv.clone();
                        async move {
                            let on_upgrade = hyper::upgrade::on(&mut req);
                            let key = req.headers().get("sec-websocket-key").cloned();
                            let (parts, body) = req.into_parts();
                            let request = http::Request::from_parts(parts, incoming_body(body, request_timeout));
                            let response = srv.fetch(request, Some(peer.ip().to_string())).await;
                            Ok::<_, Infallible>(crate::ws::finish_upgrade(response, key, on_upgrade))
                        }
                    });
                    let conn = builder.serve_connection_with_upgrades(TokioIo::new(stream), service);
                    let conn = graceful.watch(conn.into_owned());
                    tokio::spawn(async move {
                        let _ = conn.await;
                    });
                }
                _ = stop_rx.changed() => break,
                () = &mut signal => break,
            }
        }
        drop(listener);
        srv.drain();
        let finished = tokio::time::timeout(shutdown_timeout, async {
            graceful.shutdown().await;
            srv.idle().await;
        })
        .await;
        if finished.is_err() {
            eprintln!("[fyrqo] shutdown timeout: dropping open connections");
        }
    });
    Ok(Running { addr, server, stop: stop_tx, done })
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
