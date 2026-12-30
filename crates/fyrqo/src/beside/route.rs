//! A handler of a route that is JavaScript (RFC 0046 §4): an endpoint's method, a loader or an action. The program does
//! all that is around it, and the handler runs in Bun with the request. `packages/fyrqo/src/serve/beside-route.ts` is the
//! other side.
//!
//! One call has many frames in both directions, and the first byte of each says what it is ([`to`], [`from`]). The first
//! one of all is the request ([`super::head`]). A body crosses piece by piece, when the side that reads it asks for more.

use super::values::{Reader, Unread, Writer};
use super::{answered, failed, head, http_answer, state};
use crate::body::BoxError;
use crate::{Body, BoxFuture, Ctx, Error, MaybeSend, MaybeSync, Response, Result, Value};
use bytes::Bytes;
use futures_channel::{mpsc, oneshot};
use futures_util::stream::FuturesUnordered;
use futures_util::{FutureExt, Stream, StreamExt};
use std::collections::HashMap;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::task::{Context, Poll, Waker};

/// What a frame to the JavaScript is.
pub(super) mod to {
    pub const CHUNK: u8 = 0;
    pub const END: u8 = 1;
    /// The request's body can't be read: the error.
    pub const BROKEN: u8 = 2;
    /// The answer to a question.
    pub const REPLY: u8 = 3;
    /// So many bytes of the answer's body were read.
    pub const READ: u8 = 4;
    /// Nobody reads the answer, or the rest of its body. A second byte is 1 when the visitor has left.
    pub const UNWANTED: u8 = 5;
    /// The request, first of all. Others that arrive after the last one from the JavaScript begin nothing.
    pub const HEAD: u8 = 6;
}

/// What a frame from the JavaScript is.
mod from {
    pub const ANSWER: u8 = 0;
    pub const CHUNK: u8 = 1;
    pub const END: u8 = 2;
    /// The answer's body broke off: the error.
    pub const BROKEN: u8 = 3;
    /// The next piece of the request's body, please.
    pub const PULL: u8 = 4;
    /// A question about the app's stores and the like, with its number.
    pub const ASK: u8 = 5;
    /// Something done to the request.
    pub const DO: u8 = 6;
    /// Work goes on after the answer (`ctx.defer`), by its number.
    pub const DEFER: u8 = 7;
    /// That work, or a promise in the data, has settled.
    pub const SETTLED: u8 = 8;
    /// The last frame.
    pub const OVER: u8 = 9;
}

/// How an answer goes on after the byte [`answered`] has: a response with its status, its headers and its body.
const RESPONSE: u8 = 4;

/// The bits of a response's second byte.
mod response {
    /// The handler threw it.
    pub const THROWN: u8 = 1;
    /// A conditional request can be answered from its tag.
    pub const BUFFERED: u8 = 2;
    /// The body is in the frame. Without this bit and the next one there is none.
    pub const WHOLE: u8 = 4;
    /// The body follows, piece by piece.
    pub const STREAM: u8 = 8;
    /// All of it is there already, so it is one body with a length.
    pub const SIZED: u8 = 16;
    /// After the status: how many bytes the body that follows has.
    pub const LENGTH: u8 = 32;
}

/// The largest piece of a request's body in one frame.
const PIECE: usize = 1024 * 1024;
/// What was read of an answer's body before the JavaScript hears of it.
const TELL: usize = crate::defaults::BESIDE_WINDOW as usize / 4;

/// Takes frames of one call to the JavaScript.
pub trait Carrier: MaybeSend + MaybeSync {
    /// Resolves when the frame is on its way, also to a process that has ended.
    fn send(&self, frame: Vec<u8>) -> BoxFuture<'static, ()>;
}

/// One call of a handler, as the host carries it ([`Platform::beside_route`](crate::Platform::beside_route)).
pub struct Line {
    pub to: Arc<dyn Carrier>,
    /// What the JavaScript sends.
    pub frames: Frames,
}

/// The frames of one call as they come. They end with the process, when the [`Feed`] is dropped.
pub struct Frames(mpsc::UnboundedReceiver<Vec<u8>>);

/// Takes what the JavaScript sends for one call.
pub struct Feed(mpsc::UnboundedSender<Vec<u8>>);

impl Feed {
    pub fn new() -> (Feed, Frames) {
        let (feed, frames) = mpsc::unbounded();
        (Feed(feed), Frames(frames))
    }

