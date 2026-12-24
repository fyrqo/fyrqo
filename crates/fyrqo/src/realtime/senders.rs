//! What goes to other connections of a channel: from one of them (`conn.to(room)`), and from loaders, actions,
//! endpoints, hooks and jobs (`ctx.channels.<name>`). Both go the way of the hub: this process, the app's broker, or
//! the rooms' Durable Objects. The TypeScript side is `realtime/senders.ts`.

use std::collections::HashMap;
use std::sync::Arc;

use serde_json::Value as Json;

use super::{Channel, Hub, Session, check, http_parts, problem_json};
use crate::{Result, Value};

/// The app's channels, by name.
pub type Channels = Arc<HashMap<String, Arc<Channel>>>;

/// The frame of an event the app sends, compared with the contract where that is asked for.
pub(super) fn event(channel: &Channel, e: &Value, d: &Value) -> String {
    check::event(channel, e, d);
    let d = if matches!(d, Value::Undefined) { Value::Null } else { d.clone() };
    Value::object([("t", Value::str("emit")), ("e", e.clone()), ("d", d)]).to_json().unwrap_or_default()
}

/// The last frame of a connection that the app closes (`conn.close(error(401))`). Another error than an HTTP one says
/// no more than a 500.
pub(super) fn closing(why: &crate::Error) -> String {
    let problem = match http_parts(why) {
        Some((status, message)) => problem_json(status, Some(&message), None),
        None => problem_json(500, None, None),
    };
    let frame = [("t", Value::str("error")), ("problem", problem), ("end", Value::Bool(true))];
    Value::object(frame).to_json().unwrap_or_default()
}

/// What a frame closes connections for, if it does: the problem.
pub(super) fn closes(frame: &str) -> Option<Json> {
    // Of all that is sent to a room, only this begins like that.
    let error = frame.starts_with(r#"{"t":"error""#).then(|| serde_json::from_str::<Json>(frame).ok()).flatten()?;
    if error["end"] == true { error.get("problem").cloned() } else { None }
}

/// Gives a frame to connections of this hub, or ends them with it.
pub(super) fn give(to: Vec<Arc<Session>>, frame: &str) {
    let why = closes(frame);
    for s in to {
        match &why {
            Some(problem) => s.refuse(problem, frame),
            None => s.send(frame.to_string()),
        }
    }
}

/// `conn.to(room)`, and `ctx.channels.<name>.to(room)`.
pub struct Room {
    channel: Arc<Channel>,
    hub: Arc<Hub>,
    room: String,
}

impl Room {
    pub(super) fn new(channel: &Arc<Channel>, hub: &Arc<Hub>, room: &Value) -> Room {
        Room { channel: channel.clone(), hub: hub.clone(), room: room.to_js_string() }
    }
    pub fn emit(&self, event: &Value, data: &Value) {
        self.send(&self::event(&self.channel, event, data));
    }
    /// Ends the connections of the room, for good: `close(error(401, 'Signed out'))`.
    pub fn close(&self, why: &crate::Error) {
        self.send(&closing(why));
    }
    fn send(&self, frame: &str) {
        // A connection's own room is relayed only to find it on another instance.
        let here = !self.hub.members(&self.room).is_empty();
        self.hub.to_room(&self.room, frame);
        if let Some(relay) = &self.hub.relay
            && (!self.room.starts_with("conn:") || (relay.conns() && !here))
        {
            relay.room(&self.room, frame);
        }
    }
}

/// `broadcast(event, data)`, wherever it is called.
pub(super) fn broadcast(channel: &Channel, hub: &Hub, event: &Value, data: &Value) {
    let frame = self::event(channel, event, data);
    hub.to_all(&frame);
    if let Some(relay) = &hub.relay {
        relay.all(&frame);
    }
}

/// `ctx.channels.<name>`: sends to a channel from outside of its connections.
pub struct Sender {
    channel: Arc<Channel>,
    hub: Arc<Hub>,
    /// Its connections are in the rooms' Durable Objects, and nobody knows which has the one of `conn:<id>`.
    away: bool,
}

impl Sender {
    /// Channel `name` of the app, on the host of a request or a job.
    pub(crate) fn of(channels: Option<&Channels>, name: &str, host: &dyn crate::Platform) -> Result<Sender> {
        let fail = |why: &str| crate::other(format!("[fyrqo] ctx.channels.{name}: {why}"));
        let all = channels.ok_or_else(|| fail("this server serves no channels (a module in src/channels/)"))?;
        let channel = all.get(name).ok_or_else(|| fail("this server does not serve that channel"))?.clone();
        Ok(match host.channel_relay(name) {
            Some(relay) => Sender { channel, hub: Hub::new(Some(relay)), away: true },
            None => Sender { hub: channel.hub.clone(), channel, away: false },
        })
    }
    pub fn to(&self, room: &Value) -> Result<Room> {
        let room = Room::new(&self.channel, &self.hub, room);
        if self.away && room.room.starts_with("conn:") {
            return Err(crate::other(format!(
                "[fyrqo] ctx.channels.{}: nobody knows which Durable Object has the connection of \"{}\". Send to a room it has joined.",
                self.channel.name, room.room
            )));
        }
        Ok(room)
    }
    pub fn broadcast(&self, event: &Value, data: &Value) {
        broadcast(&self.channel, &self.hub, event, data);
    }
}
