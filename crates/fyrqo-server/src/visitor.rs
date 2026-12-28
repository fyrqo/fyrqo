//! What becomes of a request whose visitor leaves before the answer: the same over HTTP/1.1, HTTP/2 and HTTP/3.

use crate::server::{Conn, Server};
use futures_util::{FutureExt, TryStreamExt};
use fyrqo::defaults as d;
use fyrqo::{Body, BoxFuture, Request, Response};
use http::{HeaderName, Method};
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

pub(crate) const IDEMPOTENCY_KEY: HeaderName = HeaderName::from_static("idempotency-key");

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

/// Runs a request that may change something to its end, whatever its visitor does. One who leaves, or sends the form a
/// second time, does not stop it between two writes: `gone` tells it that they have left.
pub(crate) async fn to_its_end<F>(
    tasks: &TaskTracker,
    request: Request,
    run: impl FnOnce(Request, Option<CancellationToken>) -> F,
) -> Response
where
    F: Future<Output = Response> + Send + 'static,
{
    let gone = CancellationToken::new();
    let cut = gone.clone();
    let request = request.map(|body| match body {
        // A body that breaks off says so too, before the app sees that error.
        Body::Stream(chunks) => Body::stream(chunks.inspect_err(move |e| {
            if !matches!(e.to_string().as_str(), fyrqo::body::TOO_SLOW | fyrqo::body::MALFORMED) {
                cut.cancel();
            }
        })),
        whole => whole,
    });
    let work = AssertUnwindSafe(run(request, Some(gone.clone()))).catch_unwind();
    let work = work.map(|answer| answer.unwrap_or_else(|_| fyrqo::text("Internal Server Error", 500)));
    ToItsEnd { work: Some(Box::pin(work)), tasks, gone }.await
}

/// The work of a request in the future of its visitor. That one is dropped when the connection or the stream closes: the
/// work goes on in a task of its own then.
struct ToItsEnd<'a> {
    /// `None` once it is done.
    work: Option<BoxFuture<'static, Response>>,
    tasks: &'a TaskTracker,
    gone: CancellationToken,
}

impl Future for ToItsEnd<'_> {
    type Output = Response;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Response> {
        let Some(work) = &mut self.work else { return Poll::Pending };
        let answer = work.as_mut().poll(cx);
        if answer.is_ready() {
            self.work = None;
        }
        answer
    }
}

impl Drop for ToItsEnd<'_> {
    fn drop(&mut self) {
        if let Some(work) = self.work.take() {
            self.gone.cancel();
            // There is none when the process ends.
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                self.tasks.spawn_on(work, &runtime);
            }
        }
    }
}

/// [`to_its_end`], in one of the places of its connection ([`runs`]). It keeps that when its visitor leaves, so opening
/// and closing streams starts no more of them.
pub(crate) async fn in_its_place<F>(
    runs: &Arc<Semaphore>,
    tasks: &TaskTracker,
    request: Request,
    run: impl FnOnce(Request, Option<CancellationToken>) -> F,
) -> Response
where
    F: Future<Output = Response> + Send + 'static,
{
    let place = runs.clone().acquire_owned().await;
    to_its_end(tasks, request, |request, gone| {
        let work = run(request, gone);
        async move {
            let _place = place;
            work.await
        }
    })
    .await
}

/// How many requests of one connection may run that go on without their visitor.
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
        let server = self.clone();
        in_its_place(runs, &self.tasks, request, |mut request, gone| async move {
            let mut conn = Conn { gone, ..conn };
            server.fetch_from(&mut request, &mut conn).await
        })
        .await
    }
}