    pub fn frame(&self, frame: Vec<u8>) {
        // Nobody takes it once the call is over.
        let _ = self.0.unbounded_send(frame);
    }
}

/// Runs the endpoint `id` (`src/routes/api/x/+server.ts#GET`) for the request of `ctx`.
///
/// # Errors
/// What it threw or returned as an error, a 503 while the JavaScript is started again, and an error when it ends before
/// it answers.
pub async fn endpoint(id: &'static str, ctx: Arc<Ctx>) -> Result<Response> {
    match run(id, ctx, true).await? {
        Answer::Data(data) => crate::codec::returned(data),
        Answer::Response { response, thrown: true } => Err(Error::Response(response)),
        Answer::Response { response, thrown: false } => Ok(response),
    }
}

/// Runs the loader or the action `id`. A response in place of data is an `Err`: it answers the request.
///
/// # Errors
/// As [`endpoint`].
pub async fn load(id: &'static str, ctx: Arc<Ctx>) -> Result<Value> {
    match run(id, ctx, false).await? {
        Answer::Data(data) => Ok(data),
        Answer::Response { response, .. } => Err(Error::Response(response)),
    }
}

/// What a host without JavaScript says of a handler.
#[doc(hidden)]
pub fn none() -> BoxFuture<'static, Result<Line>> {
    Box::pin(async { Err(super::no_javascript("This route")) })
}

enum Answer {
    Data(Value),
    Response { response: Response, thrown: bool },
}

async fn run(id: &'static str, ctx: Arc<Ctx>, endpoint: bool) -> Result<Answer> {
    let head = head::head(id, endpoint, &ctx)?;
    let platform = ctx.platform.clone();
    let Line { to, frames } = platform.beside_route(id, head).await?;
    let (signal, signals) = mpsc::unbounded();
    let call = Call {
        id,
        gone: Some(platform.gone()),
        ctx,
        to,
        frames: frames.0,
        signal,
        signals,
        waits: true,
        ready: None,
        body: None,
        request: Request::Untouched,
        later: HashMap::new(),
        work: FuturesUnordered::new(),
        held: FuturesUnordered::new(),
        read: 0,
        over: false,
    };
    // Here until there is an answer: another task would wake two more threads for each request.
    let mut asked = Asked { call: Some(call), platform };
    let (answer, sized) = asked.answer().await?;
    drop(asked);
    match answer {
        Answer::Response { response, thrown } if sized => {
            let (head, body) = response.into_parts();
            let body = body.bytes(None).await.map_err(|e| crate::other(e.to_string()))?;
            Ok(Answer::Response { response: Response::from_parts(head, body.into()), thrown })
        }
        answer => Ok(answer),
    }
}

fn ended(id: &str) -> Error {
    crate::other(format!("{}: Bun ended before it answered this call", super::name(id)))
}

/// A call that has no answer yet.
struct Asked {
    call: Option<Call>,
    platform: Arc<dyn crate::Platform>,
}

impl Asked {
    async fn answer(&mut self) -> Result<(Answer, bool)> {
        let Some(call) = &mut self.call else { return Err(crate::other("no call")) };
        call.answer().await
    }
}

impl Drop for Asked {
    fn drop(&mut self) {
        let Some(mut call) = self.call.take() else { return };
        if std::thread::panicking() {
            // Nothing more than to say so: a second panic here would end the server.
            let _ = call.to.send(vec![to::UNWANTED, 1]).now_or_never();
            return;
        }
        if call.waits {
            // Nobody waits any more: the visitor has left, or the time is up. Settled here and now: an answer that is
            // among the frames already has nobody to take it.
            call.unwanted(true);
        }
        // Most often the last frame has come with the answer.
        if call.poll_done(&mut Context::from_waker(Waker::noop())).is_pending() {
            // A task of its own: what the handler defers, and a body that somebody reads slowly, go on after the answer.
            crate::platform::background(&self.platform, Box::pin(std::future::poll_fn(move |cx| call.poll_done(cx))));
        }
    }
}

/// Whether the answer has left the app. A body that is dropped before was dropped by a hook, and the visitor is there.
#[derive(Clone, Default)]
pub(crate) struct Sent(Arc<AtomicBool>);

/// The answer has left the app when this is dropped.
pub(crate) struct OnceSent(pub Option<Sent>);

