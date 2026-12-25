//! Realtime channels: the Rust side of `src/channels/<name>.ts`. Same protocol, frames, rooms,
//! presence and problem messages as `@fyrqo/realtime`, over SSE + POST here and over WebSocket
//! when the host upgrades (fyrqo-server does, through [`WsUpgrade`]).
#![forbid(unsafe_code)]

use crate::answers::{data_of, decision, unless_error};
use crate::cache::locked;
use crate::defaults::REALTIME_CLOSE_TIMEOUT;
use crate::error::unless_panic;
use crate::jobs::JobFn;
use crate::js::{Object, Value};
use crate::platform::{Life, background};
use crate::schema::{Issue, validate};
use crate::{BoxFuture, MaybeSend, MaybeSync, Response, Result};
use bytes::Bytes;
use futures_channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use futures_util::future::{Either, pending, poll_fn, ready, select};
use futures_util::{FutureExt, StreamExt};
use inbox::{Inbox, Work};
use outgoing::Outgoing;
use serde_json::Value as Json;
use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

mod check;
mod inbox;
mod limits;
mod outgoing;
mod senders;

pub use limits::Visitor;
pub use senders::{Channels, Room, Sender};

/// The frames that ask whether the other side is there, and answer it. The client sends just this text.
pub const PING: &str = r#"{"t":"ping"}"#;
/// See [`PING`].
pub const PONG: &str = r#"{"t":"pong"}"#;

/// Why a connection that sends faster than its handlers work is closed, or its POST refused.
pub const TOO_MANY: &str = "Too many messages waiting";
/// What the WebSocket of a connection says that the app has closed. The frame before it has the problem.
pub const REFUSED: &str = "Refused";
const CLOSED_EARLY: &str = "Connection closed before upgrade";

/// A channel handler: `(conn, data) -> value` (the value is the reply for RPCs).
pub type ChannelHandler = Arc<dyn Fn(Conn, Value) -> BoxFuture<'static, Result<Value>> + Send + Sync>;

/// Wraps an async handler function.
pub fn handler_fn<F, Fut>(f: F) -> ChannelHandler
where
    F: Fn(Conn, Value) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = Result<Value>> + MaybeSend + 'static,
{
    Arc::new(move |c, v| Box::pin(f(c, v)))
}

/// Runs a handler. One that panics fails alone: the connection and its host serve other messages and visitors.
async fn call(handler: &ChannelHandler, conn: Conn, data: Value) -> Result<Value> {
    unless_panic("the handler", async { handler(conn, data).await }).await
}

pub use crate::spec::{ContractSchemas, RealtimeOptions, Transport};

/// One channel: its handlers by export name, and its contract.
pub struct Channel {
    pub name: String,
    handlers: HashMap<String, ChannelHandler>,
    pub schemas: Option<ContractSchemas>,
    /// `export const before`: run when a connection opens, after the global ones (RFC 0019 §6).
    pub before: Vec<crate::app::BeforeFn>,
    hub: Arc<Hub>,
    /// The `realtime` options of its app.
    options: Option<RealtimeOptions>,
    limits: limits::Limits,
}

impl Channel {
    pub fn new(name: &str) -> Channel {
        Channel {
            name: name.to_string(),
            handlers: HashMap::new(),
            schemas: None,
            before: Vec::new(),
            hub: Arc::new(Hub::default()),
            options: None,
            limits: limits::Limits::default(),
        }
    }
    /// The server stops: ends its connections, each with its `leave`.
    pub(crate) async fn close(&self) {
        self.hub.close().await;
    }
    /// It is a channel of the app with these options.
    pub(crate) fn within(&mut self, options: Option<RealtimeOptions>) {
        self.options = options;
    }
    /// Its rooms and broadcasts reach the channel on the other instances through `ps` (`App::builder().pubsub`).
    pub(crate) fn relay_through(&mut self, ps: Arc<dyn crate::pubsub::PubSub>) {
        self.hub = Hub::relayed(ps, &self.name);
    }
    /// A `before` hook of the channel: it may refuse the connection or add to `ctx.locals`.
    pub fn before(mut self, f: crate::app::BeforeFn) -> Channel {
        self.before.push(f);
        self
    }
    pub fn handler(mut self, name: &str, f: ChannelHandler) -> Channel {
        self.handlers.insert(name.to_string(), f);
        self
    }
    pub fn schemas(mut self, schemas: ContractSchemas) -> Channel {
        self.schemas = Some(schemas);
        self
    }
}

/// Where a hub sends what its own sessions can't receive: other Durable Objects on Cloudflare,
/// one per room (`fyrqo_worker::ChannelsObject`); with `App::builder().pubsub(…)`, the other
/// instances. Frames are JSON text.
pub trait Relay: MaybeSend + MaybeSync {
    /// `conn.to(room).emit(...)` for a room whose members live elsewhere.
    fn room(&self, room: &str, frame: &str);
    /// `conn.broadcast(...)`: every other place the channel has sessions.
    fn all(&self, frame: &str);
    /// The last session closed, over any transport.
    fn empty(&self) {}
    /// Whether `to("conn:<id>")` for a connection this hub doesn't have goes through it too.
    fn conns(&self) -> bool {
        false
    }
}

/// The sessions and rooms of one channel (per process; per Durable Object on Cloudflare).
#[derive(Default)]
pub struct Hub {
    relay: Option<Arc<dyn Relay>>,
    sessions: Mutex<indexmap::IndexMap<String, Arc<Session>>>,
    rooms: Mutex<HashMap<String, Vec<Arc<Session>>>>,
    /// A relayed hub's subscription to the other instances, ended with the hub.
    stop: Mutex<Option<crate::pubsub::Unsubscribe>>,
    /// Whether the log says already that clients are too slow.
    warned: AtomicBool,
    counts: limits::Counts,
}

impl Drop for Hub {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.get_mut().ok().and_then(Option::take) {
            stop();
        }
    }
}

/// A sink for a session's frames: a function (a hibernatable WebSocket's `send`).
#[cfg(not(target_arch = "wasm32"))]
pub type FrameSink = Box<dyn Fn(String) + Send + Sync>;
/// A sink for a session's frames: a function (a hibernatable WebSocket's `send`).
#[cfg(target_arch = "wasm32")]
pub type FrameSink = Box<dyn Fn(String)>;

/// Ends the transport of a session that the app has closed.
#[cfg(not(target_arch = "wasm32"))]
pub type Closer = Box<dyn Fn() + Send + Sync>;
/// Ends the transport of a session that the app has closed.
#[cfg(target_arch = "wasm32")]
pub type Closer = Box<dyn Fn()>;

enum Sink {
    /// Until the transport is there, and how many bytes that is.
    Buffer(Vec<String>, usize),
    /// A queue, and whether what waits in it is counted: for network clients (bounded: [`Session::delivered`]).
    Open(UnboundedSender<String>, bool),
    /// A function, and what ends the transport behind the last frame.
    Func(FrameSink, Closer),
    /// The client has left.
    Nobody,
}

