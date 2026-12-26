//! The answers of an HTTP/2 connection. One whose client takes nothing of it ends alone: the other answers of the
//! connection go on. (A client that reads nothing at all loses its connection: `listeners::Taken`.) And what an answer
//! had before it broke goes out first, over HTTP/1.1 as well.

use crate::connections::AtWork;
use crate::idle::Open;
use bytes::Bytes;
use fyrqo::Body;
use fyrqo::body::BoxError;
use http_body::{Frame, SizeHint};
use std::cell::Cell;
use std::pin::{Pin, pin};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::time::{Instant, Sleep, sleep_until};

/// Bytes of an answer that go out at once: what waits for the client beyond its window. A frame has as many.
pub(crate) const PIECE: usize = 16 * 1024;

thread_local! {
    /// When the answer that is polled gave its last piece, while its client has to take that before it is asked for more.
    static GIVEN: Cell<Option<Instant>> = const { Cell::new(None) };
}

/// Runs the streams of a connection, each until its client has taken nothing of the answer for so long.
#[derive(Clone, Copy)]
pub(crate) struct Streams(pub Duration);

impl<F> hyper::rt::Executor<F> for Streams
where
    F: Future<Output = ()> + Send + 'static,
{
    fn execute(&self, stream: F) {
        let limit = self.0;
        tokio::spawn(async move {
            let mut stream = pin!(stream);
            let mut given = None;
            let mut waiting: Option<Pin<Box<Sleep>>> = None;
            // hyper waits for the client by itself and asks nobody meanwhile. A stream that is dropped is reset.
            std::future::poll_fn(|cx| {
                GIVEN.set(given);
                let ended = stream.as_mut().poll(cx);
                given = GIVEN.take();
                let Some(since) = given.filter(|_| ended.is_pending()) else {
                    waiting = None;
                    return ended;
                };
                let timer = waiting.get_or_insert_with(|| Box::pin(sleep_until(since + limit)));
                if timer.deadline() != since + limit {
                    timer.as_mut().reset(since + limit);
                }
                timer.as_mut().poll(cx)
            })
            .await;
        });
    }
}

/// An answer on its way out. Over HTTP/2 it goes in pieces, and says when it waits for its client.
pub(crate) struct Sent {
    body: Body,
    /// What is left of the body's last chunk.
    rest: Bytes,
    /// Why the body broke, while what came before it goes out.
    broke: Option<BoxError>,
    pieces: bool,
    /// The connection is not idle until the client has room for the last piece.
    _stream: Option<Open>,
    _busy: AtWork,
}

impl Sent {
    pub(crate) fn new(body: Body, version: http::Version, stream: Option<Open>, busy: AtWork) -> Sent {
        let pieces = version == http::Version::HTTP_2;
        Sent { body, rest: Bytes::new(), broke: None, pieces, _stream: stream, _busy: busy }
    }
}

impl http_body::Body for Sent {
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        if let Some(broke) = self.broke.take() {
            return Poll::Ready(Some(Err(broke)));
        }
        if self.rest.is_empty() {
            let next = Pin::new(&mut self.body).poll_frame(cx);
            // With an error hyper drops what it has not written, the head of the answer too. It writes when it has to wait.
            if let Poll::Ready(Some(Err(broke))) = next {
                self.broke = Some(broke);
                cx.waker().wake_by_ref();
                return Poll::Pending;
            }
            if !self.pieces {
                return next;
            }
            GIVEN.set(None);
            match next {
                Poll::Ready(Some(Ok(frame))) if frame.is_data() => self.rest = frame.into_data().unwrap_or_default(),
                next => return next,
            }
        }
        GIVEN.set(Some(Instant::now()));
        let piece = self.rest.len().min(PIECE);
        Poll::Ready(Some(Ok(Frame::data(self.rest.split_to(piece)))))
    }

    fn is_end_stream(&self) -> bool {
        self.rest.is_empty() && self.broke.is_none() && self.body.is_end_stream()
    }

    /// Asked for before the first piece: the length that the answer says.
    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}