impl Drop for OnceSent {
    fn drop(&mut self) {
        if let Some(sent) = &self.0 {
            sent.0.store(true, Relaxed);
        }
    }
}

enum Signal {
    /// Of the answer's body, this many bytes went on.
    Read(usize),
    /// The answer or its body was dropped, by a visitor that left or not.
    Unwanted { left: bool },
}

/// Says that nobody waits any more, unless all is `sent`.
struct Left {
    signal: mpsc::UnboundedSender<Signal>,
    answer: Option<Sent>,
    sent: bool,
}

impl Drop for Left {
    fn drop(&mut self) {
        if !self.sent {
            let left = self.answer.as_ref().is_none_or(|answer| answer.0.load(Relaxed));
            let _ = self.signal.unbounded_send(Signal::Unwanted { left });
        }
    }
}

/// The body of an answer, as its pieces come.
struct Pieces {
    pieces: mpsc::UnboundedReceiver<Result<Bytes, BoxError>>,
    left: Left,
}

impl Stream for Pieces {
    type Item = Result<Bytes, BoxError>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        let next = std::task::ready!(self.pieces.poll_next_unpin(cx));
        if let Some(Ok(piece)) = &next {
            let _ = self.left.signal.unbounded_send(Signal::Read(piece.len()));
        } else {
            self.left.sent = true;
        }
        Poll::Ready(next)
    }
}

/// What is left of a body after a piece of it, and how much was read.
type Rest = Option<(Body, usize)>;

/// The body of the request, which nobody touches before the handler reads it.
enum Request {
    Untouched,
    /// Where it is, and how much of it was read.
    Open(Body, usize),
    /// The next piece is on its way.
    Reading(BoxFuture<'static, (Vec<u8>, Rest)>),
    Over,
}

enum Event {
    Frame(Option<Vec<u8>>),
    Signal(Signal),
    /// The visitor has left.
    Gone,
    /// The next piece of the request's body.
    Piece(Vec<u8>, Rest),
}

type Settled = Result<Value>;

/// One call at work.
struct Call {
    id: &'static str,
    ctx: Arc<Ctx>,
    to: Arc<dyn Carrier>,
    frames: mpsc::UnboundedReceiver<Vec<u8>>,
    signal: mpsc::UnboundedSender<Signal>,
    signals: mpsc::UnboundedReceiver<Signal>,
    gone: Option<BoxFuture<'static, ()>>,
    /// Somebody waits for the answer.
    waits: bool,
    /// The answer, and whether its body is to be put together. Deferred work can hold it (`app.deferMaxTasks`).
    ready: Option<Result<(Answer, bool)>>,
    body: Option<mpsc::UnboundedSender<Result<Bytes, BoxError>>>,
    request: Request,
    /// Who waits for the promises in the data and for deferred work.
    later: HashMap<u32, oneshot::Sender<Settled>>,
    /// Questions that are being answered, and frames on their way.
    work: FuturesUnordered<BoxFuture<'static, ()>>,
    held: FuturesUnordered<BoxFuture<'static, ()>>,
    /// How much of the answer's body was read since the JavaScript heard of it.
    read: usize,
    over: bool,
}

impl Call {
    /// Works until there is an answer. Given up, it can go on where it was: nothing is lost between two events.
    async fn answer(&mut self) -> Result<(Answer, bool)> {
        std::future::poll_fn(|cx| self.poll_answer(cx)).await
    }

    fn poll_answer(&mut self, cx: &mut Context<'_>) -> Poll<Result<(Answer, bool)>> {
        loop {
            self.poll_work(cx);
            if self.held.is_empty()
                && let Some(answer) = self.ready.take()
            {
                self.waits = false;
                return Poll::Ready(answer);
            }
            if self.is_done() {
                self.waits = false;
                return Poll::Ready(Err(ended(self.id)));
            }
            std::task::ready!(self.poll_event(cx));
        }
    }

    /// Works until all is done that the request began.
    fn poll_done(&mut self, cx: &mut Context<'_>) -> Poll<()> {
        loop {
            self.poll_work(cx);
            if self.is_done() {
                return Poll::Ready(());
            }
            std::task::ready!(self.poll_event(cx));
        }
    }

    fn is_done(&self) -> bool {
        self.over && self.work.is_empty() && self.held.is_empty()
    }

    /// Nobody takes the answer, or the rest of its body. `left`: because the visitor has.
    fn unwanted(&mut self, left: bool) {
        self.waits = false;
        self.ready = None;
        self.body = None;
        self.tell(vec![to::UNWANTED, left.into()]);
    }