/// Where the errors of a connection's functions go, with the request that opened it: the log, and the app's
/// `handleError` when it has one.
pub(crate) enum Reporter {
    App(JobFn, Arc<crate::Ctx>),
    Log(String),
}

/// Who opens a connection, and what for.
struct Visit<'a> {
    locals: Value,
    url: crate::Url,
    options: Option<&'a RealtimeOptions>,
    sse: bool,
    reporter: Option<Reporter>,
    visitor: Option<Visitor>,
}

/// `join` runs: `leave` waits for the end of that.
const JOINING: u8 = 0;
const OPEN: u8 = 1;
const CLOSED: u8 = 2;

/// One open connection.
pub struct Session {
    id: String,
    channel: Arc<Channel>,
    hub: Arc<Hub>,
    locals: Value,
    url: crate::Url,
    data: Mutex<Value>,
    rooms: Mutex<Vec<String>>,
    sink: Mutex<Sink>,
    outgoing: Outgoing,
    /// How many bytes may wait for the client, and for the handlers (`realtime.maxQueuedBytes`).
    limit: usize,
    /// `JOINING`, `OPEN` or `CLOSED`.
    state: AtomicU8,
    /// Whether it ended because its client did not keep up.
    slow: AtomicBool,
    /// Whether it ended because its server stops.
    dismissed: AtomicBool,
    /// Why the app closed it (`conn.close(error(401))`).
    refusal: Mutex<Option<Json>>,
    inbox: Inbox,
    /// The frame that came last, where one can't wait for another in `inbox`.
    last: Mutex<Option<Life>>,
    /// SSE sessions: the secret their POSTs must carry, sent only to this client in `hello`.
    token: Option<String>,
    /// The platform of the request that opened it, for its handlers. `None` when opened outside a request (a host's own
    /// transport, a woken Durable Object): then that of whoever feeds it.
    platform: Option<Arc<dyn crate::Platform>>,
    reporter: Option<Reporter>,
    /// Whom the channel's limits count it as.
    visitor: Option<Visitor>,
}

/// What a channel handler receives (`conn` in TS).
#[derive(Clone)]
pub struct Conn(Arc<Session>);

impl Conn {
    pub fn id(&self) -> Value {
        Value::str(self.0.id.as_str())
    }
    pub fn data(&self) -> Value {
        self.0.data.lock().map(|d| d.clone()).unwrap_or(Value::Null)
    }
    pub fn locals(&self) -> Value {
        self.0.locals.clone()
    }
    /// `conn.url`: the address the connection was opened with.
    pub fn url_value(&self) -> Value {
        self.0.url.to_value()
    }
    /// `conn.url.searchParams.get(name)`.
    pub fn query(&self, name: &Value) -> Value {
        self.0.url.query(&name.to_js_string()).map_or(Value::Null, Value::str)
    }
    pub fn emit(&self, event: &Value, data: &Value) {
        self.0.send(senders::event(&self.0.channel, event, data));
    }
    pub fn join(&self, room: &Value) {
        self.0.hub.join(&self.0, &room.to_js_string());
    }
    pub fn leave(&self, room: &Value) {
        self.0.hub.leave(&self.0, &room.to_js_string());
    }
    pub fn to(&self, room: &Value) -> Room {
        Room::new(&self.0.channel, &self.0.hub, room)
    }
    /// Ends the connection for good: `conn.close(error(401, 'Signed out'))`. The client is told why, and `leave` runs.
    pub fn close(&self, why: &crate::Error) {
        senders::give(vec![self.0.clone()], &senders::closing(why));
    }
    pub fn broadcast(&self, event: &Value, data: &Value) {
        senders::broadcast(&self.0.channel, &self.0.hub, event, data);
    }
    pub fn presence(&self, room: &Value) -> Value {
        Value::array(
            self.0
                .hub
                .members(&room.to_js_string())
                .iter()
                .map(|s| s.data.lock().map(|d| d.clone()).unwrap_or(Value::Null))
                .collect(),
        )
    }
    pub fn set(&self, data: &Value) {
        if let Ok(mut d) = self.0.data.lock() {
            *d = if matches!(data, Value::Undefined) { Value::Null } else { data.clone() };
        }
    }
}

impl Hub {
    /// An empty hub; `relay` reaches sessions in other places.
    pub fn new(relay: Option<Arc<dyn Relay>>) -> Arc<Hub> {
        let (sessions, rooms, stop, warned, counts) = Default::default();
        Arc::new(Hub { relay, sessions, rooms, stop, warned, counts })
    }
    /// An empty hub of `channel` whose rooms and broadcasts reach its hubs on the other instances through `ps`,
    /// and theirs this one's.
    pub fn relayed(ps: Arc<dyn crate::pubsub::PubSub>, channel: &str) -> Arc<Hub> {
        let me = crate::pubsub::instance_id();
        let topic = format!("{}{channel}", crate::defaults::PUBSUB_CHANNEL_TOPIC);
        let outbox = crate::pubsub::Outbox::new(ps.clone(), topic.clone(), format!("channel {channel}"));
        let hub = Hub::new(Some(Arc::new(crate::pubsub::PubSubRelay { outbox, me: me.clone() })));
        let weak = Arc::downgrade(&hub);
        let stop = ps.subscribe(
            &topic,
            Arc::new(move |text: &str| {
                let Some(m) = crate::pubsub::RelayMessage::decode(text) else { return };
                // Its own: this instance's connections have the frame already.
                if m.i == me {
                    return;
                }
                if let Some(hub) = weak.upgrade() {
                    match &m.r {
                        Some(room) => hub.to_room(room, &m.m),
                        None => hub.to_all(&m.m),
                    }
                }
            }),
        );
        if let Ok(mut s) = hub.stop.lock() {
            *s = Some(stop);
        }
        hub
    }
    /// Sends a frame to this hub's members of `room` (no relay), or ends them, as the frame says.
    pub fn to_room(&self, room: &str, frame: &str) {
        senders::give(self.members(room), frame);
    }
    /// Sends a frame to every session of this hub (no relay).
    pub fn to_all(&self, frame: &str) {
        let all: Vec<Arc<Session>> = self.sessions.lock().map(|s| s.values().cloned().collect()).unwrap_or_default();
        senders::give(all, frame);
    }
    /// A session by id.
    pub fn session(&self, id: &str) -> Option<Arc<Session>> {
        self.sessions.lock().ok().and_then(|all| all.get(id).cloned())
    }
    /// The server stops: ends every session, each with the channel's `leave`.
    pub(crate) async fn close(&self) {
        let all: Vec<Arc<Session>> = self.sessions.lock().map(|s| s.values().cloned().collect()).unwrap_or_default();
        futures_util::future::join_all(all.iter().map(Session::dismiss)).await;
    }
    /// No open sessions.
    pub fn is_empty(&self) -> bool {
        self.sessions.lock().map(|s| s.is_empty()).unwrap_or(true)
    }
    fn join(&self, s: &Arc<Session>, room: &str) {
        let Ok(mut membership) = s.rooms.lock() else { return };
        if s.closed() || room.strip_prefix("conn:").is_some_and(|id| id != s.id) {
            return;
        }
        if let Ok(mut rooms) = self.rooms.lock() {
            let list = rooms.entry(room.to_string()).or_default();
            if !list.iter().any(|x| Arc::ptr_eq(x, s)) {
                list.push(s.clone());
            }
        }
        if !membership.iter().any(|x| x == room) {
            membership.push(room.to_string());
        }
    }
    fn leave(&self, s: &Arc<Session>, room: &str) {
        if let Ok(mut rooms) = self.rooms.lock()
            && let Some(list) = rooms.get_mut(room)
        {
            list.retain(|x| !Arc::ptr_eq(x, s));
            if list.is_empty() {
                rooms.remove(room);
            }
        }
        if let Ok(mut r) = s.rooms.lock() {
            r.retain(|x| x != room);
        }
    }
    fn members(&self, room: &str) -> Vec<Arc<Session>> {
        self.rooms.lock().ok().and_then(|r| r.get(room).cloned()).unwrap_or_default()
    }
}

