//! When an HTTP/2 connection is idle: no stream is open on it. hyper ends an idle HTTP/1.1 connection by itself, and of
//! one over HTTP/2 it only asks whether the other side still answers. A browser does, for as long as its tab is open.

use futures_util::StreamExt;
use fyrqo::{Body, Response};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::time::Instant;

/// The streams of one connection.
#[derive(Clone)]
pub(crate) struct OpenStreams(Arc<Mutex<Use>>);

struct Use {
    open: usize,
    /// When the last one ended.
    since: Instant,
    /// How long the connection may have none.
    limit: Duration,
    /// `limit` once a request says that this is HTTP/2.
    keep_alive: Duration,
}

/// An open stream: it ends when this drops.
pub(crate) struct Open(OpenStreams);

impl Drop for Open {
    fn drop(&mut self) {
        let mut streams = self.0.lock();
        streams.open -= 1;
        streams.since = Instant::now();
    }
}

impl Open {
    /// Keeps the stream open until its answer has gone out. One in memory is on its way already.
    pub fn until_sent(self, response: Response) -> Response {
        response.map(|body| match body {
            Body::Stream(chunks) => Body::stream(chunks.inspect(move |_| {
                let _ = &self;
            })),
            whole => whole,
        })
    }
}

impl OpenStreams {
    /// `h2`: the handshake chose HTTP/2. Otherwise the first request says it, and hyper ends an HTTP/1.1 connection that
    /// sends none in `headers_timeout`. `keep_alive`: `keepAliveTimeout`, no limit at 0.
    pub fn new(h2: bool, headers_timeout: Duration, keep_alive: Duration) -> OpenStreams {
        let keep_alive = if keep_alive.is_zero() { Duration::MAX } else { keep_alive };
        let limit = if h2 { keep_alive } else { keep_alive.saturating_add(headers_timeout) };
        OpenStreams(Arc::new(Mutex::new(Use { open: 0, since: Instant::now(), limit, keep_alive })))
    }

    fn lock(&self) -> MutexGuard<'_, Use> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The stream of a request that came with this version. HTTP/1.1 has none.
    pub fn open(&self, version: http::Version) -> Option<Open> {
        let mut streams = self.lock();
        if version != http::Version::HTTP_2 {
            streams.limit = Duration::MAX;
            return None;
        }
        streams.limit = streams.keep_alive;
        streams.open += 1;
        Some(Open(self.clone()))
    }

    /// Resolves when the connection has had no stream for as long as it may.
    pub async fn idle(&self) {
        loop {
            let left = {
                let streams = self.lock();
                let idle = if streams.open > 0 { Duration::ZERO } else { streams.since.elapsed() };
                streams.limit.saturating_sub(idle)
            };
            if left.is_zero() {
                return;
            }
            tokio::time::sleep(left).await;
        }
    }
}
