//! What one visitor may do with a channel (RFC 0045): `export const rateLimit` and `connections`. Counted in the hub, so
//! in the process that holds the connections. The TypeScript side is `realtime/limits.ts`.

use super::{Channel, answer_problem};
use crate::cache::locked;
use crate::defaults::{RATE_LIMIT_IPV6_PREFIX, REALTIME_RETRY_AFTER};
use crate::spec::RateLimitKey;
use crate::visitor::{counted_as, limited_by};
use crate::{Response, Value};
use std::collections::HashMap;
use std::sync::Mutex;

/// Whom each limit of a channel counts a connection as. A limit that the channel does not have names nobody. A host that
/// passes a connection on to another place gives it along as a request extension.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Visitor {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub messages: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connections: Option<String>,
}

#[derive(Default)]
pub(super) struct Limits {
    /// How many, in how many seconds, and whose.
    messages: Option<(u64, u64, RateLimitKey)>,
    connections: Option<(u64, RateLimitKey)>,
}

impl Channel {
    /// `export const rateLimit`: at most `limit` messages of one visitor in `window` seconds.
    pub fn rate_limit(mut self, limit: u64, window: u64, key: RateLimitKey) -> Channel {
        self.limits.messages = Some((limit, window.max(1), key));
        self
    }
    /// `export const connections`: at most `limit` open connections of one visitor.
    pub fn connections(mut self, limit: u64, key: RateLimitKey) -> Channel {
        self.limits.connections = Some((limit, key));
        self
    }
    /// Whom the limits count the visitor of this request as.
    pub fn visitor(&self, ctx: &crate::Ctx) -> Option<Visitor> {
        let Limits { messages, connections } = &self.limits;
        if messages.is_none() && connections.is_none() {
            return None;
        }
        if let Some(known) = ctx.extensions.lock().ok().and_then(|all| all.get::<Visitor>().cloned()) {
            return Some(known);
        }
        let name = |key: RateLimitKey| counted_as(key, |key| limited_by(ctx, key), RATE_LIMIT_IPV6_PREFIX);
        Some(Visitor {
            messages: messages.map(|(.., key)| name(key)),
            connections: connections.map(|(_, key)| name(key)),
        })
    }
}

/// The problem of what is one too many.
fn too_many(detail: &str, retry_after: u64) -> Value {
    let mut problem = super::problem(429, detail);
    if let Value::Object(fields) = &mut problem {
        std::sync::Arc::make_mut(fields).insert("retryAfter".into(), Value::from(retry_after));
    }
    problem
}

/// The messages of a visitor in the window that runs, and when that ends (ms).
struct Sent {
    count: u64,
    until: f64,
}

/// The counts of one hub.
#[derive(Default)]
pub(super) struct Counts {
    /// The open connections of each visitor who has one.
    open: Mutex<HashMap<String, u64>>,
    /// The messages of each visitor. They outlive a connection: a new one starts no new window. And how many there may be
    /// before those of old windows go.
    sent: Mutex<(HashMap<String, Sent>, usize)>,
}

impl Counts {
    /// A connection opens, or gets the answer that refuses it.
    pub(super) fn open(&self, channel: &Channel, visitor: Option<&Visitor>) -> Result<(), Response> {
        let Some(name) = visitor.and_then(|v| v.connections.as_deref()) else { return Ok(()) };
        let mut open = locked(&self.open);
        let now = open.get(name).copied().unwrap_or(0);
        if channel.limits.connections.is_some_and(|(limit, _)| now >= limit) {
            let mut refused = answer_problem(&too_many("Too many open connections", REALTIME_RETRY_AFTER));
            refused.headers_mut().insert(http::header::RETRY_AFTER, REALTIME_RETRY_AFTER.into());
            return Err(refused);
        }
        open.insert(name.to_string(), now + 1);
        Ok(())
    }

    /// One that comes back: it was let in before.
    pub(super) fn again(&self, visitor: Option<&Visitor>) {
        if let Some(name) = visitor.and_then(|v| v.connections.as_deref()) {
            *locked(&self.open).entry(name.to_string()).or_default() += 1;
        }
    }

    /// A connection ended.
    pub(super) fn ended(&self, visitor: Option<&Visitor>) {
        let Some(name) = visitor.and_then(|v| v.connections.as_deref()) else { return };
        let mut open = locked(&self.open);
        match open.get_mut(name) {
            Some(count) if *count > 1 => *count -= 1,
            _ => _ = open.remove(name),
        }
    }

    /// Counts a message. Why it is refused, if it is one too many.
    #[allow(clippy::cast_precision_loss)]
    pub(super) fn message(&self, channel: &Channel, visitor: &str, now_ms: f64) -> Option<Value> {
        let (limit, window, _) = channel.limits.messages?;
        let window = window as f64 * 1000.0;
        let mut sent = locked(&self.sent);
        let (all, most) = &mut *sent;
        if !all.contains_key(visitor) {
            if all.len() >= *most {
                all.retain(|_, sent| sent.until > now_ms);
                *most = (all.len() * 2).max(64);
            }
            all.insert(visitor.to_string(), Sent { count: 0, until: 0.0 });
        }
        let sent = all.get_mut(visitor)?;
        if sent.until <= now_ms {
            *sent = Sent { count: 0, until: now_ms - now_ms % window + window };
        }
        sent.count += 1;
        (sent.count > limit).then(|| too_many("Too many messages", ((sent.until - now_ms) / 1000.0).ceil() as u64))
    }
}