/// An RFC 9457 problem as a frame value (`{ type, title, status, detail }`).
pub fn problem(status: u16, detail: &str) -> Value {
    problem_json(status, Some(detail), None)
}

fn problem_json(status: u16, detail: Option<&str>, errors: Option<&[Issue]>) -> Value {
    let title = crate::http_rules::status_title(status);
    let mut fields = vec![
        ("type", Value::str("about:blank")),
        ("title", Value::str(title)),
        ("status", Value::Number(f64::from(status))),
    ];
    if let Some(d) = detail {
        fields.push(("detail", Value::str(d)));
    }
    if let Some(errs) = errors {
        fields.push((
            "errors",
            Value::array(
                errs.iter()
                    .map(|i| {
                        Value::object([
                            ("path", Value::str(i.path.as_str())),
                            ("message", Value::str(i.message.as_str())),
                        ])
                    })
                    .collect(),
            ),
        ));
    }
    Value::object(fields)
}

/// An `application/problem+json` response.
pub fn problem_response(status: u16, detail: &str) -> Response {
    refuse(status, Some(detail))
}

fn refuse(status: u16, detail: Option<&str>) -> Response {
    answer_problem(&problem_json(status, detail, None))
}

fn status_of(problem: &Value) -> u16 {
    if let Value::Number(status) = problem.get("status") { status as u16 } else { 500 }
}

/// The answer that is this problem, with its status.
fn answer_problem(problem: &Value) -> Response {
    let status = http::StatusCode::from_u16(status_of(problem)).unwrap_or(http::StatusCode::INTERNAL_SERVER_ERROR);
    if crate::response::null_body_status(status) {
        return crate::response::empty(status.as_u16());
    }
    let mut r = http::Response::new(crate::Body::from(problem.to_json().unwrap_or_default()));
    *r.status_mut() = status;
    r.headers_mut().insert(http::header::CONTENT_TYPE, http::HeaderValue::from_static("application/problem+json"));
    r
}

fn http_parts(e: &crate::Error) -> Option<(u16, String)> {
    match e {
        crate::Error::Http { status, message } => Some((*status, message.clone())),
        _ => None,
    }
}

fn boxed<'a, T>(work: impl Future<Output = T> + MaybeSend + 'a) -> BoxFuture<'a, T> {
    Box::pin(work)
}

impl Session {
    fn send(self: &Arc<Self>, text: String) {
        if self.closed() {
            return;
        }
        // What waits is limited, not one frame: a large one may be all that a room holds.
        let behind = match &mut *locked(&self.sink) {
            Sink::Buffer(frames, waiting) => {
                let behind = *waiting > self.limit;
                if !behind {
                    *waiting += text.len();
                    frames.push(text);
                }
                behind
            }
            Sink::Open(tx, counted) => {
                let behind = self.outgoing.bytes() > self.limit;
                if behind {
                    tx.close_channel();
                } else {
                    self.queue(tx, *counted, text);
                }
                behind
            }
            Sink::Func(f, _) => {
                f(text);
                false
            }
            Sink::Nobody => false,
        };
        if behind {
            self.behind();
        }
    }

    /// The client doesn't keep up: disconnected, not buffered without end. It reconnects.
    fn behind(self: &Arc<Self>) {
        if !self.hub.warned.swap(true, Ordering::Relaxed) {
            eprintln!(
                "[fyrqo] channel {}: a client was disconnected because more than {} bytes waited for it (`realtime.maxQueuedBytes`). This is said once.",
                self.channel.name, self.limit
            );
        }
        self.slow.store(true, Ordering::SeqCst);
        let was = self.detach();
        self.leave_after(was);
    }

    /// `leave` follows in the background, for a connection that `was` open. While `join` runs, it follows that.
    fn leave_after(self: &Arc<Self>, was: u8) {
        if was == OPEN
            && let Some(host) = self.host()
        {
            let s = self.clone();
            background(
                &host,
                Box::pin(async move {
                    s.finish().await;
                    s.leave().await;
                }),
            );
        }
    }

    /// The app closes the connection. It is out of its rooms at once, `frame` (which says why) goes to the client, and
    /// the transport ends behind that. `leave` follows, also when the client can't be told any more.
    fn refuse(self: &Arc<Self>, problem: &Json, frame: &str) {
        let was = {
            let mut sink = locked(&self.sink);
            let was = self.detach();
            if was == CLOSED {
                return;
            }
            *locked(&self.refusal) = Some(problem.clone());
            let text = frame.to_string();
            match &mut *sink {
                // Its transport is not there yet: `attach` tells it.
                Sink::Buffer(frames, _) => frames.push(text),
                Sink::Open(tx, _) => {
                    let _ = tx.unbounded_send(text);
                    // The host sends what waits, and then ends the connection.
                    *sink = Sink::Nobody;
                }
                Sink::Func(f, close) => {
                    f(text);
                    close();
                    *sink = Sink::Nobody;
                }
                Sink::Nobody => {}
            }
            was
        };
        self.leave_after(was);
    }

    /// Whether the app has closed it.
    pub fn refused(&self) -> bool {
        locked(&self.refusal).is_some()
    }

    /// Whether it ended because its client did not keep up.
    pub fn fell_behind(&self) -> bool {
        self.slow.load(Ordering::SeqCst)
    }

    /// Whether it ended because its server stops.
    pub fn dismissed(&self) -> bool {
        self.dismissed.load(Ordering::SeqCst)
    }

    /// Puts a frame on its way to the client.
    fn queue(&self, tx: &UnboundedSender<String>, counted: bool, text: String) {
        if counted {
            self.outgoing.add(text.len());
        }
        let _ = tx.unbounded_send(text);
    }

    fn attach(&self, tx: UnboundedSender<String>, counted: bool) {
        let mut sink = locked(&self.sink);
        if let Sink::Buffer(frames, _) = &mut *sink {
            for text in frames.drain(..) {
                self.queue(&tx, counted, text);
            }
        }
        // It may have ended just before its transport was there: the client is told why, and no more.
        *sink = if self.closed() { Sink::Nobody } else { Sink::Open(tx, counted) };
    }

