//! Webhooks that follow the Standard Webhooks specification (<https://www.standardwebhooks.com>, RFC 0019), as the
//! TypeScript runtime signs and checks them (`packages/fyrqo/src/server/webhooks.ts`): the signature is `v1,` and
//! the base64 HMAC-SHA256 of `id.timestamp.body`, keyed with the secret's bytes (`whsec_` and base64).
//! `tests/fixtures/webhooks.json` holds the vectors both runtimes test.

use crate::data::KvStore;
use crate::defaults::{WEBHOOK_ID_PREFIX, WEBHOOK_REPLAY_MAX_ENTRIES, WEBHOOK_TOLERANCE};
use crate::js::Value;
use crate::{Ctx, Error, Result, error};
use hmac::{KeyInit, Mac};
use http::HeaderMap;
use indexmap::IndexMap;
use sha2::Sha256;
use std::sync::{Mutex, OnceLock, PoisonError};

/// Standard base64 (`+`, `/`, padded), strictly: what the spec's secrets are written in.
fn is_base64(text: &str) -> bool {
    let b = text.as_bytes();
    let pad = b.iter().rev().take_while(|&&c| c == b'=').count();
    b.len().is_multiple_of(4)
        && pad <= 2
        && b[..b.len() - pad].iter().all(|c| c.is_ascii_alphanumeric() || *c == b'+' || *c == b'/')
}

/// Standard base64 with padding.
pub(crate) fn base64(bytes: &[u8]) -> String {
    let mut s = crate::session::b64url(bytes).replace('-', "+").replace('_', "/");
    while !s.len().is_multiple_of(4) {
        s.push('=');
    }
    s
}

/// The key bytes of a `whsec_…` secret (the prefix is optional). Not base64, or empty: the app's mistake.
pub fn secret_key(secret: &str) -> Result<Vec<u8>> {
    let text = secret.strip_prefix("whsec_").unwrap_or(secret);
    let key = if !text.is_empty() && is_base64(text) { crate::session::unb64url(text) } else { None };
    key.filter(|k| !k.is_empty())
        .ok_or_else(|| crate::other("[fyrqo] webhook secret: expected `whsec_` and base64 key bytes"))
}

/// `v1,` and the base64 HMAC-SHA256 of `id.timestamp.body` under `key`.
fn signature_with(key: &[u8], id: &str, timestamp: i64, body: &[u8]) -> String {
    // HMAC takes a key of any length.
    let mut mac = <hmac::Hmac<Sha256> as KeyInit>::new_from_slice(key).unwrap_or_else(|_| unreachable!());
    mac.update(format!("{id}.{timestamp}.").as_bytes());
    mac.update(body);
    format!("v1,{}", base64(&mac.finalize().into_bytes()))
}

/// The `webhook-signature` of a delivery: `v1,` and the base64 HMAC-SHA256 of `id.timestamp.body`.
pub fn signature(id: &str, timestamp: i64, body: &[u8], secret: &str) -> Result<String> {
    Ok(signature_with(&secret_key(secret)?, id, timestamp, body))
}

/// Signs a delivery: its `webhook-id`, `webhook-timestamp` and `webhook-signature` headers, to send with `body`.
/// `id`: default `msg_` and 128 random bits; `timestamp`: unix seconds.
pub fn sign(body: &[u8], secret: &str, id: Option<&str>, timestamp: i64) -> Result<[(&'static str, String); 3]> {
    let key = secret_key(secret)?;
    let id = match id {
        Some(id) => id.to_string(),
        None => {
            let random = crate::random::hex(16).ok_or_else(|| crate::other("[fyrqo] sign: no secure random source"))?;
            format!("{WEBHOOK_ID_PREFIX}{random}")
        }
    };
    let sig = signature_with(&key, &id, timestamp, body);
    Ok([("webhook-id", id), ("webhook-timestamp", timestamp.to_string()), ("webhook-signature", sig)])
}

/// A delivery that passed: its id and timestamp (unix seconds).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Delivery {
    pub id: String,
    pub timestamp: i64,
}

/// A delivery's three headers as `request.headers.get` reads them (several lines joined by `, `), `None` when absent.
#[derive(Debug, Default, Clone)]
pub struct Input {
    pub id: Option<String>,
    pub timestamp: Option<String>,
    pub signature: Option<String>,
}

