//! Messages between the server instances of an app (RFC 0016, RFC 0023): the Rust side of `PubSub`
//! (`packages/fyrqo/src/data/pubsub.ts`). `app` stores with `sync: true` ([`crate::store`]) and realtime rooms
//! ([`crate::realtime`]) reach every instance through it. Fyrqo ships the trait and [`MemoryPubSub`] (one process,
//! and tests); the broker and its client are the app's: `App::builder().pubsub(Arc::new(MyBroker))`.
//!
//! Messages are text, the same JSON bytes as the TS runtime's, so a TS and a Rust instance can share a broker
//! (`packages/fyrqo/test/spec/fixtures/pubsub.json` holds both to them):
//!   - a store change, on `fyrqo:store:<id>`: `{"f":1,"i":"<instance>","t":<time>,"v":<version>,"d":<fields>}`;
//!   - a channel frame, on `fyrqo:ch:<channel>`: `{"f":1,"i":"<instance>","r":"<room>"|null,"m":"<frame>"}`.

use crate::cache::locked;
use crate::js::Value;
use crate::platform::{Life, Platform};
use crate::{BoxFuture, MaybeSend, MaybeSync, Result};
use futures_util::FutureExt;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

/// What a subscription is called with: each message's text.
#[cfg(not(target_arch = "wasm32"))]
pub type Handler = Arc<dyn Fn(&str) + Send + Sync>;
/// What a subscription is called with: each message's text (Workers: single-threaded).
#[cfg(target_arch = "wasm32")]
pub type Handler = Arc<dyn Fn(&str)>;

/// Ends a subscription: after it, its handler is not called again.
#[cfg(not(target_arch = "wasm32"))]
pub type Unsubscribe = Box<dyn FnOnce() + Send>;
/// Ends a subscription (Workers: single-threaded).
#[cfg(target_arch = "wasm32")]
pub type Unsubscribe = Box<dyn FnOnce()>;

/// A topic-based broker: each message published to a topic reaches every subscriber of it, on every instance.
pub trait PubSub: MaybeSend + MaybeSync {
    /// Sends `message` to every subscriber of `topic`, this instance's own included.
    fn publish<'a>(&'a self, topic: &'a str, message: &'a str) -> BoxFuture<'a, Result<()>>;
    /// Calls `handler` with each message published to `topic` from now on, in the order each publisher sent them.
    fn subscribe(&self, topic: &str, handler: Handler) -> Unsubscribe;
    /// Ends its connections. Fyrqo doesn't call it: it is for the app's own shutdown code and tests.
    fn close(&self) -> BoxFuture<'_, Result<()>> {
        Box::pin(async { Ok(()) })
    }
}

/// The subscribers of each topic, by subscription number.
type Topics = HashMap<String, Vec<(u64, Handler)>>;

/// A [`PubSub`] within one process: every subscriber of it gets every message, while `publish` runs. For one
/// instance, and for tests that run several in one process.
#[derive(Default)]
pub struct MemoryPubSub {
    topics: Arc<Mutex<Topics>>,
    next: AtomicU64,
}

impl MemoryPubSub {
    pub fn new() -> MemoryPubSub {
        MemoryPubSub::default()
    }
    /// How many subscriptions `topic` has (tests: an instance that ends unsubscribes).
    pub fn subscribers(&self, topic: &str) -> usize {
        self.topics.lock().unwrap_or_else(PoisonError::into_inner).get(topic).map_or(0, Vec::len)
    }
}

fn subscribed(topics: &Mutex<Topics>, topic: &str, id: u64) -> bool {
    topics
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(topic)
        .is_some_and(|list| list.iter().any(|(n, _)| *n == id))
}