    /// A frame of `bytes` left the queue for the network: room for more, and for the client's next message.
    pub fn delivered(&self, bytes: usize) {
        self.outgoing.release(bytes);
    }

    /// Sends frames to `f` from now on (the buffered ones first). What waits in a queue is let go.
    pub fn attach_fn(&self, f: FrameSink) {
        self.attach_socket(f, Box::new(|| {}));
    }

    /// [`Session::attach_fn`] for a transport that `close` ends, behind the last frame of a connection that the app
    /// closes.
    pub fn attach_socket(&self, f: FrameSink, close: Closer) {
        let mut sink = locked(&self.sink);
        if let Sink::Buffer(frames, _) = &mut *sink {
            for text in frames.drain(..) {
                f(text);
            }
        }
        if self.closed() {
            close();
            *sink = Sink::Nobody;
        } else {
            *sink = Sink::Func(f, close);
        }
        drop(sink);
        self.outgoing.end();
    }

    /// A session rebuilt from saved state (a Durable Object woken from hibernation): `join`
    /// does not run again.
    pub fn restore(
        channel: &Arc<Channel>,
        hub: &Arc<Hub>,
        id: &str,
        locals: Value,
        url: crate::Url,
        data: Value,
        rooms: &[String],
    ) -> Arc<Session> {
        Session::restore_for(channel, hub, id, locals, url, data, rooms, None)
    }

    /// [`Session::restore`] of a connection that the channel's limits count.
    #[allow(clippy::too_many_arguments)]
    pub fn restore_for(
        channel: &Arc<Channel>,
        hub: &Arc<Hub>,
        id: &str,
        locals: Value,
        url: crate::Url,
        data: Value,
        rooms: &[String],
        visitor: Option<Visitor>,
    ) -> Arc<Session> {
        hub.counts.again(visitor.as_ref());
        let visit = Visit { locals, url, options: channel.options.as_ref(), sse: false, reporter: None, visitor };
        let s = Session::create(channel, hub, id.to_string(), visit, None);
        s.state.store(OPEN, Ordering::SeqCst);
        *locked(&s.data) = data;
        locked(&hub.sessions).insert(s.id.clone(), s.clone());
        for room in rooms {
            hub.join(&s, room);
        }
        s
    }

    fn create(
        channel: &Arc<Channel>,
        hub: &Arc<Hub>,
        id: String,
        visit: Visit<'_>,
        token: Option<String>,
    ) -> Arc<Session> {
        let limit = max_queued_bytes(visit.options);
        Arc::new(Session {
            id,
            channel: channel.clone(),
            hub: hub.clone(),
            locals: visit.locals,
            url: visit.url,
            data: Mutex::new(Value::Null),
            rooms: Mutex::new(Vec::new()),
            sink: Mutex::new(Sink::Buffer(Vec::new(), 0)),
            outgoing: Outgoing::new(limit / 2),
            limit,
            state: AtomicU8::new(JOINING),
            slow: AtomicBool::new(false),
            dismissed: AtomicBool::new(false),
            refusal: Mutex::default(),
            inbox: Inbox::new(limit),
            last: Mutex::default(),
            token,
            platform: crate::platform::running(),
            reporter: visit.reporter,
            visitor: visit.visitor,
        })
    }

    fn closed(&self) -> bool {
        self.state.load(Ordering::SeqCst) == CLOSED
    }

    /// Whether it goes on: neither side has ended it.
    pub fn is_open(&self) -> bool {
        !self.closed()
    }

    /// What its work goes on with when no request waits for it.
    fn host(&self) -> Option<Arc<dyn crate::Platform>> {
        self.platform.clone().or_else(crate::platform::current)
    }

    /// Logs an unexpected error of the channel's function `name`, and tells the app.
    fn report(&self, error: &crate::Error, name: &str) {
        let place = format!("channel {} {name}", self.channel.name);
        let text = error.to_string();
        let request = match &self.reporter {
            Some(Reporter::App(hook, ctx)) => {
                return crate::app::report_error(Some(hook), &text, ctx, "channel", 500, &place);
            }
            Some(Reporter::Log(request)) => Some(request),
            None => None,
        };
        // The line of `report_error`, for a connection that keeps no request.
        if let Some(host) = self.host().filter(|host| host.json_log()) {
            let mut entry =
                vec![("at", Value::from(crate::js::iso_string(host.now_ms()))), ("what", Value::from(place))];
            entry.extend(request.map(|id| ("requestId", Value::str(id.as_str()))));
            entry.extend([("where", Value::str("channel")), ("status", Value::from(500_u16))]);
            entry.extend([("name", Value::str("Error")), ("message", Value::from(text))]);
            eprintln!("{}", Value::object([("error", Value::object(entry))]).to_json().unwrap_or_default());
        } else {
            let of = request.map_or_else(|| self.id.clone(), |id| format!("request {id}"));
            eprintln!("[fyrqo] {place} ({of}): {}", crate::log::one_line(&text));
        }
    }

    /// Runs one of the channel's handlers. A frame may come with another request (a POST) or from the host's own task:
    /// the handler sees the platform of the connection all the same.
    async fn run(self: &Arc<Self>, handler: &ChannelHandler, data: Value) -> Result<Value> {
        self.on_platform(call(handler, Conn(self.clone()), data)).await
    }
    /// `work` on the platform of the request that opened this connection.
    async fn on_platform<T>(&self, work: impl Future<Output = T>) -> T {
        let work = std::pin::pin!(work);
        match &self.platform {
            Some(platform) => crate::platform::scope(platform.clone(), work).await,
            None => work.await,
        }
    }

    pub fn id(&self) -> &str {
        &self.id
    }
    /// The channel's name.
    pub fn channel_name(&self) -> &str {
        &self.channel.name
    }
    /// `conn.data`.
    pub fn data(&self) -> Value {
        self.data.lock().map(|d| d.clone()).unwrap_or(Value::Null)
    }
    /// Whom the channel's limits count it as.
    pub fn visitor(&self) -> Option<&Visitor> {
        self.visitor.as_ref()
    }
    /// `ctx.locals` of the request that opened it.
    pub fn locals(&self) -> &Value {
        &self.locals
    }
    pub fn url(&self) -> &crate::Url {
        &self.url
    }
    /// The rooms it is in (`conn:<id>` first).
    pub fn rooms(&self) -> Vec<String> {
        self.rooms.lock().map(|r| r.clone()).unwrap_or_default()
    }

    /// Sends an error frame (`id`: the RPC it answers).
    pub fn fail(self: &Arc<Self>, problem: Value, id: Option<f64>) {
        let mut fields = vec![("t", Value::str("error"))];
        if let Some(id) = id {
            fields.push(("id", Value::Number(id)));
        }
        fields.push(("problem", problem));
        self.send(Value::object(fields).to_json().unwrap_or_default());
    }

