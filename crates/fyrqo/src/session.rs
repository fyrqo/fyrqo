//! `ctx.session` (RFC 0018): the same encrypted cookie the TypeScript runtime reads and writes.
//!
//! `v1.` + base64url(12-byte IV ‖ AES-256-GCM ciphertext of the JSON payload), the key HKDF-SHA256 of a secret
//! (salt `fyrqo/session`, info `aes-256-gcm`), the cookie's name as additional data. The first secret encrypts;
//! any secret decrypts.
//!
//! With a session store (`store: 'kv'`, or the app's own [`SessionStore`] given to `App::builder().session_store`),
//! the data lives there under the session's id and the cookie holds the same envelope with no data (`"s":1`).
//!
//! A session with an owner has `"o"` and the owner's mark `"m"` in the envelope too (`session/owner.rs`).

use crate::cache::locked;
use std::collections::BTreeSet;
use std::sync::Mutex;
mod cookie;
mod given;
pub use cookie::{cookie_line, http_date};
mod owner;
pub(crate) use owner::{Life, Owners};
mod store;
pub use store::{KvSessionStore, SessionStore};
#[cfg(feature = "sessions")]
mod crypto;
#[cfg(feature = "sessions")]
pub use crypto::{open, seal};

// Keep the shared session state usable by stores and contexts without linking any ciphers.
// An app asking for sessions without this feature is rejected at startup.
#[cfg(not(feature = "sessions"))]
fn open(_: &str, _: &[String], _: &str) -> Option<String> {
    None
}
#[cfg(not(feature = "sessions"))]
fn seal(_: &str, _: &[String], _: &str) -> Option<String> {
    None
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Base64url without padding (RFC 4648 §5).
pub fn b64url(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = (u32::from(chunk[0]) << 16)
            | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8)
            | u32::from(*chunk.get(2).unwrap_or(&0));
        let take = chunk.len() + 1;
        for i in 0..take {
            out.push(char::from(B64[((n >> (18 - 6 * i)) & 63) as usize]));
        }
    }
    out
}

