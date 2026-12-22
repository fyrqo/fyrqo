//! Channels on Durable Objects (RFC 0003 §6), the Rust side of `@fyrqo/realtime/cloudflare`:
//! one object per room (its name `JSON.stringify([channel, room])`), WebSocket hibernation, and
//! each connection's state as a socket attachment so a woken object rebuilds its hub. `to(room)`
//! reaches that room's object; `broadcast` goes through the channel's own object (room `""`),
//! which keeps the list of room objects in storage.

use crate::{Build, WorkerPlatform, app_for};
use fyrqo::realtime::{self, Channel, Hub, Relay, Session};
use fyrqo::{App, AppBuilder, BoxFuture, Platform, Value};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use std::time::Duration;

/// `ctx.locals` of the request that opened a channel (the fetch Worker ran the hooks).
pub const LOCALS_HEADER: &str = fyrqo::defaults::CHANNEL_LOCALS_HEADER;

/// JSON with every character outside printable ASCII written as a `\uXXXX` escape (UTF-16, as
/// JSON spells it), so it fits in a header; `asciiJson` in TS. Outside strings JSON has no such
/// characters, so the result parses to the same value.
pub fn ascii_json(json: &str) -> String {
    let mut out = String::with_capacity(json.len());
    for c in json.chars() {
        if (' '..='~').contains(&c) {
            out.push(c);
        } else {
            for unit in c.encode_utf16(&mut [0; 2]) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    out
}

/// Cloudflare's limit for one WebSocket's attachment.
pub const ATTACHMENT_MAX_BYTES: usize = 16 * 1024;
/// Messages between room objects.
const INTERNAL_URL: &str = "https://fyrqo.internal/_fyrqo/channels";

/// The object serving a channel's room.
pub fn room_object_name(channel: &str, room: &str) -> String {
    serde_json::to_string(&[channel, room]).unwrap_or_default()
}

#[derive(Serialize, Deserialize)]
struct Attachment {
    id: String,
    channel: String,
    room: String,
    rooms: Vec<String>,
    data: serde_json::Value,
    locals: serde_json::Value,
    url: String,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "kebab-case")]
enum Internal {
    Room { channel: String, room: String, frame: serde_json::Value },
    All { channel: String, from: String, frame: serde_json::Value },
    LocalAll { channel: String, frame: serde_json::Value },
    Register { channel: String, room: String },
    Unregister { channel: String, room: String },
}

fn frame_value(text: &str) -> serde_json::Value {
    serde_json::from_str(text).unwrap_or(serde_json::Value::Null)
}

/// Posts a message to another room object of the channel (in the background).
fn post(state: &worker::State, env: &worker::Env, channel: &str, room: &str, message: &Internal) {
    let Ok(body) = serde_json::to_string(message) else { return };
    let env = env.clone();
    let name = room_object_name(channel, room);
    state.wait_until(async move {
        let sent = async move {
            let ns = env.durable_object(fyrqo::defaults::CLOUDFLARE_CHANNELS_BINDING)?;
            let stub = ns.id_from_name(&name)?.get_stub()?;
            let mut init = worker::RequestInit::new();
            init.with_method(worker::Method::Post).with_body(Some(worker::wasm_bindgen::JsValue::from(body)));
            stub.fetch_with_request(worker::Request::new_with_init(INTERNAL_URL, &init)?).await?;
            Ok::<(), worker::Error>(())
        };
        if let Err(e) = sent.await {
            worker::console_error!("[fyrqo] channel relay: {e}");
        }
    });
}

/// The index (the channel's own object) sends a frame to every room object but `from`.
fn fan_out(state: &Rc<worker::State>, env: &worker::Env, channel: &str, frame: serde_json::Value, from: &str) {
    let storage = state.storage();
    let env = env.clone();
    let (channel, from) = (channel.to_string(), from.to_string());
    let state2 = Rc::clone(state);
    state.wait_until(async move {
        let rooms: Vec<String> = storage.get("rooms").await.ok().flatten().unwrap_or_default();
        for room in rooms.into_iter().filter(|r| *r != from) {
            post(
                &state2,
                &env,
                &channel,
                &room,
                &Internal::LocalAll { channel: channel.clone(), frame: frame.clone() },
            );
        }
    });
}

struct ObjectRelay {
    state: Rc<worker::State>,
    env: worker::Env,
    channel: String,
    room: String,
}

impl Relay for ObjectRelay {
    fn empty(&self) {
        if !self.room.is_empty() {
            post(
                &self.state,
                &self.env,
                &self.channel,
                "",
                &Internal::Unregister { channel: self.channel.clone(), room: self.room.clone() },
            );
        }
    }
    fn room(&self, target: &str, frame: &str) {
        // The room's own object delivers to its members; this one already delivered to its own.
        if target != self.room {
            let m =
                Internal::Room { channel: self.channel.clone(), room: target.to_string(), frame: frame_value(frame) };
            post(&self.state, &self.env, &self.channel, target, &m);
        }
    }
    fn all(&self, frame: &str) {
        if self.room.is_empty() {
            fan_out(&self.state, &self.env, &self.channel, frame_value(frame), "");
        } else {
            let m = Internal::All { channel: self.channel.clone(), from: self.room.clone(), frame: frame_value(frame) };
            post(&self.state, &self.env, &self.channel, "", &m);
        }
    }
}

/// The platform of a channel's requests inside the object (SSE heartbeats, `waitUntil`).
struct ObjectPlatform {
    env: worker::Env,
    state: Rc<worker::State>,
}

impl Platform for ObjectPlatform {
    fn env(&self, name: &str) -> Option<String> {
        self.env.var(name).map(|v| v.to_string()).or_else(|_| self.env.secret(name).map(|v| v.to_string())).ok()
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.state.wait_until(task);
    }
    fn now_ms(&self) -> f64 {
        worker::js_sys::Date::now()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(worker::Delay::from(Duration::from_millis(ms)))
    }
}

#[derive(Clone)]
struct Place {
    channel: Arc<Channel>,
    name: String,
    room: String,
    hub: Arc<Hub>,
}

/// The `FyrqoChannels` Durable Object: the generated crate's class delegates to this.
pub struct ChannelsObject {
    state: Rc<worker::State>,
    env: worker::Env,
    app: Option<Rc<App>>,
    place: RefCell<Option<Place>>,
}

fn to_worker(r: fyrqo::Response) -> worker::Result<worker::Response> {
    worker::Response::try_from(r)
}

impl ChannelsObject {
    /// Builds the app (once per isolate) and, when woken from hibernation, the hub.
    pub fn new(app: fn() -> AppBuilder, build: &Build, state: worker::State, env: worker::Env) -> ChannelsObject {
        let app = match app_for(app, build, &env) {
            Ok(a) => Some(a),
            Err(e) => {
                worker::console_error!("[fyrqo] {e}");
                None
            }
        };
        let object = ChannelsObject { state: Rc::new(state), env, app, place: RefCell::new(None) };
        for ws in object.state.get_websockets() {
            object.restore(&ws);
        }
        object
    }

    fn max(&self) -> usize {
        realtime::max_message_bytes(self.app.as_ref().and_then(|a| a.realtime_options()))
    }

    fn place_for(&self, name: &str, room: &str) -> Option<Place> {
        if let Some(p) = self.place.borrow().as_ref() {
            return Some(p.clone());
        }
        let channel = self.app.as_ref()?.channel(name)?;
        let relay = ObjectRelay {
            state: Rc::clone(&self.state),
            env: self.env.clone(),
            channel: name.to_string(),
            room: room.to_string(),
        };
        let place =
            Place { channel, name: name.to_string(), room: room.to_string(), hub: Hub::new(Some(Arc::new(relay))) };
        *self.place.borrow_mut() = Some(place.clone());
        Some(place)
    }

    fn attach(s: &Arc<Session>, ws: &worker::WebSocket) {
        let ws = ws.clone();
        s.attach_fn(Box::new(move |text| {
            let _ = ws.send_with_str(text);
        }));
    }

    /// Keeps the session's state on its socket, for after hibernation.
    fn save(&self, s: &Session, ws: &worker::WebSocket) {
        let Some(place) = self.place.borrow().clone() else { return };
        let a = Attachment {
            id: s.id().to_string(),
            channel: place.name,
            room: place.room,
            rooms: s.rooms(),
            data: s.data().to_json_value(),
            locals: s.locals().to_json_value(),
            url: s.url().href(),
        };
        let size = serde_json::to_string(&a).map_or(usize::MAX, |j| j.len());
        if size > ATTACHMENT_MAX_BYTES {
            // Kept in memory until the object hibernates; past that, the last state that fit.
            let detail = format!("Connection state over {ATTACHMENT_MAX_BYTES} bytes (rooms and data)");
            s.fail(realtime::problem(413, &detail), None);
            return;
        }
        if let Err(e) = ws.serialize_attachment(&a) {
            worker::console_error!("[fyrqo] channel attachment: {e}");
        }
    }

    fn restore(&self, ws: &worker::WebSocket) -> Option<Arc<Session>> {
        let a: Attachment = ws.deserialize_attachment().ok().flatten()?;
        let place = self.place_for(&a.channel, &a.room)?;
        if let Some(s) = place.hub.session(&a.id) {
            return Some(s);
        }
        let url = fyrqo::Url::parse(&a.url)?;
        let s = Session::restore(
            &place.channel,
            &place.hub,
            &a.id,
            Value::from(a.locals),
            url,
            Value::from(a.data),
            &a.rooms,
        );
        Self::attach(&s, ws);
        Some(s)
    }

    fn register(&self, op: fn(String, String) -> Internal) {
        let Some(place) = self.place.borrow().clone() else { return };
        if !place.room.is_empty() {
            post(&self.state, &self.env, &place.name, "", &op(place.name.clone(), place.room.clone()));
        }
    }

    /// `DurableObject::fetch`: a channel connection, or a message from another room object.
    pub async fn fetch(&self, mut req: worker::Request) -> worker::Result<worker::Response> {
        let url = req.url()?;
        if req.method() == worker::Method::Post && url.as_str() == INTERNAL_URL {
            let m: Internal = req.json().await?;
            self.internal(m).await?;
            return worker::Response::empty().map(|r| r.with_status(204));
        }
        let path = url.path();
        let name = path
            .strip_prefix(fyrqo::defaults::CHANNEL_PREFIX)
            .map(|n| fyrqo::router::decode_uri_component(n).unwrap_or_else(|_| n.to_string()));
        let room = url.query_pairs().find(|(k, _)| k == "room").map(|(_, v)| v.into_owned()).unwrap_or_default();
        let Some(place) = name.as_deref().and_then(|n| self.place_for(n, &room)) else {
            return to_worker(realtime::problem_response(404, "Unknown channel"));
        };
        let locals = req
            .headers()
            .get(LOCALS_HEADER)?
            .and_then(|h| serde_json::from_str::<serde_json::Value>(&h).ok())
            .filter(serde_json::Value::is_object)
            .map_or_else(|| Value::object(Vec::<(String, Value)>::new()), Value::from);
        let options = self.app.as_ref().and_then(|a| a.realtime_options());
        let fyrqo_url = fyrqo::Url::parse(url.as_str()).unwrap_or_else(|| fyrqo::Url::new("https", "localhost", "/"));
        let upgrade = req.headers().get("upgrade")?.is_some_and(|u| u.eq_ignore_ascii_case("websocket"));
        if upgrade {
            if !realtime::offers(options, "websocket") {
                return to_worker(realtime::problem_response(400, "WebSocket is not offered"));
            }
            let s = match realtime::open_with(&place.channel, &place.hub, locals, fyrqo_url, options, false).await {
                Ok(s) => s,
                Err(r) => return to_worker(r),
            };
            let pair = match worker::WebSocketPair::new() {
                Ok(pair) => pair,
                Err(error) => {
                    s.close().await;
                    return Err(error);
                }
            };
            self.state.accept_web_socket(&pair.server);
            Self::attach(&s, &pair.server);
            self.save(&s, &pair.server);
            let response = worker::Response::from_websocket(pair.client);
            if response.is_ok() {
                self.register(|channel, room| Internal::Register { channel, room });
            } else {
                s.close().await;
            }
            return response;
        }
        // SSE + POST: served here too; an open stream keeps the object awake.
        let http: worker::HttpRequest = req.try_into()?;
        let (parts, body) = http.into_parts();
        use futures_util::StreamExt;
        let body = fyrqo::Body::stream(body.map(|r| r.map_err(|e| -> fyrqo::body::BoxError { e.to_string().into() })));
        let platform = Arc::new(ObjectPlatform { env: self.env.clone(), state: Rc::clone(&self.state) });
        let ctx = fyrqo::Ctx::new(parts, fyrqo_url, body, platform);
        if let Value::Object(obj) = &locals
            && let Ok(mut l) = ctx.locals.lock()
        {
            *l = obj.as_ref().clone();
        }
        let response = realtime::serve_in(&place.channel, &place.hub, &ctx, options, false).await;
        if response.status() == 200 {
            self.register(|channel, room| Internal::Register { channel, room });
        }
        to_worker(response)
    }

    async fn internal(&self, m: Internal) -> worker::Result<()> {
        match m {
            Internal::Register { room, .. } => self.index(room, true).await?,
            Internal::Unregister { room, .. } => self.index(room, false).await?,
            Internal::Room { room, frame, .. } => {
                if let Some(p) = self.place.borrow().clone() {
                    p.hub.to_room(&room, &frame.to_string());
                }
            }
            Internal::LocalAll { frame, .. } => {
                if let Some(p) = self.place.borrow().clone() {
                    p.hub.to_all(&frame.to_string());
                }
            }
            Internal::All { channel, from, frame } => {
                if let Some(p) = self.place.borrow().clone() {
                    p.hub.to_all(&frame.to_string());
                }
                fan_out(&self.state, &self.env, &channel, frame, &from);
            }
        }
        Ok(())
    }

    async fn index(&self, room: String, add: bool) -> worker::Result<()> {
        let storage = self.state.storage();
        let mut rooms: Vec<String> = storage.get("rooms").await?.unwrap_or_default();
        let had = rooms.contains(&room);
        if add && !had {
            rooms.push(room);
        } else if !add && had {
            rooms.retain(|r| *r != room);
        } else {
            return Ok(());
        }
        storage.put("rooms", rooms).await
    }

    fn session(&self, ws: &worker::WebSocket) -> Option<Arc<Session>> {
        let a: Option<Attachment> = ws.deserialize_attachment().ok().flatten();
        let place = self.place.borrow().clone();
        a.and_then(|a| place.and_then(|p| p.hub.session(&a.id))).or_else(|| self.restore(ws))
    }

    /// `DurableObject::websocket_message`.
    pub async fn websocket_message(
        &self,
        ws: worker::WebSocket,
        message: worker::WebSocketIncomingMessage,
    ) -> worker::Result<()> {
        let text = match message {
            worker::WebSocketIncomingMessage::String(t) => t,
            worker::WebSocketIncomingMessage::Binary(_) => String::new(),
        };
        if let Some(s) = self.session(&ws) {
            s.receive(&text, self.max()).await;
            self.save(&s, &ws);
        }
        Ok(())
    }

    /// `DurableObject::websocket_close` (and `websocket_error`, with 1011).
    pub async fn websocket_close(&self, ws: worker::WebSocket, code: usize, reason: String) -> worker::Result<()> {
        if let Some(s) = self.session(&ws) {
            s.close().await;
        }
        // Already closed is fine.
        let _ = ws.close(Some(u16::try_from(code).unwrap_or(1000)), Some(reason));
        Ok(())
    }
}

/// Forwards a channel request to its room's object with `ctx.locals` (always replaced, so a
/// client never sets it).
pub(crate) async fn forward(platform: &WorkerPlatform, name: &str, ctx: &fyrqo::Ctx) -> fyrqo::Response {
    match forward_inner(platform, name, ctx).await {
        Ok(r) => r,
        Err(e) => {
            worker::console_error!("[fyrqo] channel {name}: {e}");
            realtime::problem_response(500, "Channel unavailable")
        }
    }
}

async fn forward_inner(platform: &WorkerPlatform, name: &str, ctx: &fyrqo::Ctx) -> Result<fyrqo::Response, String> {
    use futures_util::StreamExt;
    let locals = ctx.locals.lock().map(|l| Value::Object(Arc::new(l.clone()))).map_err(|e| e.to_string())?;
    let Some(locals) = locals.to_json() else {
        return Ok(realtime::problem_response(500, "Channel locals are not serializable"));
    };
    let ns = platform.env.durable_object(fyrqo::defaults::CLOUDFLARE_CHANNELS_BINDING).map_err(|e| e.to_string())?;
    let room = ctx.url.query("room").unwrap_or_default();
    let stub =
        ns.id_from_name(&room_object_name(name, &room)).and_then(|id| id.get_stub()).map_err(|e| e.to_string())?;
    let body = if ctx.method == http::Method::POST {
        ctx.bytes().await.map_err(|e| e.to_string())?
    } else {
        Default::default()
    };
    let mut request = http::Request::builder().method(ctx.method.clone()).uri(ctx.url.href());
    for (k, v) in &ctx.headers {
        if k.as_str() != LOCALS_HEADER {
            request = request.header(k, v);
        }
    }
    let request = request
        .header(LOCALS_HEADER, ascii_json(&locals))
        // An empty body stays absent: a GET with a body is refused.
        .body(if body.is_empty() { fyrqo::Body::Empty } else { fyrqo::Body::from(body) })
        .map_err(|e| e.to_string())?;
    let request = worker::Request::try_from(request).map_err(|e| e.to_string())?;
    let response = stub.fetch_with_request(request).await.map_err(|e| e.to_string())?;
    let response: worker::HttpResponse = response.try_into().map_err(|e: worker::Error| e.to_string())?;
    let (parts, body) = response.into_parts();
    // A 101 carries the client WebSocket in its extensions and must stay bodiless: Workers refuse
    // a 101 (or 204, 205, 304) with any body, even an empty stream.
    let body = if fyrqo::response::null_body_status(parts.status) {
        fyrqo::Body::Empty
    } else {
        fyrqo::Body::stream(body.map(|r| r.map_err(|e| -> fyrqo::body::BoxError { e.to_string().into() })))
    };
    Ok(http::Response::from_parts(parts, body))
}