impl PubSub for MemoryPubSub {
    fn publish<'a>(&'a self, topic: &'a str, message: &'a str) -> BoxFuture<'a, Result<()>> {
        // The subscribers when it was sent, called without the lock held: a handler may subscribe or publish.
        let handlers: Vec<(u64, Handler)> =
            self.topics.lock().unwrap_or_else(PoisonError::into_inner).get(topic).cloned().unwrap_or_default();
        for (id, handler) in handlers {
            if subscribed(&self.topics, topic, id) {
                handler(message);
            }
        }
        Box::pin(async { Ok(()) })
    }

    fn subscribe(&self, topic: &str, handler: Handler) -> Unsubscribe {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.topics
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(topic.to_string())
            .or_default()
            .push((id, handler));
        let topics = self.topics.clone();
        let topic = topic.to_string();
        Box::new(move || {
            let mut all = topics.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(list) = all.get_mut(&topic) {
                list.retain(|(n, _)| *n != id);
                if list.is_empty() {
                    all.remove(&topic);
                }
            }
        })
    }
}

/// The message format; a message of another is ignored.
const FORMAT: f64 = 1.0;

/// When a change was made, and by which instance: of two changes to one field, the later wins on every instance.
#[derive(Clone, Debug, PartialEq)]
pub struct Stamp {
    /// Milliseconds, later than every change its instance had seen.
    pub t: f64,
    /// The instance's id: decides between two changes of the same millisecond.
    pub i: String,
}

impl Stamp {
    /// Whether this change is later than `than` (none: it is).
    pub fn later(&self, than: Option<&Stamp>) -> bool {
        than.is_none_or(|b| self.t > b.t || (self.t == b.t && self.i > b.i))
    }
}

/// A store change one instance tells the others: who, when, the store's version, and the fields that changed.
#[derive(Clone, Debug)]
pub struct StoreMessage {
    pub stamp: Stamp,
    pub v: f64,
    /// The changed fields (an object).
    pub d: Value,
}

/// A JSON string, as `JSON.stringify` writes it.
fn quoted(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
}

impl StoreMessage {
    /// The message's text: `d` in the serialized form ([`crate::serial`]).
    pub fn encode(&self) -> std::result::Result<String, crate::serial::SerialError> {
        Ok(format!(
            "{{\"f\":1,\"i\":{},\"t\":{},\"v\":{},\"d\":{}}}",
            quoted(&self.stamp.i),
            crate::js::number_to_string(self.stamp.t),
            crate::js::number_to_string(self.v),
            crate::serial::stringify(&self.d)?
        ))
    }

    /// A message from its text; `None` for one that isn't (another format, or not one of these).
    pub fn decode(text: &str) -> Option<StoreMessage> {
        let raw: serde_json::Value = serde_json::from_str(text).ok()?;
        if raw.get("f")?.as_f64()? != FORMAT {
            return None;
        }
        let i = raw.get("i")?.as_str()?.to_string();
        let t = raw.get("t")?.as_f64()?;
        let v = raw.get("v")?.as_f64()?;
        let d = crate::serial::parse(raw.get("d")?).ok()?;
        matches!(d, Value::Object(_)).then_some(StoreMessage { stamp: Stamp { t, i }, v, d })
    }
}

/// A channel frame for the connections of a room (`r`), or of the whole channel (`None`), from instance `i`.
#[derive(Clone, Debug, PartialEq)]
pub struct RelayMessage {
    pub i: String,
    pub r: Option<String>,
    /// The frame, as connections get it.
    pub m: String,
}

impl RelayMessage {
    /// The message's text.
    pub fn encode(&self) -> String {
        format!(
            "{{\"f\":1,\"i\":{},\"r\":{},\"m\":{}}}",
            quoted(&self.i),
            self.r.as_deref().map_or_else(|| "null".to_string(), quoted),
            quoted(&self.m)
        )
    }

    /// A message from its text; `None` for one that isn't.
    pub fn decode(text: &str) -> Option<RelayMessage> {
        let raw: serde_json::Value = serde_json::from_str(text).ok()?;
        if raw.get("f")?.as_f64()? != FORMAT {
            return None;
        }
        let r = match raw.get("r")? {
            serde_json::Value::Null => None,
            serde_json::Value::String(s) => Some(s.clone()),
            _ => return None,
        };
        Some(RelayMessage { i: raw.get("i")?.as_str()?.to_string(), r, m: raw.get("m")?.as_str()?.to_string() })
    }
}