    fn event(&mut self, event: Event) {
        match event {
            Event::Frame(Some(frame)) => {
                if self.frame(&frame).is_err() {
                    self.fail(&format!("{}: a frame can't be read", super::name(self.id)));
                }
            }
            Event::Frame(None) => {
                self.fail(&ended(self.id).to_string());
                self.work.clear();
                self.held.clear();
                self.over = true;
            }
            Event::Signal(Signal::Read(bytes)) => {
                self.read += bytes;
                if self.read >= TELL {
                    #[allow(clippy::cast_possible_truncation)]
                    let count = std::mem::take(&mut self.read).min(u32::MAX as usize) as u32;
                    self.tell([&[to::READ][..], &count.to_le_bytes()].concat());
                }
            }
            Event::Signal(Signal::Unwanted { left }) => self.unwanted(left),
            Event::Gone => self.tell(vec![to::UNWANTED, 1]),
            Event::Piece(frame, rest) => {
                self.request = rest.map_or(Request::Over, |(body, read)| Request::Open(body, read));
                self.tell(frame);
            }
        }
    }

    /// Goes on with what needs no event.
    fn poll_work(&mut self, cx: &mut Context<'_>) {
        while let Poll::Ready(Some(())) = self.work.poll_next_unpin(cx) {}
        while let Poll::Ready(Some(())) = self.held.poll_next_unpin(cx) {}
    }

    /// Takes the next event and does what it says. It is ready only when it has taken one from where they come, so who
    /// polls it again and again comes to an end.
    fn poll_event(&mut self, cx: &mut Context<'_>) -> Poll<()> {
        let event = std::task::ready!(self.poll_next(cx));
        self.event(event);
        Poll::Ready(())
    }

    fn poll_next(&mut self, cx: &mut Context<'_>) -> Poll<Event> {
        if self.over {
            // What is left is work: each piece of it wakes this task.
            return Poll::Pending;
        }
        if let Poll::Ready(frame) = self.frames.poll_next_unpin(cx) {
            return Poll::Ready(Event::Frame(frame));
        }
        if let Poll::Ready(Some(signal)) = self.signals.poll_next_unpin(cx) {
            return Poll::Ready(Event::Signal(signal));
        }
        if let Request::Reading(next) = &mut self.request
            && let Poll::Ready((frame, rest)) = next.poll_unpin(cx)
        {
            return Poll::Ready(Event::Piece(frame, rest));
        }
        if let Some(gone) = &mut self.gone
            && gone.poll_unpin(cx).is_ready()
        {
            self.gone = None;
            return Poll::Ready(Event::Gone);
        }
        Poll::Pending
    }

    /// Sends a frame. One that waits for room can be overtaken: no frame depends on the place of another.
    fn tell(&self, frame: Vec<u8>) {
        let mut sending = self.to.send(frame);
        // Most often there is room.
        if (&mut sending).now_or_never().is_none() {
            self.work.push(sending);
        }
    }

    /// Everything that waits gets the error.
    fn fail(&mut self, why: &str) {
        if self.waits {
            self.ready = Some(Err(crate::other(why)));
        }
        if let Some(body) = self.body.take() {
            let _ = body.unbounded_send(Err(why.into()));
        }
        for (_, waiting) in self.later.drain() {
            let _ = waiting.send(Err(crate::other(why)));
        }
    }