    /// The platform of a frame that comes in a request of its own, whose I/O no other frame can wait for. The frames of
    /// a Durable Object all come on the platform the session was opened on, or restored by the object itself.
    fn alone(&self) -> Option<Arc<dyn crate::Platform>> {
        let platform = crate::platform::current().filter(|p| p.io_per_request())?;
        let opened = self.platform.as_ref()?;
        (!std::ptr::addr_eq(Arc::as_ptr(opened), Arc::as_ptr(&platform))).then_some(platform)
    }

    /// Handles one client frame, after those that came before it: its place is taken when this is first polled. What it
    /// waits for is the work on all that wait, which goes on while anyone waits for it.
    pub async fn receive(self: &Arc<Self>, text: &str, max: usize) {
        self.place(text, max, self.alone()).0.await;
    }

    /// The same, for a host that reads on: its place is taken now, and a handler that takes longer goes on in the
    /// background.
    pub fn accept(self: &Arc<Self>, text: &str, max: usize) {
        let alone = self.alone();
        let host = alone.clone().or_else(|| self.host());
        let (mut work, new) = self.place(text, max, alone);
        // Most are done at once.
        if new
            && (&mut work).now_or_never().is_none()
            && let Some(host) = host
        {
            background(&host, Box::pin(work));
        }
    }

    /// The work that handles a frame, and whether it is new, so that nobody does it yet. A ping is answered at once,
    /// also while a handler works: the client takes no answer for a connection that died.
    fn place(
        self: &Arc<Self>,
        text: &str,
        max: usize,
        alone: Option<Arc<dyn crate::Platform>>,
    ) -> (Either<Work, BoxFuture<'static, ()>>, bool) {
        if text == PING {
            self.send(PONG.to_string());
            return (Either::Right(boxed(ready(()))), false);
        }
        if self.limited(text, max) {
            return (Either::Right(boxed(ready(()))), false);
        }
        let s = self.clone();
        let Some(platform) = alone else {
            let (work, new) = self.inbox.push(text, max, || Box::pin(async move { s.handle_all().await }));
            return (Either::Left(work), new);
        };
        // Each looks whether the one before it is done, or its request was ended.
        let mine = Life::new(Some(&*platform));
        let before = locked(&self.last).replace(mine.clone());
        let text = text.to_string();
        let work = Box::pin(async move {
            let mut work = std::pin::pin!(async {
                if let Some(before) = before {
                    before.over(&*platform).await;
                }
                s.handle(&text, max).await;
            });
            if mine.keep(Some(platform.clone()), work.as_mut()).await.is_none() {
                // It was silent for so long that the next one went ahead. It still counts.
                work.await;
            }
        });
        (Either::Right(work), true)
    }

    /// Counts a message against the channel's `rateLimit`. One too many is answered here: it takes no place among those
    /// that wait, and only the `id` of a call is read from it.
    fn limited(self: &Arc<Self>, text: &str, max: usize) -> bool {
        let Some(visitor) = self.visitor.as_ref().and_then(|v| v.messages.as_deref()) else { return false };
        if self.closed() {
            return false;
        }
        let now_ms = self.host().map_or(0.0, |host| host.now_ms());
        let Some(problem) = self.hub.counts.message(&self.channel, visitor, now_ms) else { return false };
        let id = if text.len() > max { None } else { Frame::read(text).and_then(|frame| frame.id) };
        self.fail(problem, id);
        true
    }

    /// Whether these may wait for the handler that runs. A message on its own always may.
    pub fn takes(&self, texts: &[&str]) -> bool {
        self.inbox.takes(texts)
    }

    /// Whether more waits than may. A host that reads a connection then waits with the next message
    /// ([`Session::room`]), so that the client waits too.
    pub fn is_full(&self) -> bool {
        self.inbox.full()
    }