impl Input {
    /// The webhook headers of a request.
    pub fn of(headers: &HeaderMap) -> Input {
        let get = |name: &str| {
            let values: Vec<&str> = headers.get_all(name).iter().filter_map(|v| v.to_str().ok()).collect();
            (!values.is_empty()).then(|| values.join(", "))
        };
        Input { id: get("webhook-id"), timestamp: get("webhook-timestamp"), signature: get("webhook-signature") }
    }
}

/// Checks a delivery's headers and body against `secrets` at `now` (unix seconds): a 400 for missing or malformed
/// headers, a 401 for a timestamp outside `tolerance` or no matching signature. The replay check is [`remember`].
pub fn check(input: &Input, body: &[u8], secrets: &[&str], tolerance: i64, now: i64) -> Result<Delivery> {
    let keys = secrets.iter().map(|s| secret_key(s)).collect::<Result<Vec<_>>>()?;
    if keys.is_empty() {
        return Err(crate::other("[fyrqo] verifyWebhook: no secret"));
    }
    let present = |v: &Option<String>| v.clone().filter(|s| !s.is_empty());
    let (Some(id), Some(ts), Some(header)) = (present(&input.id), present(&input.timestamp), present(&input.signature))
    else {
        return Err(error(400, "Missing webhook headers"));
    };
    // Twelve digits at most: the same number on both runtimes.
    if ts.is_empty() || ts.len() > 12 || !ts.bytes().all(|b| b.is_ascii_digit()) {
        return Err(error(400, "Malformed webhook-timestamp"));
    }
    let timestamp: i64 = ts.parse().map_err(|_| error(400, "Malformed webhook-timestamp"))?;
    if now - timestamp > tolerance || timestamp - now > tolerance {
        return Err(error(401, "Webhook timestamp outside the tolerance"));
    }
    // Space-separated entries; another scheme's (`v1a`, `v2a`) or a malformed one is no match.
    let given: Vec<&str> = header.split(' ').filter(|s| s.starts_with("v1,")).collect();
    let mut ok = false;
    for key in &keys {
        let expected = signature_with(key, &id, timestamp, body);
        // Every entry is compared, in time that depends only on lengths.
        for g in &given {
            ok |= crate::random::same_secret(g, &expected);
        }
    }
    if !ok {
        return Err(error(401, "No matching webhook signature"));
    }
    Ok(Delivery { id, timestamp })
}

/// Where deliveries are remembered against replays.
#[derive(Clone, Copy)]
pub enum Seen<'a> {
    /// This process's memory, bounded by `WEBHOOK_REPLAY_MAX_ENTRIES`: the default.
    Memory,
    /// A store shared by every instance (`ctx.kv`).
    Store(&'a dyn KvStore),
    /// No replay check.
    Off,
}

/// Deliveries seen in memory: key → expiry (unix seconds), oldest first.
static SEEN: OnceLock<Mutex<IndexMap<String, i64>>> = OnceLock::new();

/// Records `key` until `expires` in this process; `false` when it is already there.
fn seen_in_memory(key: &str, expires: i64, now: i64) -> bool {
    let mut seen = SEEN.get_or_init(Default::default).lock().unwrap_or_else(PoisonError::into_inner);
    if seen.get(key).is_some_and(|&at| at > now) {
        return false;
    }
    seen.shift_remove(key);
    let max = usize::try_from(WEBHOOK_REPLAY_MAX_ENTRIES).unwrap_or(usize::MAX);
    while let Some((_, &at)) = seen.first() {
        if seen.len() < max && at > now {
            break;
        }
        seen.shift_remove_index(0);
    }
    seen.insert(key.to_string(), expires);
    true
}

/// Remembers a delivery for as long as its timestamp passes the window, a 409 when it was seen. A delivery is its id and
/// timestamp: the signature covers both, so a copy can't change either, while a sender's retry of the same message is
/// signed anew with a later timestamp and passes.
pub async fn remember(delivery: &Delivery, seen: Seen<'_>, tolerance: i64, now: i64) -> Result<()> {
    let key = format!("fyrqo:webhook:{}:{}", delivery.id, delivery.timestamp);
    let ttl = (delivery.timestamp + tolerance - now + 1).max(1);
    let fresh = match seen {
        Seen::Off => true,
        Seen::Memory => seen_in_memory(&key, now + ttl, now),
        // A store has no insert-if-absent: two copies at the same instant may both pass. A sender's are far apart.
        Seen::Store(kv) => {
            let fresh = kv.get(&key).await?.is_nullish();
            if fresh {
                kv.set(&key, &Value::Number(1.0), Some(ttl as f64)).await?;
            }
            fresh
        }
    };
    if fresh { Ok(()) } else { Err(error(409, "Webhook already received")) }
}