    /// Does what a frame says.
    fn frame(&mut self, frame: &[u8]) -> Result<(), Unread> {
        let (&what, rest) = frame.split_first().ok_or(Unread::Broken)?;
        match what {
            from::ANSWER => {
                let answer = self.answered(rest)?;
                // One that nobody waits for is dropped, and its body with it.
                self.ready = self.waits.then_some(answer);
            }
            from::CHUNK => {
                if let Some(body) = &self.body {
                    let _ = body.unbounded_send(Ok(Bytes::copy_from_slice(rest)));
                }
            }
            from::END => self.body = None,
            from::BROKEN => {
                let error = failed(&Reader::new(rest).whole()?);
                if let Some(body) = self.body.take() {
                    let _ = body.unbounded_send(Err(error.to_string().into()));
                }
            }
            from::PULL => self.pull(),
            from::ASK => {
                let (number, call) = self.numbered(rest)?;
                let call = call.whole()?.items().to_vec();
                self.ask(number, call);
            }
            from::DO => {
                let call = Reader::new(rest).whole()?;
                if let Err(e) = state::perform(&self.ctx, call.items()) {
                    let what = format!("ctx.{}: {e}", call.items().first().cloned().unwrap_or_default().to_js_string());
                    self.report(&what);
                }
            }
            from::DEFER => {
                let (number, _) = self.numbered(rest)?;
                self.defer(number);
            }
            from::SETTLED => {
                let (number, _) = self.numbered(rest)?;
                let settled = self.settled(rest.get(4..).unwrap_or_default())?;
                if let Some(waiting) = self.later.remove(&number) {
                    let _ = waiting.send(settled);
                }
            }
            from::OVER => {
                self.over = true;
                if self.waits && self.ready.is_none() {
                    return Err(Unread::Broken);
                }
            }
            _ => return Err(Unread::Broken),
        }
        Ok(())
    }

    #[allow(clippy::unused_self)]
    fn numbered<'a>(&self, bytes: &'a [u8]) -> Result<(u32, Reader<'a>), Unread> {
        let mut reader = Reader::new(bytes);
        let number = u32::from_le_bytes(reader.bytes()?);
        Ok((number, reader))
    }

    fn report(&self, message: &str) {
        let ctx = &self.ctx;
        crate::app::report_error(
            ctx.on_error.as_ref(),
            message,
            ctx,
            "background",
            200,
            "a call of the JavaScript failed",
        );
    }

    /// A value of the handler. A promise in it settles later.
    fn value(&mut self, bytes: &[u8]) -> Result<Value, Unread> {
        let later = &mut self.later;
        Reader::with_later(bytes, &mut |number| {
            let (settle, settled) = oneshot::channel::<Settled>();
            later.insert(number, settle);
            Value::Promise(crate::js::Promise::new(async move {
                match settled.await {
                    Ok(value) => value.map_err(|e| e.to_string()),
                    Err(_) => Err("Bun ended before this was there".into()),
                }
            }))
        })
        .whole()
    }

    /// A value, or the error in its place.
    fn settled(&mut self, bytes: &[u8]) -> Result<Settled, Unread> {
        let (&how, rest) = bytes.split_first().ok_or(Unread::Broken)?;
        let value = self.value(rest)?;
        Ok(match how {
            answered::VALUE => Ok(value),
            answered::THROWN => Err(http_answer(&value)),
            answered::FAILED => Err(failed(&value)),
            _ => return Err(Unread::Broken),
        })
    }

    /// What the handler gave: the answer, and whether its body is to be put together.
    fn answered(&mut self, bytes: &[u8]) -> Result<Result<(Answer, bool)>, Unread> {
        if bytes.first() != Some(&RESPONSE) {
            return Ok(self.settled(bytes)?.map(|data| (Answer::Data(data), false)));
        }
        let mut reader = Reader::new(&bytes[1..]);
        let [bits] = reader.bytes()?;
        let status = u16::from_le_bytes(reader.bytes()?);
        let mut response = Response::new(Body::Empty);
        *response.status_mut() = http::StatusCode::from_u16(status).map_err(|_| Unread::Broken)?;
        let has = |bit| bits & bit != 0;
        let size = if has(response::LENGTH) { Some(u64::from_le_bytes(reader.bytes()?)) } else { None };
        for _ in 0..reader.length()? {
            let (name, value) = (reader.text()?, reader.text()?);
            match crate::response::header(name, value) {
                Ok((name, value)) => response.headers_mut().append(name, value),
                Err(e) => return Ok(Err(e)),
            };
        }
        if has(response::BUFFERED) {
            response.extensions_mut().insert(crate::response::Buffered);
        }
        if has(response::WHOLE) {
            *response.body_mut() = Body::Full(Bytes::copy_from_slice(reader.rest()));
        } else if has(response::STREAM) {
            let (body, pieces) = mpsc::unbounded();
            self.body = Some(body);
            let left = Left { signal: self.signal.clone(), answer: self.ctx.sent.clone(), sent: false };
            let pieces = Pieces { pieces, left };
            *response.body_mut() = match size {
                Some(size) => Body::sized(size, pieces),
                None => Body::stream(pieces),
            };
        }
        Ok(Ok((Answer::Response { response, thrown: has(response::THROWN) }, has(response::SIZED))))
    }