    /// Resolves when the host may read the next message (one task waits for that at a time).
    pub fn room(&self) -> impl Future<Output = ()> + use<'_> {
        std::future::poll_fn(|cx| self.inbox.poll_room(cx))
    }

    /// Resolves when all that came is handled.
    pub async fn settled(&self) {
        while let Some((work, _)) = self.inbox.work() {
            work.await;
        }
    }

    async fn handle_all(self: &Arc<Self>) {
        let next = || poll_fn(|cx| self.inbox.poll_next(|| self.outgoing.poll_room(cx)));
        while let Some((text, max)) = next().await {
            self.handle(&text, max).await;
        }
    }

    async fn handle(self: &Arc<Self>, text: &str, max: usize) {
        if self.closed() {
            return;
        }
        if text.len() > max {
            return self.fail(problem_json(413, Some("Message too large"), None), None);
        }
        let Some(Frame { name, id, data }) = Frame::read(text) else {
            return self.fail(problem_json(400, Some("Invalid message"), None), None);
        };
        let Some(name) = name else { return self.send(PONG.to_string()) };
        let rpc = id.is_some();
        let schemas = self.channel.schemas.as_ref();
        let known = schemas.is_none_or(|s| if rpc { s.rpc.contains_key(&name) } else { s.client.contains_key(&name) });
        let reserved = name == "join" || name == "leave" || name == "contract";
        let handler = if reserved { None } else { self.channel.handlers.get(&name).cloned() };
        let Some(handler) = handler.filter(|_| known) else {
            let what = if rpc { "call" } else { "event" };
            return self.fail(problem_json(404, Some(&format!("Unknown {what} \"{name}\"")), None), id);
        };
        let mut data = data.map_or(Value::Undefined, Value::from);
        let of = schemas.map(|s| if rpc { (&s.rpc, &s.rpc_optional) } else { (&s.client, &s.client_optional) });
        if let Some((schema, optional)) = of.and_then(|(all, optional)| Some((all.get(&name)?, optional))) {
            if matches!(data, Value::Undefined) && optional.as_ref().is_some_and(|o| o.contains(&name)) {
                data = schema.get("default").cloned().map_or(Value::Undefined, Value::from);
            } else {
                // Data that was left out is `null` for a schema that asks for some.
                if matches!(data, Value::Undefined) {
                    data = Value::Null;
                }
                let (v, issues) = validate(schema, &data, "", false);
                if !issues.is_empty() {
                    return self.fail(problem_json(400, Some("Invalid message"), Some(&issues)), id);
                }
                data = v;
            }
        }
        // A call's result is data: an answer in its place fails it. An event has no result to look at.
        let out = self.run(&handler, data).await.and_then(unless_error);
        match if rpc { out.and_then(data_of) } else { out } {
            Ok(out) => {
                if let Some(id) = id {
                    if let Some((detail, issues)) = check::reply(&self.channel, &name, &out) {
                        return self.fail(problem_json(500, Some(&detail), Some(&issues)), Some(id));
                    }
                    let d = if matches!(out, Value::Undefined) { Value::Null } else { out };
                    self.send(
                        Value::object([("t", Value::str("rpc")), ("id", Value::Number(id)), ("d", d)])
                            .to_json()
                            .unwrap_or_default(),
                    );
                }
            }
            Err(e) => match http_parts(&e) {
                Some((status, message)) => self.fail(problem_json(status, Some(&message), None), id),
                None => {
                    self.report(&e, &name);
                    self.fail(problem_json(500, None, None), id);
                }
            },
        }
    }

    /// Resolves when what waits is handled, or when one handler takes too long for the others.
    async fn finish(&self) {
        let host = self.host();
        let late = || host.as_ref().map_or_else(|| boxed(pending()), |h| h.sleep(REALTIME_CLOSE_TIMEOUT));
        // Frames that came with requests of their own are handled there.
        let last = locked(&self.last).clone();
        if let (Some(last), Some(host)) = (last, &host) {
            select(std::pin::pin!(last.over(&**host)), late()).await;
        }
        let mut before = usize::MAX;
        while let Some((work, waiting)) = self.inbox.work().filter(|(_, waiting)| *waiting < before) {
            before = waiting;
            select(work, late()).await;
        }
        if let Some((work, waiting)) = self.inbox.give_up() {
            if waiting > 0 {
                eprintln!(
                    "[fyrqo] channel {}: {waiting} messages of a client that left were let go: the one before them takes more than {REALTIME_CLOSE_TIMEOUT} ms.",
                    self.channel.name
                );
            }
            // The handler goes on without anyone.
            if let Some(host) = &host {
                background(host, Box::pin(work));
            }
        }
    }

    /// The client has left. What it sent before that is handled first. A handler that takes too long holds nobody up,
    /// and what waits behind it is let go.
    pub async fn left(self: &Arc<Self>) {
        *locked(&self.sink) = Sink::Nobody;
        self.outgoing.end();
        self.finish().await;
        if self.detach() == OPEN {
            self.leave().await;
        }
    }

    /// Ends it at once: what waits is let go. It is out of every room when `leave` runs, so that sees the presence
    /// without it, and a handler that works has finished.
    pub async fn close(self: &Arc<Self>) {
        if self.detach() == OPEN {
            self.finish().await;
            self.leave().await;
        }
    }

    /// The server stops: what has come is handled, then the connection ends, and the client opens a new one to a server
    /// that goes on.
    async fn dismiss(self: &Arc<Self>) {
        self.finish().await;
        self.dismissed.store(true, Ordering::SeqCst);
        // While `join` runs, `leave` follows that.
        if self.detach() == OPEN {
            // The host sends what waits, and then ends the connection.
            *locked(&self.sink) = Sink::Nobody;
            self.leave().await;
        }
    }

    /// Runs the channel's `join`. Nobody reaches a visitor who leaves meanwhile, and `join` goes on, for it may have told
    /// the app of them already.
    async fn join(self: &Arc<Self>) -> Result<()> {
        let Some(join) = self.channel.handlers.get("join").cloned() else { return Ok(()) };
        let asked = async { decision(call(&join, Conn(self.clone()), Value::Undefined).await?).await };
        let asked = std::pin::pin!(self.on_platform(asked));
        let gone = self.host().map_or_else(|| boxed(pending()), |host| host.gone());
        let answer = match select(asked, gone).await {
            Either::Left((answer, _)) => answer,
            Either::Right(((), asked)) => {
                self.detach();
                asked.await
            }
        };
        answer.map(drop)
    }

    /// `join`, then whether it is open: the answer that refuses it goes into `refused`.
    async fn begin(self: Arc<Self>, refused: Arc<Mutex<Option<Response>>>) {
        let answer = match self.join().await {
            Ok(()) if self.state.compare_exchange(JOINING, OPEN, Ordering::SeqCst, Ordering::SeqCst).is_ok() => return,
            // It was let in, and ended meanwhile.
            Ok(()) => {
                self.leave().await;
                // Closed by the app, it is refused as by an error of `join`.
                match locked(&self.refusal).take().map(Value::from) {
                    None => problem_response(503, CLOSED_EARLY),
                    Some(problem) => match crate::error(status_of(&problem), "").answerable() {
                        crate::Error::Http { .. } => answer_problem(&problem),
                        wrong => self.refusal(wrong),
                    },
                }
            }
            Err(e) => {
                self.detach();
                self.refusal(e)
            }
        };
        *locked(&refused) = Some(answer);
    }

    /// The answer to a connection that `join` did not let in.
    fn refusal(&self, e: crate::Error) -> Response {
        let e = e.answerable();
        if let crate::Error::Response(answer) = e {
            return answer;
        }
        if let Some((status, detail)) = http_parts(&e) {
            return refuse(status, Some(&detail));
        }
        self.report(&e, "join");
        refuse(500, None)
    }

    /// Runs the channel's `leave`.
    async fn leave(self: &Arc<Self>) {
        if let Some(leave) = self.channel.handlers.get("leave").cloned()
            && let Err(e) = self.run(&leave, Value::Undefined).await.and_then(unless_error)
        {
            self.report(&e, "leave");
        }
    }

    /// Takes it out of the hub, without its `leave`. Gives what it was.
    fn detach(self: &Arc<Self>) -> u8 {
        let was = self.state.swap(CLOSED, Ordering::SeqCst);
        if was == CLOSED {
            return was;
        }
        self.inbox.clear();
        self.outgoing.end();
        let hub = self.hub.clone();
        if let Ok(mut s) = hub.sessions.lock() {
            s.shift_remove(&self.id);
        }
        hub.counts.ended(self.visitor.as_ref());
        let rooms: Vec<String> = self.rooms.lock().map(|r| r.clone()).unwrap_or_default();
        for room in rooms {
            hub.leave(self, &room);
        }
        if let Some(relay) = &hub.relay
            && hub.is_empty()
        {
            relay.empty();
        }
        was
    }
}

/// What a client sent.
struct Frame {
    /// The event or the call. `None`: a ping.
    name: Option<String>,
    /// A call's.
    id: Option<f64>,
    data: Option<Json>,
}

impl Frame {
    /// `None` when it is no frame.
    fn read(text: &str) -> Option<Frame> {
        let Ok(Json::Object(mut f)) = serde_json::from_str::<Json>(text) else { return None };
        let text = |f: &serde_json::Map<String, Json>, key| f.get(key).and_then(Json::as_str).map(str::to_string);
        let (name, id) = match f.get("t").and_then(Json::as_str)? {
            "ping" => (None, None),
            "emit" => (Some(text(&f, "e")?), None),
            "rpc" => {
                let id = f.get("id").and_then(Json::as_f64).filter(|id| id.fract() == 0.0)?;
                (Some(text(&f, "m")?), Some(id))
            }
            _ => return None,
        };
        Some(Frame { name, id, data: f.remove("d") })
    }
}

/// A version 4 UUID (as `crypto.randomUUID()` on the TS runtime), or `None` without a CSPRNG.
fn uuid_v4() -> Option<String> {
    let mut b = [0u8; 16];
    if !crate::random::fill(&mut b) {
        return None;
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Some(format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..]))
}

/// Opens a session without HTTP (an in-process transport, e.g. Tauri IPC): runs `join`, then
/// gives the session (feed it with `receive`, end it with `close`) and its outgoing frames.
pub async fn connect(
    channel: &Arc<Channel>,
    url: crate::Url,
    locals: Value,
    now_ms: f64,
) -> std::result::Result<(Arc<Session>, UnboundedReceiver<String>), Response> {
    let s = open_in(channel, &channel.hub, locals, url, now_ms).await?;
    let (tx, rx) = unbounded();
    // In process: nothing slow in between, so no limit.
    s.attach(tx, false);
    Ok((s, rx))
}

