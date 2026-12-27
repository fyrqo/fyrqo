//! What becomes of a request whose visitor leaves before the answer: the same over HTTP/1.1, HTTP/2 and HTTP/3.

use crate::server::{Conn, Server};
use futures_util::TryStreamExt;
use fyrqo::defaults as d;
use fyrqo::{Body, Request, Response};
use http::{HeaderName, Method};
use std::future::Future;
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

const IDEMPOTENCY_KEY: HeaderName = HeaderName::from_static("idempotency-key");

/// On a request that goes on without its visitor: cancelled when they have left.
#[derive(Clone)]
pub(crate) struct Gone(pub CancellationToken);

/// What a request has to `wait` for before the app runs it. `None` when its visitor leaves meanwhile: nothing has
/// begun, so nothing runs for them.
pub(crate) async fn while_here<T>(gone: Option<&CancellationToken>, wait: impl Future<Output = T>) -> Option<T> {
    let Some(gone) = gone else { return Some(wait.await) };
    tokio::select! {
        // In this order: a request that need not wait runs, however fast its visitor leaves.
        biased;
        done = wait => Some(done),
        () = gone.cancelled() => None,
    }
}

/// Whether a request only reads: it may end with its visitor, half-way.
pub(crate) fn only_reads(request: &Request) -> bool {
    matches!(*request.method(), Method::GET | Method::HEAD | Method::OPTIONS)
        && !request.headers().contains_key(IDEMPOTENCY_KEY)
}

/// Runs a request that may change something to its end, in a task of its own. A visitor who leaves, or sends the form a
/// second time, does not stop it between two writes. [`Gone`] tells it that they have left.
pub(crate) async fn to_its_end<F>(tasks: &TaskTracker, request: Request, run: impl FnOnce(Request) -> F) -> Response
where
    F: Future<Output = Response> + Send + 'static,
{
    let gone = CancellationToken::new();
    let cut = gone.clone();
    let mut request = request.map(|body| match body {
        // A body that breaks off says so too, before the app sees that error.
        Body::Stream(chunks) => Body::stream(chunks.inspect_err(move |e| {
            if !matches!(e.to_string().as_str(), fyrqo::body::TOO_SLOW | fyrqo::body::MALFORMED) {
                cut.cancel();
            }
        })),
        whole => whole,
    });
    request.extensions_mut().insert(Gone(gone.clone()));
    let running = tasks.spawn(run(request));
    // This future is dropped when the connection or the stream closes, and the guard with it.
    let visitor = gone.drop_guard();
    let answer = running.await;
    visitor.disarm();
    answer.unwrap_or_else(|_| fyrqo::text("Internal Server Error", 500))
}

/// How many requests of one connection may run in tasks of their own.
pub(crate) fn runs() -> Arc<Semaphore> {
    Arc::new(Semaphore::new(usize::try_from(d::CONNECTION_RUNS).unwrap_or(Semaphore::MAX_PERMITS)))
}

impl Server {
    /// Answers one request of a connection, whose [`runs`] these are. Nothing but the app's own limits ends a request
    /// that may change something: `requestTimeout` is for receiving it, and a stop waits for it.
    pub(crate) async fn answer(
        self: &Arc<Self>,
        request: &mut Request,
        conn: &mut Conn,
        runs: &Arc<Semaphore>,
    ) -> Response {
        if only_reads(request) {
            return self.fetch_from(request, conn).await;
        }
        Box::pin(self.answer_to_its_end(std::mem::take(request), std::mem::take(conn), runs)).await
    }

    async fn answer_to_its_end(self: &Arc<Self>, request: Request, conn: Conn, runs: &Arc<Semaphore>) -> Response {
        // The run keeps its place when its visitor leaves, so opening and closing streams starts no more of them.
        let place = runs.clone().acquire_owned().await;
        let server = self.clone();
        to_its_end(&self.tasks, request, |request| async move {
            let _place = place;
            server.fetch_on(request, conn).await
        })
        .await
    }
}