/// Decodes base64url (with or without padding); `None` when it is not.
pub fn unb64url(text: &str) -> Option<Vec<u8>> {
    let text = text.trim_end_matches('=');
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    let mut acc = 0u32;
    let mut bits = 0;
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// Session settings, resolved (the keys read from the environment).
#[derive(Clone, Debug)]
pub struct SessionConfig {
    pub cookie: String,
    pub max_age: u64,
    pub idle: u64,
    pub secrets: Vec<String>,
    /// The data is in a [`SessionStore`] (`store: 'kv'`, or the app's own), only the id in the cookie.
    pub stored: bool,
    pub dev: bool,
}

static DEV_SECRET: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// `app.session` with its defaults, and the keys from the platform's environment (`secretEnv`). In `fyrqo dev`
/// without keys, one for this process; in production, an error that says what to set.
pub fn config(
    options: &crate::spec::SessionOptions,
    dev: bool,
    platform: &dyn crate::Platform,
) -> Result<SessionConfig, String> {
    if !cfg!(feature = "sessions") {
        return Err("sessions() requires the sessions Cargo feature".into());
    }
    use crate::defaults as d;
    let cookie = options.cookie.clone().unwrap_or_else(|| d::SESSION_COOKIE.to_string());
    // The name of the environment variable that holds the keys (never the keys): it is all a message shows.
    let keys_var = options.secret_env.clone().unwrap_or_else(|| d::SESSION_SECRET_ENV.to_string());
    let secrets: Vec<String> = platform
        .env(&keys_var)
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if secrets.iter().any(|s| s.len() < 32) {
        return Err(format!("[fyrqo] {keys_var}: each session key needs at least 32 characters"));
    }
    let secrets = if !secrets.is_empty() {
        secrets
    } else if dev {
        vec![DEV_SECRET
            .get_or_init(|| {
                eprintln!("[fyrqo] {keys_var} is not set: sessions use a key for this dev server, and end when it restarts");
                format!("{}{}", new_id(), new_id())
            })
            .clone()]
    } else {
        return Err(format!(
            "[fyrqo] sessions need keys: set {keys_var} (32+ random characters; comma-separated to rotate)"
        ));
    };
    Ok(SessionConfig {
        cookie: if dev { cookie.trim_start_matches("__Host-").to_string() } else { cookie },
        max_age: options.max_age.unwrap_or(d::SESSION_MAX_AGE),
        idle: options.idle.unwrap_or(d::SESSION_IDLE),
        secrets,
        stored: options.store.as_ref().map_or(d::SESSION_STORE, |s| s.as_str()) == "kv",
        dev,
    })
}

/// A request's session.
#[derive(Debug)]
pub struct State {
    pub id: String,
    pub data: serde_json::Map<String, serde_json::Value>,
    pub created: i64,
    pub active: i64,
    pub regenerated: Option<i64>,
    pub is_new: bool,
    dirty: bool,
    destroyed: bool,
    had_cookie: bool,
    /// The cookie said the data is in the store (`"s":1`).
    pub stored: bool,
    /// Ids whose stored data goes on commit: replaced by `regenerate`, or ended by `destroy`.
    gone: Vec<String>,
    /// The stored session the request came with.
    original: Option<Original>,
    /// The keys this request set or deleted.
    touched: BTreeSet<String>,
    /// `destroy` ended the session the request came with: one that is written after all has nothing of it.
    ended: bool,
    /// `regenerate` or `destroy` ran: what a browser keeps for the session before is not this one's.
    pub(crate) other: bool,
    /// Something of the app has asked for it.
    pub(crate) used: bool,
    /// Whose it is (`regenerate({ owner })`), and the owner's mark when it became theirs.
    owner: Option<String>,
    mark: Option<String>,
    /// The last owner, whom `destroy()` leaves to `destroy({ everywhere: true })`.
    last: Option<String>,
    /// The owner whose sessions end when the answer is written.
    ending: Option<String>,
}

/// A session's values, by key.
pub type SessionData = serde_json::Map<String, serde_json::Value>;

/// A stored session as a request read it.
#[derive(Debug)]
struct Original {
    id: String,
    data: SessionData,
    /// It had a `regenerate` before this request.
    signed_in: bool,
}

/// What a commit writes: the `Set-Cookie` line, and with a store the store's changes.
#[derive(Debug, Default)]
pub struct Commit {
    pub cookie: Option<String>,
    /// The session's id, its data and how long the store keeps it (seconds, at least 1).
    pub set: Option<(String, SessionData, u64)>,
    /// The ids whose data goes: replaced by `regenerate`, or ended by `destroy`.
    pub delete: Vec<String>,
}

/// What a store failed to do, and why. `SAID`: the error tells it.
type Failure = (&'static str, crate::Error);
const SAID: &str = "";

/// `ctx.session` of a request whose session could not be read, for its error page.
pub(crate) const UNREAD: &str = "[fyrqo] ctx.session: the session store failed, so this request has no session";

/// A store's failure, said as one: the request fails, it does not go on without the session.
fn failed((op, e): Failure) -> crate::Error {
    if op == SAID {
        return e;
    }
    let message = format!("[fyrqo] session store: {op} failed");
    crate::Error::Thrown { name: "Error", message, cause: Some(e.to_string()) }
}

/// The request's session: from the cookie, and its data from `store` when there is one (none there: it was ended
/// on the server). `Err` when the store failed. A session with an owner is none here: only the app's `ctx.kv` knows
/// whether it was ended.
pub async fn load(
    raw: Option<&str>,
    cfg: &SessionConfig,
    store: Option<&dyn SessionStore>,
    now: i64,
) -> crate::Result<State> {
    load_owned(raw, cfg, store, now, None).await
}

/// [`load`], where the sessions can have owners: none either when those of its owner were ended since.
pub(crate) async fn load_owned(
    raw: Option<&str>,
    cfg: &SessionConfig,
    store: Option<&dyn SessionStore>,
    now: i64,
    owners: Option<Owners<'_>>,
) -> crate::Result<State> {
    let state = State::load(raw, cfg, now);
    if state.is_new {
        return Ok(state);
    }
    let Some(store) = store else {
        return Ok(if owner::live(&state, owners).await? { state } else { State::fresh(now, true) });
    };
    // A cookie without `"s":1` (written before the store) carries data the store never held: it is not trusted.
    let data = if state.stored {
        let (data, live) = futures_util::future::join(store.get(&state.id), owner::live(&state, owners)).await;
        let data = data.map_err(|e| failed(("get", e)))?;
        if live? { data } else { None }
    } else {
        None
    };
    Ok(match data {
        Some(data) => {
            let original =
                Original { id: state.id.clone(), data: data.clone(), signed_in: state.regenerated.is_some() };
            State { original: Some(original), data, ..state }
        }
        None => State::fresh(now, raw.is_some()),
    })
}

/// What is wrong with the size of a session's cookie. A browser drops one that is too large without a word, and keeps the
/// one before. So the request fails that would send it: its answer must not say that something was saved. In development
/// the log says it before that, once.
fn too_large(line: &str, data: &SessionData, dev: bool) -> Option<String> {
    use crate::defaults::{COOKIE_MAX_BYTES, SESSION_COOKIE_FULL};
    static TOLD: std::sync::Once = std::sync::Once::new();
    // (Without the `=` between the name and the value.)
    let size = line.find(';').unwrap_or(line.len()).saturating_sub(1) as u64;
    let tell = dev && size >= SESSION_COOKIE_FULL && !TOLD.is_completed();
    if size <= COOKIE_MAX_BYTES && !tell {
        return None;
    }
    let mut largest: Vec<_> = data.iter().map(|(key, value)| (key, value.to_string().len())).collect();
    largest.sort_by_key(|(_, bytes)| std::cmp::Reverse(*bytes));
    let largest: Vec<_> = largest.iter().take(3).map(|(key, bytes)| format!("`{key}` ({bytes} bytes)")).collect();
    let message = format!(
        "[fyrqo] ctx.session: the session makes a cookie of {size} bytes, and browsers take {COOKIE_MAX_BYTES} at most. Its largest values: {}. Keep its data on the server with `sessions({{ store: 'kv' }})`, or keep less in it.",
        largest.join(", ")
    );
    if size > COOKIE_MAX_BYTES {
        return Some(message);
    }
    TOLD.call_once(|| eprintln!("{message}"));
    None
}

/// Writes what the request changed, on top of what others have changed since it read the session; the `Set-Cookie` line
/// to send. `Err` when the store failed: the answer must not claim a sign-in the store didn't keep, or a sign-out that
/// left the session alive in it. `Err` also for a session that is too large for its cookie.
pub async fn save(
    state: &Mutex<State>,
    cfg: &SessionConfig,
    store: Option<&dyn SessionStore>,
    now: i64,
) -> crate::Result<Option<String>> {
    save_owned(state, cfg, store, now, None).await
}

/// [`save`], where the sessions can have owners.
pub(crate) async fn save_owned(
    state: &Mutex<State>,
    cfg: &SessionConfig,
    store: Option<&dyn SessionStore>,
    now: i64,
    owners: Option<Owners<'_>>,
) -> crate::Result<Option<String>> {
    let Some(store) = store else {
        let changed = locked(state).changed();
        let cookie = match write(state, cfg, None, now, owners).await {
            Ok(cookie) => cookie,
            Err(failure) if changed => return Err(failed(failure)),
            Err(failure) => return Ok(not_prolonged(failure)),
        };
        let too_large = cookie.as_deref().and_then(|line| too_large(line, &locked(state).data, cfg.dev));
        return too_large.map_or(Ok(cookie), |message| Err(crate::Error::Other(message)));
    };
    let own = {
        let mut state = locked(state);
        match state.original.take() {
            Some(_) if !state.changed() && !state.stale(cfg, now) => return Ok(None),
            Some(read) => Some(Own { read, data: state.data.clone(), changed: state.changed() }),
            None => None,
        }
    };
    let Some(own) = own else { return write(state, cfg, Some(store), now, owners).await.map_err(failed) };
    let _turn = crate::data::write_lock(&own.read.id).await;
    let update = || update(state, cfg, store, now, &own, owners);
    if own.changed {
        return crate::data::paced(|(_, e)| crate::data::too_soon(e), update).await.map_err(failed);
    }
    Ok(update().await.unwrap_or_else(not_prolonged))
}

/// The session was read as it is, so the request goes on when keeping it alive fails. The next one tries again.
fn not_prolonged((op, e): Failure) -> Option<String> {
    static TOLD: std::sync::Once = std::sync::Once::new();
    let what = if op == SAID { String::new() } else { format!("{op} failed: ") };
    TOLD.call_once(|| eprintln!("[fyrqo] a session was not prolonged: {what}{e}"));
    None
}

const ENDED: &str =
    "[fyrqo] ctx.session: another request ended the session while this one changed it, so the change is not kept";

/// What a request read of a stored session, and made of it.
struct Own {
    read: Original,
    data: SessionData,
    changed: bool,
}

/// Writes a session that was stored before.
async fn update(
    state: &Mutex<State>,
    cfg: &SessionConfig,
    store: &dyn SessionStore,
    now: i64,
    own: &Own,
    owners: Option<Owners<'_>>,
) -> Result<Option<String>, Failure> {
    let continued = {
        let state = locked(state);
        !state.ended && (state.id == own.read.id || state.gone.contains(&own.read.id))
    };
    if continued {
        // Another request of the visitor may have changed the session since this one read it, or ended it.
        let Some(newest) = store.get(&own.read.id).await.map_err(|e| ("get", e))? else {
            if locked(state).keep_own(own) {
                return write(state, cfg, Some(store), now, owners).await;
            }
            if own.changed {
                eprintln!("{ENDED}");
            }
            return Ok(None);
        };
        locked(state).merge(own, newest);
    }
    write(state, cfg, Some(store), now, owners).await
}

/// The replaced or ended ids go first: a failure fails the request, so a signed-out session is never left alive in the
/// store behind an expired cookie. A session whose owner's sessions were ended meanwhile is not written: a late answer
/// must not bring it back.
async fn write(
    state: &Mutex<State>,
    cfg: &SessionConfig,
    store: Option<&dyn SessionStore>,
    now: i64,
    owners: Option<Owners<'_>>,
) -> Result<Option<String>, Failure> {
    let (writes, dirty) = {
        let state = locked(state);
        (state.dirty || state.stale(cfg, now), state.dirty)
    };
    let ended = writes && owner::overtaken(state, owners).await.map_err(|e| (SAID, e))?;
    owner::settle(state, owners).await.map_err(|e| (SAID, e))?;
    while let Some(store) = store {
        // Listed until it is gone: a refused one is tried again.
        let Some(id) = locked(state).gone.first().cloned() else { break };
        store.delete(&id).await.map_err(|e| ("delete", e))?;
        locked(state).gone.remove(0);
    }
    if ended {
        if dirty {
            eprintln!("{ENDED}");
        }
        return Ok(None);
    }
    let commit = locked(state).commit(cfg, now);
    if let (Some((id, data, ttl)), Some(store)) = (&commit.set, store) {
        store.set(id, data, *ttl).await.map_err(|e| ("set", e))?;
    }
    Ok(commit.cookie)
}

fn new_id() -> String {
    let mut b = [0u8; 16];
    crate::random::fill(&mut b);
    b64url(&b)
}

impl State {
    /// Reads the session from the cookie's value; a fresh one when there is none, it doesn't open, or it timed out.
    pub fn load(raw: Option<&str>, cfg: &SessionConfig, now: i64) -> State {
        let opened = raw.and_then(|r| open(r, &cfg.secrets, &cfg.cookie));
        let parsed = opened.and_then(|j| serde_json::from_str::<serde_json::Value>(&j).ok());
        let live = parsed.and_then(|v| {
            let id = v.get("i")?.as_str()?.to_string();
            let data = v.get("d")?.as_object()?.clone();
            let created = v.get("c")?.as_f64()? as i64;
            let active = v.get("a")?.as_f64()? as i64;
            let regenerated = v.get("r").and_then(serde_json::Value::as_f64).map(|r| r as i64);
            let stored = v.get("s").and_then(serde_json::Value::as_f64) == Some(1.0);
            let expired = now - created >= cfg.max_age as i64 || now - active >= cfg.idle as i64;
            let text = |key: &str| v.get(key).and_then(serde_json::Value::as_str).map(str::to_string);
            (!expired).then_some((id, data, created, active, regenerated, stored, text("o"), text("m")))
        });
        match live {
            Some((id, data, created, active, regenerated, stored, owner, mark)) => {
                let last = owner.clone();
                let fresh = State::fresh(now, true);
                State { stored, id, data, created, active, regenerated, owner, mark, last, is_new: false, ..fresh }
            }
            None => State::fresh(now, raw.is_some()),
        }
    }

    /// A new session: no cookie, one that didn't open or timed out, or stored data that is gone.
    pub fn fresh(now: i64, had_cookie: bool) -> State {
        State {
            stored: false,
            gone: Vec::new(),
            original: None,
            touched: BTreeSet::new(),
            ended: false,
            other: false,
            used: false,
            id: String::new(),
            data: serde_json::Map::new(),
            created: now,
            active: now,
            regenerated: None,
            is_new: true,
            dirty: false,
            destroyed: false,
            had_cookie,
            owner: None,
            mark: None,
            last: None,
            ending: None,
        }
    }

    pub fn get(&self, key: &str) -> Option<&serde_json::Value> {
        self.data.get(key)
    }
    pub fn set(&mut self, key: &str, value: serde_json::Value) {
        self.data.insert(key.to_string(), value);
        self.touched.insert(key.to_string());
        self.dirty = true;
        self.destroyed = false;
    }
    pub fn delete(&mut self, key: &str) {
        // Another request may have set it meanwhile.
        self.touched.insert(key.to_string());
        if self.data.remove(key).is_some() {
            self.dirty = true;
        }
    }
    /// The session's id, drawn on first use for a new session (empty until then: most requests never use theirs).
    pub fn id(&mut self) -> &str {
        if self.id.is_empty() {
            self.id = new_id();
        }
        &self.id
    }
    /// The id this session had, if one was drawn, so its stored data can go.
    fn forget_id(&mut self) {
        let id = std::mem::take(&mut self.id);
        if !id.is_empty() {
            self.gone.push(id);
        }
    }
    pub fn regenerate(&mut self, now: i64) {
        self.forget_id();
        self.id = new_id();
        self.other = true;
        self.regenerated = Some(now);
        self.dirty = true;
        self.destroyed = false;
    }
    pub fn destroy(&mut self, now: i64) {
        self.forget_id();
        self.data.clear();
        self.created = now;
        self.active = now;
        self.regenerated = None;
        self.owner = None;
        self.mark = None;
        self.ended = true;
        self.other = true;
        self.destroyed = true;
        self.dirty = false;
    }
    /// Whether this request changed it.
    fn changed(&self) -> bool {
        self.dirty || self.destroyed || !self.gone.is_empty()
    }
    /// Written again once a quarter of the idle time has passed, so busy sessions don't time out.
    fn stale(&self, cfg: &SessionConfig, now: i64) -> bool {
        now - self.active >= (cfg.idle / 4) as i64
    }
    /// Another request ended the session. One that gave it a new id and set values, such as the second of two sign-ins
    /// at the same moment, then has a session of its own: these values, and none of the old one. Not when the visitor
    /// was signed in before: that may have been the sign-out, and it wins.
    fn keep_own(&mut self, own: &Own) -> bool {
        let mut values = own.data.clone();
        values.retain(|key, _| self.touched.contains(key));
        let keeps = self.id != own.read.id && !own.read.signed_in && !values.is_empty();
        if keeps {
            self.data = values;
        }
        keeps
    }
    /// The newest stored data with this request's own changes: the keys it set or deleted, and the values that are not
    /// what it read.
    fn merge(&mut self, own: &Own, mut newest: SessionData) {
        let before = &own.read.data;
        if newest == *before {
            self.data.clone_from(&own.data);
            return;
        }
        for key in self.touched.iter().chain(before.keys()).chain(own.data.keys()) {
            let (value, was) = (own.data.get(key), before.get(key));
            if !self.touched.contains(key) && value == was {
                continue;
            }
            match value {
                Some(value) => newest.insert(key.clone(), value.clone()),
                None => newest.remove(key),
            };
        }
        self.data = newest;
    }
    pub fn auth_age(&self, now: i64) -> Option<i64> {
        self.regenerated.map(|r| now - r)
    }

    /// What to write when the session changed or must be kept alive: the cookie, and the store's changes.
    pub fn commit(&mut self, cfg: &SessionConfig, now: i64) -> Commit {
        let mut out = Commit::default();
        if cfg.stored {
            out.delete = std::mem::take(&mut self.gone);
        }
        out.cookie = self.cookie(cfg, now, &mut out.set);
        out
    }

    fn cookie(
        &mut self,
        cfg: &SessionConfig,
        now: i64,
        set: &mut Option<(String, SessionData, u64)>,
    ) -> Option<String> {
        // The defaults of `cookie_line`: `Path=/; Secure; HttpOnly; SameSite=Lax`, as the TS runtime writes them.
        let line = |value: &str, max_age: i64| {
            cookie_line(
                &cfg.cookie,
                value,
                &crate::js::Value::object([("maxAge", crate::js::Value::Number(max_age as f64))]),
            )
        };
        if self.destroyed {
            return if self.had_cookie { line("", 0) } else { None };
        }
        if self.data.is_empty() && !self.had_cookie {
            return None;
        }
        if !self.dirty && !self.stale(cfg, now) {
            return None;
        }
        self.active = now;
        let left = (self.created + cfg.max_age as i64 - self.active).max(0);
        let mut payload = serde_json::Map::new();
        payload.insert("i".into(), self.id().to_string().into());
        if cfg.stored {
            // The store keeps the data as long as the session can live (a second at least: a TTL of 0 means
            // "forever" to some stores); the cookie carries only the id.
            *set = Some((self.id.clone(), self.data.clone(), (left as u64).min(cfg.idle).max(1)));
            payload.insert("d".into(), serde_json::Value::Object(serde_json::Map::new()));
        } else {
            payload.insert("d".into(), serde_json::Value::Object(self.data.clone()));
        }
        payload.insert("c".into(), self.created.into());
        payload.insert("a".into(), self.active.into());
        if let Some(r) = self.regenerated {
            payload.insert("r".into(), r.into());
        }
        for (key, value) in [("o", &self.owner), ("m", &self.mark)] {
            if let Some(value) = value {
                payload.insert(key.into(), value.as_str().into());
            }
        }
        if cfg.stored {
            payload.insert("s".into(), 1.into());
        }
        let json = serde_json::Value::Object(payload).to_string();
        let sealed = seal(&json, &cfg.secrets, &cfg.cookie)?;
        line(&sealed, left)
    }
}

#[cfg(all(test, feature = "sessions"))]
mod tests {
    use super::*;

    /// Sealed once by the TS runtime (`sealSession`, key `"k" × 32`, cookie `sid`): the formats are one.
    #[test]
    fn opens_a_session_the_ts_runtime_sealed() {
        let sealed = "v1.llzpoP50K6yvwvBDGyoG4wlenp5L4WdAV5OJKpAyhd7ku-BPH_stWAO23K02d5YVYlJxuUjRdjvveIyh1oXKiw2LHSFW";
        let json = open(sealed, &["k".repeat(32)], "sid").expect("opens");
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["d"]["userId"], "u1");
        assert!(open(sealed, &["k".repeat(32)], "other").is_none());
    }

    #[test]
    fn http_dates_match_to_utc_string() {
        assert_eq!(http_date(0.0), "Thu, 01 Jan 1970 00:00:00 GMT");
        assert_eq!(http_date(1_765_621_234_000.0), "Sat, 13 Dec 2025 10:20:34 GMT");
        assert_eq!(http_date(951_782_400_000.0), "Tue, 29 Feb 2000 00:00:00 GMT");
    }

    #[test]
    fn cookie_lines_match_the_typescript_runtime() {
        use crate::js::Value;
        assert_eq!(
            cookie_line("theme", "dark mode", &Value::Undefined).as_deref(),
            Some("theme=dark%20mode; Path=/; Secure; HttpOnly; SameSite=Lax")
        );
        let o = Value::object([
            ("maxAge", Value::Number(60.0)),
            ("sameSite", Value::str("strict")),
            ("httpOnly", Value::Bool(false)),
        ]);
        assert_eq!(cookie_line("a", "1", &o).as_deref(), Some("a=1; Max-Age=60; Path=/; Secure; SameSite=Strict"));
        let none = Value::object([("sameSite", Value::str("none")), ("secure", Value::Bool(false))]);
        assert_eq!(cookie_line("a", "1", &none), None);
        assert_eq!(cookie_line("__Host-a", "1", &Value::object([("domain", Value::str("x.com"))])), None);
        // An empty domain is none.
        let host = Some("__Host-a=1; Path=/; Secure; HttpOnly; SameSite=Lax");
        assert_eq!(cookie_line("__Host-a", "1", &Value::object([("domain", Value::str(""))])).as_deref(), host);
        assert_eq!(cookie_line("bad name", "1", &Value::Undefined), None);
    }

    /// Sealed by the TypeScript runtime (`sealSession`, key `"k" × 32`, cookie `sid`): the formats are one.
    const FROM_TYPESCRIPT: &str = "v1.iByTgot5blZ_31avZ8OOEnh5yFRFvUil4qhzfsAFZY0yxga_JDIqQBhxLRSIPDljuYJWAfanz_9tH-O23EIvSxP-IYtBceylyZ32131I2_zm-X0";

    #[test]
    fn opens_a_session_the_typescript_runtime_sealed() {
        let json = open(FROM_TYPESCRIPT, &["k".repeat(32)], "sid").expect("opens");
        let v: serde_json::Value = serde_json::from_str(&json).expect("json");
        assert_eq!(v["d"]["userId"], "u1");
        assert_eq!(v["c"], 1000);
    }

    #[test]
    fn a_new_session_draws_its_id_on_first_use() {
        let mut fresh = State::fresh(0, false);
        assert!(fresh.id.is_empty(), "drawn before use");
        let id = fresh.id().to_string();
        assert_eq!(id.len(), 22);
        assert_eq!(fresh.id(), id, "the id stays");
        // Ended before an id was drawn: nothing stored under one to remove.
        let mut unused = State::fresh(0, false);
        unused.destroy(1);
        assert!(unused.gone.is_empty() && unused.id.is_empty());
        // Ended after: its id goes, and the next is drawn when used.
        fresh.destroy(1);
        assert_eq!(fresh.gone, vec![id.clone()]);
        assert_ne!(fresh.id(), id);
    }

    #[test]
    fn sessions_time_out_and_commit_when_changed() {
        let cfg = SessionConfig {
            cookie: "sid".into(),
            max_age: 100,
            idle: 40,
            secrets: vec!["k".repeat(32)],
            stored: false,
            dev: false,
        };
        let sealed = seal(r#"{"i":"x","d":{"a":1},"c":1000,"a":1000}"#, &cfg.secrets, "sid").expect("random");
        let live = State::load(Some(&sealed), &cfg, 1010);
        assert!(!live.is_new);
        assert_eq!(live.get("a"), Some(&serde_json::json!(1)));
        // Idle past 40 s, and past the absolute 100 s.
        assert!(State::load(Some(&sealed), &cfg, 1040).is_new);
        assert!(State::load(Some(&sealed), &cfg, 1100).is_new);
        // Unchanged and fresh: nothing to write. Changed: a cookie with what is left of the absolute timeout.
        let mut s = State::load(Some(&sealed), &cfg, 1001);
        assert_eq!(s.commit(&cfg, 1001).cookie, None);
        s.set("b", serde_json::json!("x"));
        let line = s.commit(&cfg, 1001).cookie.expect("cookie");
        assert!(line.starts_with("sid=v1."));
        assert!(line.ends_with("; Max-Age=99; Path=/; Secure; HttpOnly; SameSite=Lax"));
        // Destroyed: expired in the browser.
        s.destroy(1002);
        assert_eq!(
            s.commit(&cfg, 1002).cookie.as_deref(),
            Some("sid=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax")
        );
        // No cookie and nothing set: no cookie.
        let mut fresh = State::load(None, &cfg, 1000);
        assert_eq!(fresh.commit(&cfg, 1000).cookie, None);
        fresh.regenerate(1000);
        assert_eq!(fresh.auth_age(1005), Some(5));
    }

    #[test]
    fn a_session_that_no_cookie_can_hold_is_an_error_that_says_what_is_in_it() {
        let cfg = |dev| SessionConfig {
            cookie: "sid".into(),
            max_age: 86_400,
            idle: 1800,
            secrets: vec!["k".repeat(32)],
            stored: false,
            dev,
        };
        let save = |length: usize| {
            let state = Mutex::new(State::fresh(1_000_000_000, false));
            state.lock().unwrap().set("userId", "u1".into());
            state.lock().unwrap().set("about", "x".repeat(length).into());
            futures_executor::block_on(save(&state, &cfg(false), None, 1_000_000_000))
        };
        // 4,096 bytes of name and value: `sid`, `v1.` and 12 + 16 bytes more than the JSON, as base64.
        let room = (4096 - "sid".len() - "v1.".len()) * 3 / 4 - 12 - 16;
        let rest = r#"{"i":"","d":{"userId":"u1","about":""},"c":1000000000,"a":1000000000}"#.len() + 22;
        assert!(save(room - rest).unwrap().is_some_and(|line| line.starts_with("sid=v1.")));
        let message = save(room - rest + 1).unwrap_err().to_string();
        let about = room - rest + 3;
        assert!(
            message.contains(&format!(
                "a cookie of 4097 bytes, and browsers take 4096 at most. Its largest values: `about` ({about} bytes), \
                 `userId` (4 bytes)"
            )),
            "{message}"
        );
        // In development the log says it before that, once, and the cookie is sent.
        let data = SessionData::from_iter([("about".to_string(), "x".into())]);
        let line = format!("sid={}; Path=/", "v".repeat(3000));
        assert_eq!([false, true, true].map(|dev| too_large(&line, &data, dev)), [None, None, None]);
    }

    #[test]
    fn b64url_round_trips() {
        for n in 0..40 {
            let bytes: Vec<u8> = (0..n).map(|i| (i * 37 + 11) as u8).collect();
            assert_eq!(unb64url(&b64url(&bytes)).as_deref(), Some(bytes.as_slice()));
        }
        assert_eq!(b64url(b"hi?"), "aGk_");
        assert_eq!(unb64url("a!b"), None);
    }

    #[test]
    fn seals_and_opens_with_any_listed_key() {
        assert_eq!(seal("{}", &[], "s"), None);
        let old = "o".repeat(32);
        let new = "n".repeat(32);
        let sealed = seal(r#"{"i":"x","d":{},"c":1,"a":1}"#, std::slice::from_ref(&old), "s").expect("random bytes");
        assert_eq!(open(&sealed, &[new.clone(), old.clone()], "s").as_deref(), Some(r#"{"i":"x","d":{},"c":1,"a":1}"#));
        assert_eq!(open(&sealed, &[new], "s"), None);
        // Bound to the cookie's name.
        assert_eq!(open(&sealed, &[old], "other"), None);
        assert_eq!(open("v2.abc", &["k".repeat(32)], "s"), None);
    }
}