/// Whether the app's options offer a transport (`"websocket"`, `"sse"`, `"webtransport"`).
pub fn offers(options: Option<&RealtimeOptions>, transport: &str) -> bool {
    options.and_then(|o| o.transports.as_ref()).map_or_else(
        || crate::defaults::REALTIME_TRANSPORTS.contains(&transport),
        |t| t.iter().any(|t| t.as_str() == transport),
    )
}

/// How often (ms) an SSE stream shows that it is there, for a channel's app options (or the default).
fn heartbeat(options: Option<&RealtimeOptions>) -> u64 {
    options.and_then(|o| o.heartbeat).unwrap_or(crate::defaults::REALTIME_HEARTBEAT)
}

/// How many bytes of frames may wait for one client, for a channel's app options (or the default).
pub fn max_queued_bytes(options: Option<&RealtimeOptions>) -> usize {
    let bytes = options.and_then(|o| o.max_queued_bytes).unwrap_or(crate::defaults::REALTIME_MAX_QUEUED_BYTES);
    usize::try_from(bytes).unwrap_or(usize::MAX)
}

/// The message size limit for a channel's app options (or the default).
pub fn max_message_bytes(options: Option<&RealtimeOptions>) -> usize {
    let bytes = options.and_then(|o| o.max_message_bytes).unwrap_or(crate::defaults::REALTIME_MAX_MESSAGE_BYTES);
    usize::try_from(bytes).unwrap_or(usize::MAX)
}

/// Opens a session in `hub` and runs `join`; an HTTP error refuses the connection with a
/// problem response.
pub async fn open_in(
    channel: &Arc<Channel>,
    hub: &Arc<Hub>,
    locals: Value,
    url: crate::Url,
    _now_ms: f64,
) -> std::result::Result<Arc<Session>, Response> {
    open_with(channel, hub, locals, url, None, false).await
}

/// How a connection begins, until it is open or refused.
struct Opening(Arc<Session>, Option<Work>);

impl Drop for Opening {
    /// The host drops the request with its visitor. `join` goes on without them, and `leave` follows.
    fn drop(&mut self) {
        let Some(work) = self.1.take() else { return };
        self.0.detach();
        if let Some(host) = self.0.host() {
            background(&host, Box::pin(work));
        }
    }
}

/// [`open_in`] with queue settings; `sse`: the session gets a token for its POSTs, sent in its `hello` frame. Ids and
/// tokens come from a CSPRNG (without one, the connection is refused).
pub async fn open_with(
    channel: &Arc<Channel>,
    hub: &Arc<Hub>,
    locals: Value,
    url: crate::Url,
    options: Option<&RealtimeOptions>,
    sse: bool,
) -> std::result::Result<Arc<Session>, Response> {
    open_for(channel, hub, locals, url, options, sse, None).await
}

/// [`open_with`] for a visitor whom the channel's limits count (`Channel::visitor`).
pub async fn open_for(
    channel: &Arc<Channel>,
    hub: &Arc<Hub>,
    locals: Value,
    url: crate::Url,
    options: Option<&RealtimeOptions>,
    sse: bool,
    visitor: Option<Visitor>,
) -> std::result::Result<Arc<Session>, Response> {
    admit(channel, hub, Visit { locals, url, options, sse, reporter: None, visitor }).await
}

async fn admit(
    channel: &Arc<Channel>,
    hub: &Arc<Hub>,
    visit: Visit<'_>,
) -> std::result::Result<Arc<Session>, Response> {
    let (sse, heartbeat) = (visit.sse, heartbeat(visit.options));
    let token = if sse {
        crate::random::hex(usize::try_from(crate::defaults::CHANNEL_TOKEN_BYTES).unwrap_or(32))
    } else {
        None
    };
    let (Some(id), true) = (uuid_v4(), token.is_some() || !sse) else {
        eprintln!("[fyrqo] channel {}: no secure random source", channel.name);
        return Err(problem_response(500, "No secure random source"));
    };
    hub.counts.open(channel, visit.visitor.as_ref())?;
    let s = Session::create(channel, hub, id.clone(), visit, token);
    locked(&hub.sessions).insert(id.clone(), s.clone());
    hub.join(&s, &format!("conn:{id}"));
    // A URL room selects a shard. Only the channel handler can grant membership.
    let mut hello = vec![("t", Value::str("hello")), ("id", Value::str(id.as_str()))];
    if let Some(token) = &s.token {
        hello.push(("token", Value::str(token.as_str())));
        hello.push(("heartbeat", Value::from(heartbeat)));
    }
    s.send(Value::object(hello).to_json().unwrap_or_default());
    let refused = Arc::new(Mutex::new(None));
    let begins: Work = boxed(s.clone().begin(refused.clone())).shared();
    // Where a request's work ends with the request, the host has to know of it from the start.
    if let Some(host) = s.host().filter(|host| host.io_per_request()) {
        background(&host, Box::pin(begins.clone()));
    }
    let mut opening = Opening(s.clone(), Some(begins.clone()));
    begins.await;
    opening.1 = None;
    let refused = locked(&refused).take();
    refused.map_or(Ok(s), Err)
}

#[cfg(not(target_arch = "wasm32"))]
/// Put on a 101 response for the host to finish the WebSocket handshake (fyrqo-server).
#[derive(Clone)]
pub struct WsUpgrade(pub Arc<WsSession>);

/// A host inserts this request extension only for an accepted WebTransport stream.
/// A request header alone cannot switch transports.
#[cfg(not(target_arch = "wasm32"))]
#[derive(Clone)]
pub struct WebTransport;

/// A channel opened over WebTransport.
#[cfg(not(target_arch = "wasm32"))]
#[derive(Clone)]
pub struct WebTransportUpgrade {
    pub stream: Arc<WsSession>,
}

/// A stream-bound session: feed it messages, send what `outgoing` yields, `close` at the end. Dropping it closes the
/// session too: no host serves the one of a visitor who left first, or of an answer that the app replaced.
pub struct WsSession {
    pub session: Arc<Session>,
    pub outgoing: Mutex<Option<UnboundedReceiver<String>>>,
    pub max_bytes: usize,
    _cleanup: CloseOnDrop,
}

struct CloseOnDrop {
    session: Arc<Session>,
    platform: Arc<dyn crate::Platform>,
}

impl Drop for CloseOnDrop {
    fn drop(&mut self) {
        let s = self.session.clone();
        self.platform.wait_until(Box::pin(async move { s.left().await }));
    }
}

/// Serves `/_fyrqo/ch/<name>`: a WebSocket upgrade, an SSE stream, or a POSTed frame.
pub async fn serve(
    channel: &Arc<Channel>,
    ctx: &crate::Ctx,
    options: Option<&RealtimeOptions>,
    can_upgrade: bool,
) -> Response {
    serve_in(channel, &channel.hub, ctx, options, can_upgrade).await
}

