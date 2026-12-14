//! `ctx.session` (RFC 0018): the same encrypted cookie the TypeScript runtime reads and writes.
//!
//! `v1.` + base64url(12-byte IV ‖ AES-256-GCM ciphertext of the JSON payload), the key HKDF-SHA256 of a secret
//! (salt `fyrqo/session`, info `aes-256-gcm`), the cookie's name as additional data. The first secret encrypts;
//! any secret decrypts.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use sha2::Sha256;
use std::sync::{Arc, PoisonError, RwLock};

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// base64url without padding.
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

fn cipher(secret: &str) -> Aes256Gcm {
    // The salt is public by design (RFC 5869, section 3.1: it separates this use of the key from any other); the
    // secret is the key from the environment. The TS runtime uses the same salt, so either opens the other's cookies.
    let hk = Hkdf::<Sha256>::new(Some(b"fyrqo/session"), secret.as_bytes());
    let mut key = [0u8; 32];
    // 32 bytes is far below HKDF-SHA256's limit (8160): this can't fail.
    let _ = hk.expand(b"aes-256-gcm", &mut key);
    Aes256Gcm::new(&key.into())
}

/// The ciphers of `secrets`, derived once: HKDF and the AES key schedule are most of the cost of opening a cookie,
/// and the keys change only with the environment. One entry, replaced when the keys rotate.
fn ciphers(secrets: &[String]) -> Arc<[Aes256Gcm]> {
    /// The secrets, and their ciphers in the same order.
    type Keys = (Vec<String>, Arc<[Aes256Gcm]>);
    static KEYS: RwLock<Option<Keys>> = RwLock::new(None);
    if let Some((known, ciphers)) = &*KEYS.read().unwrap_or_else(PoisonError::into_inner)
        && known == secrets
    {
        return ciphers.clone();
    }
    let made: Arc<[Aes256Gcm]> = secrets.iter().map(|s| cipher(s)).collect();
    *KEYS.write().unwrap_or_else(PoisonError::into_inner) = Some((secrets.to_vec(), made.clone()));
    made
}

/// Encrypts a session's JSON for the cookie `name` with the first of `secrets` (the others still open older
/// cookies); `None` without a key, or when no random bytes are available.
pub fn seal(json: &str, secrets: &[String], name: &str) -> Option<String> {
    let mut iv = [0u8; 12];
    if !crate::random::fill(&mut iv) {
        return None;
    }
    let data = ciphers(secrets)
        .first()?
        .encrypt(&Nonce::from(iv), Payload { msg: json.as_bytes(), aad: name.as_bytes() })
        .ok()?;
    let mut out = iv.to_vec();
    out.extend_from_slice(&data);
    Some(format!("v1.{}", b64url(&out)))
}

/// Decrypts a cookie value with any of `secrets`: its JSON, or `None`.
pub fn open(value: &str, secrets: &[String], name: &str) -> Option<String> {
    let bytes = unb64url(value.strip_prefix("v1.")?)?;
    if bytes.len() < 12 + 16 {
        return None;
    }
    let (iv, data) = bytes.split_at(12);
    let iv = Nonce::try_from(iv).ok()?;
    ciphers(secrets).iter().find_map(|cipher| {
        let plain = cipher.decrypt(&iv, Payload { msg: data, aad: name.as_bytes() }).ok()?;
        String::from_utf8(plain).ok()
    })
}

/// Session settings, resolved (the keys read from the environment).
#[derive(Clone, Debug)]
pub struct SessionConfig {
    pub cookie: String,
    pub max_age: u64,
    pub idle: u64,
    pub secrets: Vec<String>,
    /// `store: 'kv'`: the data in `ctx.kv`, only the id in the cookie.
    pub store_kv: bool,
}

static DEV_SECRET: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// `app.session` with its defaults, and the keys from the platform's environment (`secretEnv`). In `fyrqo dev`
/// without keys, one for this process; in production, an error that says what to set.
pub fn config(
    options: &crate::spec::SessionOptions,
    dev: bool,
    platform: &dyn crate::Platform,
) -> Result<SessionConfig, String> {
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
        store_kv: options.store.as_ref().map_or(d::SESSION_STORE, |s| s.as_str()) == "kv",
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
}

/// What a commit writes: the `Set-Cookie` line, and for `store: 'kv'` the store's changes.
#[derive(Debug, Default)]
pub struct Commit {
    pub cookie: Option<String>,
    /// The key, the data and its time to live (seconds).
    pub set: Option<(String, serde_json::Value, u64)>,
    pub delete: Vec<String>,
}