/// A random id for this instance in its messages (hex, as the TS runtime's).
pub fn instance_id() -> String {
    static FALLBACK: AtomicU64 = AtomicU64::new(0);
    // Without a random source (a Wasm host that registered none), a counter still tells this process's apart.
    crate::random::hex(8).unwrap_or_else(|| format!("{:016x}", FALLBACK.fetch_add(1, Ordering::Relaxed)))
}

/// What waits to be published, and the send under way.
#[derive(Default)]
struct Queue {
    waiting: std::collections::VecDeque<String>,
    /// How many are no longer in it.
    left: u64,
    sending: Option<Life>,
}

/// Messages to one topic, published one after another in the order given: a broker that answers later (in the
/// background) still gets them in order.
pub(crate) struct Outbox {
    ps: Arc<dyn PubSub>,
    topic: String,
    /// What a failure is logged as (`store 'flags'`).
    what: String,
    queue: Mutex<Queue>,
}

impl Outbox {
    pub(crate) fn new(ps: Arc<dyn PubSub>, topic: String, what: String) -> Arc<Outbox> {
        Arc::new(Outbox { ps, topic, what, queue: Mutex::default() })
    }

    /// Queues `message`, and starts sending unless a send is under way (it takes it next).
    pub(crate) fn push(self: &Arc<Self>, message: String) {
        let number = {
            let mut q = locked(&self.queue);
            q.waiting.push_back(message);
            q.left + q.waiting.len() as u64
        };
        self.send(crate::platform::current(), number);
    }

    /// Sends what waits, up to message `number` at least.
    fn send(self: &Arc<Self>, platform: Option<Arc<dyn Platform>>, number: u64) {
        let (me, mine) = (self.clone(), Life::new(platform.as_deref()));
        let other = {
            let mut q = locked(&self.queue);
            let other = q.sending.clone().filter(|other| !other.ended());
            if other.is_none() {
                q.sending = Some(mine.clone());
            }
            other
        };
        if let Some(other) = other {
            // Where a request's work ends with it, this one sends what the other can't send any more.
            if let Some(platform) = platform.filter(|p| p.io_per_request()) {
                let host = platform.clone();
                platform.wait_until(Box::pin(async move {
                    if other.over_before(&*host, || locked(&me.queue).left >= number).await {
                        me.send(Some(host), number);
                    }
                }));
            }
            return;
        }
        // It sends what other requests queue meanwhile too, so it is the process's work, not this request's.
        let task: BoxFuture<'static, ()> = Box::pin(async move { me.drain().await });
        let mut task = Box::pin(mine.keep(platform.clone(), crate::platform::outside(task)).map(drop));
        // At once when the broker answers at once (in process); else in the background.
        if (&mut task).now_or_never().is_none()
            && let Some(p) = platform
        {
            p.wait_until(task);
        }
    }

    async fn drain(&self) {
        loop {
            let next = {
                let mut q = locked(&self.queue);
                match q.waiting.pop_front() {
                    Some(m) => {
                        q.left += 1;
                        m
                    }
                    None => {
                        q.sending = None;
                        return;
                    }
                }
            };
            if let Err(e) = self.ps.publish(&self.topic, &next).await {
                eprintln!("[fyrqo] {}: publishing to the other instances failed: {e}", self.what);
            }
        }
    }
}

/// A [`crate::realtime::Relay`] through the app's broker: rooms and broadcasts reach the channel's hubs on the other
/// instances (the messages of `packages/fyrqo/src/realtime/relay.ts`).
pub(crate) struct PubSubRelay {
    pub(crate) outbox: Arc<Outbox>,
    pub(crate) me: String,
}

impl PubSubRelay {
    fn send(&self, r: Option<&str>, frame: &str) {
        let m = RelayMessage { i: self.me.clone(), r: r.map(str::to_string), m: frame.to_string() };
        self.outbox.push(m.encode());
    }
}

impl crate::realtime::Relay for PubSubRelay {
    fn room(&self, room: &str, frame: &str) {
        self.send(Some(room), frame);
    }
    fn all(&self, frame: &str) {
        self.send(None, frame);
    }
    fn conns(&self) -> bool {
        true
    }
}