/// [`serve`] for an app, whose `handleError` (`on_error`) hears of what goes wrong in the channel's functions.
pub(crate) async fn serve_app(
    channel: &Arc<Channel>,
    ctx: &Arc<crate::Ctx>,
    options: Option<&RealtimeOptions>,
    can_upgrade: bool,
    on_error: Option<&JobFn>,
) -> Response {
    let reporter = || match on_error {
        Some(hook) => Reporter::App(hook.clone(), ctx.clone()),
        None => Reporter::Log(ctx.request_id().to_string()),
    };
    answer(channel, &channel.hub, ctx, options, can_upgrade, || Some(reporter())).await
}

/// [`serve`] with the sessions in `hub` (a Durable Object's own).
pub async fn serve_in(
    channel: &Arc<Channel>,
    hub: &Arc<Hub>,
    ctx: &crate::Ctx,
    options: Option<&RealtimeOptions>,
    can_upgrade: bool,
) -> Response {
    answer(channel, hub, ctx, options, can_upgrade, || None).await
}

/// Frames for an SSE session, from the client that opened it: the session's id is no secret
/// (handlers may share `conn.id`), its token is (only that client got it, in `hello`).
async fn posted(hub: &Hub, ctx: &crate::Ctx, options: Option<&RealtimeOptions>, max: usize) -> Response {
    if !offers(options, "sse") {
        return problem_response(400, "SSE is not offered");
    }
    let sid = ctx.url.query("sid").unwrap_or_default();
    let sent = ctx.header(crate::defaults::CHANNEL_TOKEN_HEADER).unwrap_or_default();
    let Some(s) = hub.session(&sid).filter(|s| s.token.as_deref().is_some_and(|t| crate::random::same_secret(sent, t)))
    else {
        return problem_response(404, "Unknown session");
    };
    let text = match ctx.text().await {
        Ok(text) => text,
        Err(e) => {
            let (status, detail) = http_parts(&e).unwrap_or((400, String::new()));
            return refuse(status, Some(&*detail).filter(|detail| !detail.is_empty()));
        }
    };
    let lines: Vec<&str> = text.split('\n').filter(|l| !l.trim().is_empty()).collect();
    if !s.takes(&lines) {
        return problem_response(429, TOO_MANY);
    }
    for line in lines {
        s.accept(line, max);
    }
    let mut r = http::Response::new(crate::Body::Empty);
    *r.status_mut() = http::StatusCode::NO_CONTENT;
    r
}

async fn answer(
    channel: &Arc<Channel>,
    hub: &Arc<Hub>,
    ctx: &crate::Ctx,
    options: Option<&RealtimeOptions>,
    can_upgrade: bool,
    reporter: impl Fn() -> Option<Reporter>,
) -> Response {
    let max = max_message_bytes(options);
    let method = ctx.method.clone();
    if method == http::Method::POST {
        return posted(hub, ctx, options, max).await;
    }
    if method != http::Method::GET {
        let mut r = crate::response::text("Method Not Allowed", 405);
        r.headers_mut().insert(http::header::ALLOW, http::HeaderValue::from_static("GET, POST"));
        return r;
    }
    let visit = |sse| {
        let locals = ctx.locals.lock().map(|l| l.clone()).unwrap_or_else(|_| Object::new());
        let (url, reporter, visitor) = (ctx.url.clone(), reporter(), channel.visitor(ctx));
        Visit { locals: Value::Object(Arc::new(locals)), url, options, sse, reporter, visitor }
    };
    let wants_ws = ctx.header("upgrade").is_some_and(|u| u.eq_ignore_ascii_case("websocket"));
    #[cfg(not(target_arch = "wasm32"))]
    let webtransport = ctx.extensions.lock().is_ok_and(|e| e.get::<WebTransport>().is_some());
    #[cfg(target_arch = "wasm32")]
    let webtransport = false;
    if wants_ws || webtransport {
        if webtransport && !offers(options, "webtransport") {
            return problem_response(400, "WebTransport is not offered");
        }
        if !webtransport && !offers(options, "websocket") {
            return problem_response(400, "WebSocket is not offered");
        }
        // The host finishes the handshake through a response extension, which must be `Send`:
        // native hosts only (Workers get WebSockets through fyrqo-worker).
        #[cfg(not(target_arch = "wasm32"))]
        if can_upgrade || webtransport {
            let s = match admit(channel, hub, visit(false)).await {
                Ok(s) => s,
                Err(r) => return r,
            };
            let (tx, rx) = unbounded();
            // The host reports each frame it sends (`Session::delivered`).
            s.attach(tx, true);
            let mut r = http::Response::new(crate::Body::Empty);
            let cleanup = CloseOnDrop { session: s.clone(), platform: ctx.platform.clone() };
            let outgoing = Mutex::new(Some(rx));
            let stream = Arc::new(WsSession { session: s, outgoing, max_bytes: max, _cleanup: cleanup });
            if webtransport {
                *r.status_mut() = http::StatusCode::NO_CONTENT;
                r.extensions_mut().insert(WebTransportUpgrade { stream });
            } else {
                *r.status_mut() = http::StatusCode::SWITCHING_PROTOCOLS;
                r.extensions_mut().insert(WsUpgrade(stream));
            }
            return r;
        }
        let _ = can_upgrade;
        return problem_response(426, "This host cannot upgrade to WebSocket; use SSE");
    }
    if !offers(options, "sse") {
        return problem_response(400, "SSE is not offered");
    }
    let s = match admit(channel, hub, visit(true)).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    let (tx, rx) = unbounded();
    s.attach(tx, true);
    let platform = ctx.platform.clone();
    let session = s.clone();
    let guard = CloseOnDrop { session: s, platform: platform.clone() };
    // Frames leave the queue as the body is read; when it ends (the session closed, or the client
    // fell too far behind), so does the response.
    let frames = rx
        .map(move |t| {
            session.delivered(t.len());
            Some(Ok::<Bytes, crate::body::BoxError>(Bytes::from(format!("data: {t}\n\n"))))
        })
        .chain(futures_util::stream::once(async { None }));
    let heartbeat = heartbeat(options);
    let beats = futures_util::stream::unfold(platform, move |p| async move {
        p.sleep(heartbeat).await;
        Some((Some(Ok::<Bytes, crate::body::BoxError>(Bytes::from_static(b": ping\n\n"))), p))
    });
    let stream = futures_util::stream::select(frames, beats)
        .take_while(|x| std::future::ready(x.is_some()))
        .filter_map(std::future::ready)
        .map(move |x| {
            let _keep = &guard;
            x
        });
    let mut r = http::Response::new(crate::Body::stream(stream));
    let h = r.headers_mut();
    h.insert(http::header::CONTENT_TYPE, http::HeaderValue::from_static("text/event-stream"));
    h.insert(http::header::CACHE_CONTROL, http::HeaderValue::from_static("no-cache"));
    h.insert("x-accel-buffering", http::HeaderValue::from_static("no"));
    r
}

#[allow(dead_code)]
fn _assert_send_sync()
where
    Conn: MaybeSend + MaybeSync,
{
}