    /// Reads the next piece of the request's body.
    fn pull(&mut self) {
        let (body, read) = match std::mem::replace(&mut self.request, Request::Over) {
            Request::Untouched => (self.ctx.body.lock().ok().and_then(|mut body| body.take()).unwrap_or_default(), 0),
            Request::Open(body, read) => (body, read),
            // It asks for one piece at a time.
            other => {
                self.request = other;
                return;
            }
        };
        self.request = Request::Reading(Box::pin(piece(self.ctx.clone(), body, read)));
    }

    fn ask(&self, number: u32, mut call: Vec<Value>) {
        let (id, ctx, to) = (self.id, self.ctx.clone(), self.to.clone());
        self.work.push(Box::pin(async move {
            let what = if call.is_empty() { String::new() } else { call.remove(0).to_js_string() };
            let given = crate::error::unless_panic("the program", state::ask(ctx, what, call)).await;
            let mut out = Writer(vec![to::REPLY], false);
            out.0.extend_from_slice(&number.to_le_bytes());
            match given {
                Ok(value) => {
                    out.0.push(answered::VALUE);
                    if out.whole(&value).is_err() {
                        out.0.truncate(5);
                        error(
                            &mut out,
                            &crate::other(format!(
                                "{}: the program's answer is no plain data, or too large",
                                super::name(id)
                            )),
                        );
                    }
                }
                Err(e) => error(&mut out, &e),
            }
            to.send(out.0).await;
        }));
    }

    /// `ctx.defer(task)`: the program counts it, waits for it before it stops, and tells of its failure.
    fn defer(&mut self, number: u32) {
        let (done, settled) = oneshot::channel::<Settled>();
        self.later.insert(number, done);
        let ctx = self.ctx.clone();
        let mut begun: BoxFuture<'static, ()> = Box::pin(async move {
            let task =
                async { settled.await.unwrap_or_else(|_| Err(crate::other("Bun ended before this work was done"))) };
            ctx.defer(Box::pin(task)).await;
        });
        if (&mut begun).now_or_never().is_none() {
            // As many run as may (`app.deferMaxTasks`): the answer waits for this one.
            self.held.push(begun);
        }
    }
}

/// An error, as the JavaScript throws it: `{ status, message }` or `{ name, message }`.
fn error(out: &mut Writer, e: &Error) {
    let name = match e {
        Error::Thrown { name, .. } => name,
        Error::Own(own) => own.name(),
        _ => "Error",
    };
    let (how, first) = match e.status() {
        Some(status) => (answered::THROWN, ("status", Value::from(status))),
        None => (answered::FAILED, ("name", Value::str(name))),
    };
    let message = match e {
        Error::Thrown { message, .. } | Error::Http { message, .. } | Error::Other(message) => message.clone(),
        Error::Own(own) => own.message().into(),
        e => e.to_string(),
    };
    let failed = e.failed().map(|failed| ("failed", Value::from(failed)));
    out.0.push(how);
    // Texts and whether it stopped: they cross.
    let _ = out.whole(&Value::object([first, ("message", Value::from(message))].into_iter().chain(failed)));
}

/// The next piece of a request's body as a frame, and what is left of it.
async fn piece(ctx: Arc<Ctx>, mut body: Body, read: usize) -> (Vec<u8>, Rest) {
    let limit = ctx.body_limit();
    let next = match &mut body {
        Body::Empty | Body::Trailers(_) => None,
        Body::Full(bytes) if bytes.is_empty() => None,
        Body::Full(bytes) => Some(Ok(bytes.split_to(bytes.len().min(PIECE)))),
        Body::Stream(chunks) => chunks.next().await,
    };
    let next = match next {
        None => return (vec![to::END], None),
        Some(Ok(bytes)) if limit.is_some_and(|limit| read + bytes.len() > limit) => Err(crate::body::TOO_LARGE.into()),
        Some(next) => next,
    };
    match next {
        Ok(bytes) => {
            let frame = [&[to::CHUNK][..], &bytes].concat();
            (frame, Some((body, read + bytes.len())))
        }
        Err(e) => {
            let mut out = Writer(vec![to::BROKEN], false);
            let why = match crate::body::unread(&e, limit.is_some(), &*ctx.platform) {
                Error::Http { status: 413, .. } => ctx.too_large(),
                why => why,
            };
            error(&mut out, &why);
            (out.0, None)
        }
    }
}