/// A delivery that passed, with its body and payload: `{ id, timestamp, body, payload }`, as `verifyWebhook` gives it.
pub struct Event {
    pub delivery: Delivery,
    pub body: String,
    pub payload: serde_json::Value,
}

impl Event {
    /// As the JS value compiled TS reads.
    pub fn to_value(&self) -> Value {
        Value::object([
            ("id", Value::str(self.delivery.id.as_str())),
            ("timestamp", Value::Number(self.delivery.timestamp as f64)),
            ("body", Value::str(self.body.as_str())),
            ("payload", Value::from(self.payload.clone())),
        ])
    }
}

/// Verifies the request's delivery at `now` (unix seconds): headers, timestamp, signature, body, then replay. The
/// errors are `verifyWebhook`'s: 400, 401 or 409.
pub async fn verify_at(ctx: &Ctx, secrets: &[&str], tolerance: i64, seen: Seen<'_>, now: i64) -> Result<Event> {
    let bytes = ctx.bytes().await?;
    // Put back, so the handler can still read the request.
    if let Ok(mut b) = ctx.body.lock() {
        *b = Some(crate::Body::from(bytes.clone()));
    }
    let delivery = check(&Input::of(&ctx.headers), &bytes, secrets, tolerance, now)?;
    let body = crate::body::utf8(&bytes);
    let payload: serde_json::Value =
        serde_json::from_str(&body).map_err(|_| error(400, "Webhook payload is not JSON"))?;
    // Remembered last: a delivery refused for its body isn't one received.
    remember(&delivery, seen, tolerance, now).await?;
    Ok(Event { delivery, body, payload })
}

/// [`verify_at`] now, by the platform's clock.
pub async fn verify(ctx: &Ctx, secrets: &[&str], tolerance: i64, seen: Seen<'_>) -> Result<Event> {
    let now = (ctx.platform.now_ms() / 1000.0).floor() as i64;
    verify_at(ctx, secrets, tolerance, seen, now).await
}

/// The secrets of a JS value: a string, or an array of them.
fn secrets_of(secret: &Value) -> Vec<String> {
    match secret {
        Value::Array(_) => secret.items().iter().map(Value::to_js_string).collect(),
        v => vec![v.to_js_string()],
    }
}

/// Seconds from a JS value; `undefined` is `default`.
fn seconds(v: &Value, default: i64) -> Result<i64> {
    match v {
        Value::Undefined | Value::Null => Ok(default),
        Value::Number(n) if n.is_finite() => Ok(n.floor() as i64),
        _ => Err(Error::Thrown { name: "TypeError", message: "expected a number of seconds".into(), cause: None }),
    }
}

/// Which store compiled TS names: `{ store: ctx.kv }`, `{ store: false }`, or none.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Store {
    Memory,
    Kv,
    Off,
}

/// `await verifyWebhook(ctx.request, secret, { tolerance, store })` in compiled TS.
pub async fn verify_value(ctx: &Ctx, secret: &Value, tolerance: &Value, store: Store) -> Result<Value> {
    let secrets = secrets_of(secret);
    let secrets: Vec<&str> = secrets.iter().map(String::as_str).collect();
    let tolerance = seconds(tolerance, WEBHOOK_TOLERANCE as i64)?;
    let kv = ctx.kv.clone();
    let seen = match store {
        Store::Memory => Seen::Memory,
        Store::Off => Seen::Off,
        Store::Kv => Seen::Store(kv.as_deref().ok_or_else(|| crate::other("ctx.kv is not configured"))?),
    };
    Ok(verify(ctx, &secrets, tolerance, seen).await?.to_value())
}

/// `await sign(payload, secret, { id, timestamp })` in compiled TS: the three headers as an object.
pub fn sign_value(payload: &Value, secret: &Value, options: &Value) -> Result<Value> {
    let now = (crate::js::date_now().to_number() / 1000.0).floor() as i64;
    let id = options.get("id");
    let id = (!id.is_nullish()).then(|| id.to_js_string());
    let timestamp = seconds(&options.get("timestamp"), now)?;
    let headers = sign(payload.to_js_string().as_bytes(), &secret.to_js_string(), id.as_deref(), timestamp)?;
    Ok(Value::object(headers.map(|(name, value)| (name, Value::str(value)))))
}
