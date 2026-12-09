//! `ctx.kv` and `ctx.db`: the storage interfaces portable server code uses, identical on the TS
//! and Rust runtimes. Drivers: in-memory KV here; SQLite (KV and database) in `fyrqo-server`.

use crate::js::Value;
use crate::{BoxFuture, MaybeSend, MaybeSync, Result};
use std::collections::HashMap;
use std::sync::Mutex;

/// Key-value storage: values are JSON, with an optional time to live (seconds).
pub trait KvStore: MaybeSend + MaybeSync {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Value>>;
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, ttl: Option<f64>) -> BoxFuture<'a, Result<()>>;
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>>;
}

/// A SQL database: `?` placeholders, rows as objects (column order kept).
pub trait Database: MaybeSend + MaybeSync {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Vec<Value>>>;
    /// Runs a statement: `{ changes, lastInsertRowid }`.
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>>;
}

/// Files by key (`ctx.files`): R2 on Workers (`fyrqo-worker`), a folder on servers
/// (`fyrqo-server`). Compiled TS reads and writes text bodies.
pub trait FileStore: MaybeSend + MaybeSync {
    /// The body as text, or `None`.
    fn get_text<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Option<String>>>;
    /// Stores `body`; `content_type` is kept for serving it.
    fn put<'a>(&'a self, key: &'a str, body: &'a str, content_type: Option<&'a str>) -> BoxFuture<'a, Result<()>>;
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>>;
    /// Keys starting with `prefix`, sorted.
    fn list<'a>(&'a self, prefix: &'a str) -> BoxFuture<'a, Result<Vec<String>>>;
}

/// Folder that keeps content types next to the files (as `@fyrqo/data`'s `fsFiles` does).
pub const FILES_META_DIR: &str = ".fyrqo-meta";

/// A key that stays inside the store's folder: no `..`, absolute paths, backslashes, NUL, empty
/// segments, or the metadata folder (the same rules as `@fyrqo/data`).
pub fn safe_key(key: &str) -> Result<&str> {
    let bad = key.is_empty()
        || key.starts_with('/')
        || key.contains('\\')
        || key.contains('\0')
        || key.split('/').any(|s| s.is_empty() || s == "." || s == ".." || s == FILES_META_DIR);
    if bad { Err(crate::other(format!("ctx.files: invalid key {key:?}"))) } else { Ok(key) }
}

fn now_ms() -> f64 {
    crate::platform::current().map_or(0.0, |p| p.now_ms())
}

/// Seconds to live from `{ ttl }` options.
pub fn ttl_of(options: &Value) -> Option<f64> {
    match options.get("ttl") {
        Value::Number(n) if n.is_finite() && n > 0.0 => Some(n),
        _ => None,
    }
}

/// When a value set now with `ttl` seconds expires (ms since the epoch).
pub fn expires_at(ttl: Option<f64>) -> Option<f64> {
    ttl.map(|t| now_ms() + t * 1000.0)
}

/// Whether a value with this expiry is gone.
pub fn expired(expires: Option<f64>) -> bool {
    expires.is_some_and(|e| e <= now_ms())
}

/// Values are stored as JSON text, so a read returns a fresh copy (like the TS stores).
pub fn encode(value: &Value) -> Result<String> {
    value.to_json().ok_or_else(|| crate::other("ctx.kv: the value is not JSON-serializable"))
}

pub fn decode(text: &str) -> Result<Value> {
    Ok(crate::js::parse(text)?)
}

/// KV in memory, per process.
#[derive(Default)]
pub struct MemoryKv {
    map: Mutex<HashMap<String, (String, Option<f64>)>>,
}

impl MemoryKv {
    pub fn new() -> MemoryKv {
        MemoryKv::default()
    }
}

impl KvStore for MemoryKv {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Value>> {
        let found = self.map.lock().ok().and_then(|mut m| match m.get(key) {
            Some((_, e)) if expired(*e) => {
                m.remove(key);
                None
            }
            Some((v, _)) => Some(v.clone()),
            None => None,
        });
        Box::pin(async move { found.map_or(Ok(Value::Null), |t| decode(&t)) })
    }
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, ttl: Option<f64>) -> BoxFuture<'a, Result<()>> {
        let r = encode(value).map(|text| {
            if let Ok(mut m) = self.map.lock() {
                m.insert(key.to_string(), (text, expires_at(ttl)));
            }
        });
        Box::pin(async move { r })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>> {
        if let Ok(mut m) = self.map.lock() {
            m.remove(key);
        }
        Box::pin(async { Ok(()) })
    }
}

pub use crate::spec::{DataOptions, Driver, DriverOptions};