/// The `ctx.kv` key of a stored session's data.
pub fn store_key(id: &str) -> String {
    format!("{}{id}", crate::defaults::SESSION_KV_PREFIX)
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
            (!expired).then_some((id, data, created, active, regenerated, stored))
        });
        match live {
            Some((id, data, created, active, regenerated, stored)) => State {
                stored,
                gone: Vec::new(),
                id,
                data,
                created,
                active,
                regenerated,
                is_new: false,
                dirty: false,
                destroyed: false,
                had_cookie: true,
            },
            None => State::fresh(now, raw.is_some()),
        }
    }

    /// A new session: no cookie, one that didn't open or timed out, or stored data that is gone.
    pub fn fresh(now: i64, had_cookie: bool) -> State {
        State {
            stored: false,
            gone: Vec::new(),
            id: String::new(),
            data: serde_json::Map::new(),
            created: now,
            active: now,
            regenerated: None,
            is_new: true,
            dirty: false,
            destroyed: false,
            had_cookie,
        }
    }

    pub fn get(&self, key: &str) -> Option<&serde_json::Value> {
        self.data.get(key)
    }
    pub fn set(&mut self, key: &str, value: serde_json::Value) {
        self.data.insert(key.to_string(), value);
        self.dirty = true;
        self.destroyed = false;
    }
    pub fn delete(&mut self, key: &str) {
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
        self.destroyed = true;
        self.dirty = false;
    }
    pub fn auth_age(&self, now: i64) -> Option<i64> {
        self.regenerated.map(|r| now - r)
    }

    /// What to write when the session changed or must be kept alive: the cookie, and the store's changes.
    pub fn commit(&mut self, cfg: &SessionConfig, now: i64) -> Commit {
        let mut out = Commit::default();
        if cfg.store_kv {
            out.delete = self.gone.drain(..).map(|id| store_key(&id)).collect();
        }
        out.cookie = self.cookie(cfg, now, &mut out.set);
        out
    }

    fn cookie(
        &mut self,
        cfg: &SessionConfig,
        now: i64,
        set: &mut Option<(String, serde_json::Value, u64)>,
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
        let stale = now - self.active >= (cfg.idle / 4) as i64;
        if !self.dirty && !stale {
            return None;
        }
        self.active = now;
        let left = (self.created + cfg.max_age as i64 - self.active).max(0);
        let mut payload = serde_json::Map::new();
        payload.insert("i".into(), self.id().to_string().into());
        let data = serde_json::Value::Object(self.data.clone());
        if cfg.store_kv {
            // The store keeps the data as long as the session can live; the cookie carries only the id.
            *set = Some((store_key(&self.id), data, (left as u64).min(cfg.idle)));
            payload.insert("d".into(), serde_json::Value::Object(serde_json::Map::new()));
        } else {
            payload.insert("d".into(), data);
        }
        payload.insert("c".into(), self.created.into());
        payload.insert("a".into(), self.active.into());
        if let Some(r) = self.regenerated {
            payload.insert("r".into(), r.into());
        }
        if cfg.store_kv {
            payload.insert("s".into(), 1.into());
        }
        let json = serde_json::Value::Object(payload).to_string();
        let sealed = seal(&json, &cfg.secrets, &cfg.cookie)?;
        line(&sealed, left)
    }
}

/// `Thu, 01 Jan 1970 00:00:00 GMT` for a time in milliseconds (what `Date.prototype.toUTCString` gives).
pub fn http_date(ms: f64) -> String {
    const DAYS: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let secs = (ms / 1000.0).floor() as i64;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{}, {d:02} {} {y:04} {:02}:{:02}:{:02} GMT",
        DAYS[days.rem_euclid(7) as usize],
        MONTHS[(m - 1) as usize],
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

fn capital(s: &str) -> String {
    let mut c = s.chars();
    c.next().map_or_else(String::new, |f| f.to_ascii_uppercase().to_string() + c.as_str())
}

/// A `Set-Cookie` value, as `ctx.cookies.set` writes it on the TypeScript runtime; `None` (with a message on
/// stderr) for a cookie browsers would refuse.
pub fn cookie_line(name: &str, value: &str, options: &crate::js::Value) -> Option<String> {
    use crate::js::Value;
    let opt = |k: &str| match options.get(k) {
        Value::Undefined | Value::Null => None,
        v => Some(v),
    };
    let flag = |k: &str, default: bool| opt(k).map_or(default, |v| v.truthy());
    let same_site = opt("sameSite").map_or_else(|| "lax".to_string(), |v| v.to_js_string());
    let secure = flag("secure", true);
    let path = opt("path").map_or_else(|| "/".to_string(), |v| v.to_js_string());
    let domain = opt("domain").map(|v| v.to_js_string());
    let refuse = |why: &str| {
        eprintln!("[fyrqo] cookie {name}: {why}");
        None
    };
    if !crate::http_rules::is_cookie_name(name) {
        return refuse("invalid name");
    }
    if same_site == "none" && !secure {
        return refuse("SameSite=None needs Secure");
    }
    if name.starts_with("__Host-") && (!secure || domain.is_some() || path != "/") {
        return refuse("a __Host- cookie needs Secure, Path=/ and no Domain");
    }
    if name.starts_with("__Secure-") && !secure {
        return refuse("a __Secure- cookie needs Secure");
    }
    let mut out = format!("{name}={}", crate::router::encode_uri_component(value));
    if let Some(v) = opt("maxAge") {
        out += &format!("; Max-Age={}", v.to_number().floor() as i64);
    }
    if let Some(v) = opt("expires") {
        out += &format!("; Expires={}", http_date(v.to_number()));
    }
    if let Some(d) = &domain {
        out += &format!("; Domain={d}");
    }
    out += &format!("; Path={path}");
    if secure {
        out += "; Secure";
    }
    if flag("httpOnly", true) {
        out += "; HttpOnly";
    }
    out += &format!("; SameSite={}", capital(&same_site));
    if flag("partitioned", false) {
        out += "; Partitioned";
    }
    if let Some(p) = opt("priority") {
        out += &format!("; Priority={}", capital(&p.to_js_string()));
    }
    Some(out)
}

#[cfg(test)]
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
            store_kv: false,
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
