//! `ctx.kv`, `ctx.db` and `ctx.files`: the storage interfaces portable server code uses, identical on the TS
//! and Rust runtimes. Drivers: in-memory KV here; SQLite (KV and database) and a folder of files in
//! `fyrqo-server`; Workers KV, D1 and R2 in `fyrqo-worker`.
//!
//! A driver of your own implements a trait and is given to the app: `App::builder().db(Arc::new(MyDb))`, or a
//! named store with `.named_db("analytics", …)`. [`conformance`] checks it behaves as the built-in ones do.

pub mod conformance;
mod pace;
pub(crate) use pace::{paced, too_soon};

use crate::cache::locked;
use crate::defaults as d;
use crate::js::Value;
use crate::{BoxFuture, MaybeSend, MaybeSync, Result};
use futures_util::future::{Either, select};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

/// Key-value storage: values are JSON, with an optional time to live (seconds).
pub trait KvStore: MaybeSend + MaybeSync {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Value>>;
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, ttl: Option<f64>) -> BoxFuture<'a, Result<()>>;
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>>;
    /// Drivers shared across processes can override this with one atomic storage operation.
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn increment<'a>(&'a self, key: &'a str, ttl: u64) -> BoxFuture<'a, Result<u64>> {
        Box::pin(async move {
            let _turn = write_lock(key).await;
            let count = counted(&self.get(key).await?).saturating_add(1);
            self.set(key, &Value::Number(count as f64), Some(ttl as f64)).await?;
            Ok(count)
        })
    }
    /// Whether `increment` can count each request of a rate limit. Without it (Workers KV), the server goes by what it
    /// counted itself, and the store brings what the others counted.
    #[doc(hidden)]
    fn counts(&self) -> bool {
        true
    }
    /// Whether it is in this process's memory: a restart empties it, and no other process sees it.
    #[doc(hidden)]
    fn in_memory(&self) -> bool {
        false
    }
}

/// The count a store holds: 0 for anything else.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub(crate) fn counted(value: &Value) -> u64 {
    let n = value.to_number();
    if n.is_finite() && n > 0.0 { n as u64 } else { 0 }
}

/// A turn to write: the next one's when it drops, or once it has taken too long.
#[allow(dead_code)] // Held, never read.
pub(crate) struct WriteTurn {
    lease: Option<Lease>,
    /// Wakes the next one, where requests can wait for each other.
    lock: Option<futures_util::lock::MutexGuard<'static, ()>>,
}

/// What a turn is held by: whoever comes next goes on after `until` (ms), also when nobody ends it.
struct Lease {
    slot: usize,
    until: f64,
}

/// Until when each lease is held; 0 when it is free.
static LEASES: std::sync::Mutex<[f64; 256]> = std::sync::Mutex::new([0.0; 256]);

#[allow(clippy::cast_precision_loss)]
const TURN: f64 = crate::defaults::WRITE_TURN_TIMEOUT as f64;

/// How long a lease until `until` still counts (ms): never more than its time, also when the clock was set back.
fn rest(until: f64, now: f64) -> f64 {
    if until > now + TURN { 0.0 } else { (until - now).max(0.0) }
}

impl Lease {
    /// The lease, or how long it is held yet (ms).
    fn ask(platform: &dyn crate::Platform, slot: usize) -> std::result::Result<Lease, f64> {
        let (now, mut held) = (platform.now_ms(), LEASES.lock().unwrap_or_else(std::sync::PoisonError::into_inner));
        let rest = rest(held[slot], now);
        if rest > 0.0 {
            return Err(rest);
        }
        held[slot] = now + TURN;
        Ok(Lease { slot, until: held[slot] })
    }

    async fn take(platform: &dyn crate::Platform, slot: usize) -> Lease {
        crate::platform::look_for(platform, crate::platform::TURN_PAUSE, || Lease::ask(platform, slot).ok()).await
    }
}

impl Drop for Lease {
    #[allow(clippy::float_cmp)] // The very number it wrote.
    fn drop(&mut self) {
        let mut held = LEASES.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if held[self.slot] == self.until {
            held[self.slot] = 0.0;
        }
    }
}

/// Bound lock memory independently of the number of visitors. No lock on ordinary KV reads. Nobody waits longer than
/// `WRITE_TURN_TIMEOUT` for one who has the turn.
pub(crate) async fn write_lock(key: &str) -> WriteTurn {
    use futures_util::lock::Mutex;
    use std::hash::{BuildHasher, RandomState};
    use std::sync::OnceLock;
    static KEYS: OnceLock<RandomState> = OnceLock::new();
    static LOCKS: OnceLock<[Mutex<()>; 256]> = OnceLock::new();
    let slot = usize::from(KEYS.get_or_init(RandomState::new).hash_one(key).to_le_bytes()[0]);
    let lock = || &LOCKS.get_or_init(|| std::array::from_fn(|_| Mutex::new(())))[slot];
    let Some(platform) = crate::platform::current() else {
        return WriteTurn { lease: None, lock: Some(lock().lock().await) };
    };
    if platform.io_per_request() {
        return WriteTurn { lease: Some(Lease::take(&*platform, slot).await), lock: None };
    }
    let lock = match Lease::ask(&*platform, slot) {
        Ok(lease) => return WriteTurn { lease: Some(lease), lock: lock().try_lock() },
        Err(rest) => {
            // Who has the turn wakes the next one. When it takes too long, those who wait go on one after another.
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let late = platform.sleep(rest.ceil() as u64);
            match select(lock().lock(), late).await {
                Either::Left((lock, _)) => Some(lock),
                Either::Right(_) => None,
            }
        }
    };
    WriteTurn { lease: Some(Lease::take(&*platform, slot).await), lock }
}

/// One statement of a [`Database::batch`]: SQL with `?` placeholders, and its values.
#[derive(Clone, Debug)]
pub struct SqlStatement {
    pub sql: String,
    pub params: Vec<Value>,
}

/// The body of a [`Database::transaction`]: it runs its statements on the handle it is given (`tx`), and what it
/// returns is the transaction's value. `Ok` commits; `Err` rolls back.
#[cfg(not(target_arch = "wasm32"))]
pub type TxBody<'a> = Box<dyn FnOnce(Arc<dyn Database>) -> BoxFuture<'a, Result<Value>> + Send + 'a>;
/// The body of a [`Database::transaction`] (Workers: single-threaded).
#[cfg(target_arch = "wasm32")]
pub type TxBody<'a> = Box<dyn FnOnce(Arc<dyn Database>) -> BoxFuture<'a, Result<Value>> + 'a>;

/// A SQL database: `?` placeholders, rows as objects (column order kept). `transaction`, `batch` and `dialect` are
/// optional, as on the TS runtime: a driver without one returns `None`.
pub trait Database: MaybeSend + MaybeSync {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Vec<Value>>>;
    /// Runs a statement: `{ changes, lastInsertRowid }`.
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>>;
    /// The SQL it speaks (`sqlite`, `postgres`…), for a query builder on top.
    fn dialect(&self) -> Option<&str> {
        None
    }
    /// Runs statements in order, atomically (all or none): one `{ changes, lastInsertRowid, rows }` each.
    fn batch<'a>(&'a self, statements: &'a [SqlStatement]) -> Option<BoxFuture<'a, Result<Vec<Value>>>> {
        let _ = statements;
        None
    }
    /// Runs `body` in a transaction: committed when it returns `Ok`, rolled back on `Err` (which goes on). Other
    /// statements on this database never land inside it.
    fn transaction<'a>(&'a self, body: TxBody<'a>) -> Option<BoxFuture<'a, Result<Value>>> {
        let _ = body;
        None
    }
}

/// `{ changes, lastInsertRowid }`, as `run` returns it.
pub fn run_result(changes: f64, last_insert_rowid: f64) -> Value {
    Value::object([("changes", Value::Number(changes)), ("lastInsertRowid", Value::Number(last_insert_rowid))])
}

/// `{ changes, lastInsertRowid, rows }`, as `batch` returns it for each statement: `rows` are those of a `SELECT` or a
/// `RETURNING`, else none.
pub fn batch_result(changes: f64, last_insert_rowid: f64, rows: Vec<Value>) -> Value {
    Value::object([
        ("changes", Value::Number(changes)),
        ("lastInsertRowid", Value::Number(last_insert_rowid)),
        ("rows", Value::array(rows)),
    ])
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

/// The value of `key` as it is stored: JSON text, so a read returns a fresh copy (like the TS stores).
pub fn encode(key: &str, value: &Value) -> Result<String> {
    let refused = || format!("ctx.kv.set({}): the value is not JSON-serializable", crate::js::stringify(key));
    value.to_json().ok_or_else(|| crate::other(refused()))
}

pub fn decode(text: &str) -> Result<Value> {
    Ok(crate::js::parse(text)?)
}

/// The answers to idempotency keys. Clients choose the keys, so any number of them can come: the oldest are dropped
/// first.
#[derive(Default)]
struct Answers {
    kept: HashMap<Arc<str>, Answer>,
    /// The keys by when they were written.
    order: BTreeMap<u64, Arc<str>>,
    written: u64,
    /// The last one looked at for its expiry.
    looked: u64,
    bytes: u64,
    /// The first one that had to go is told.
    told: bool,
}

struct Answer {
    text: String,
    expires: Option<f64>,
    number: u64,
}

impl Answers {
    fn get(&mut self, key: &str) -> Option<String> {
        if self.kept.get(key).is_some_and(|answer| expired(answer.expires)) {
            self.delete(key);
        }
        self.kept.get(key).map(|answer| answer.text.clone())
    }

    fn delete(&mut self, key: &str) {
        if let Some(answer) = self.kept.remove(key) {
            self.order.remove(&answer.number);
            self.bytes -= (key.len() + answer.text.len()) as u64;
        }
    }

    fn set(&mut self, key: &str, text: String, ttl: Option<f64>) {
        // Faster than they come.
        for _ in 0..2 {
            let next = self.order.range(self.looked + 1..).next().map(|(number, key)| (*number, key.clone()));
            self.looked = next.as_ref().map_or(0, |(number, _)| *number);
            if let Some((_, key)) = next.filter(|(_, key)| self.kept.get(key).is_some_and(|a| expired(a.expires))) {
                self.delete(&key);
            }
        }
        // Written again, it is the newest.
        self.delete(key);
        let bytes = (key.len() + text.len()) as u64;
        let fits = bytes <= d::IDEMPOTENCY_MAX_BYTES;
        let mut full = !fits;
        while fits
            && (self.kept.len() as u64 >= d::IDEMPOTENCY_MAX_ENTRIES || self.bytes + bytes > d::IDEMPOTENCY_MAX_BYTES)
        {
            full = true;
            let Some((_, oldest)) = self.order.pop_first() else { break };
            self.delete(&oldest);
        }
        if fits {
            self.written += 1;
            self.bytes += bytes;
            let key: Arc<str> = key.into();
            self.order.insert(self.written, key.clone());
            self.kept.insert(key, Answer { text, expires: expires_at(ttl), number: self.written });
        }
        if full && !std::mem::replace(&mut self.told, true) {
            eprintln!(
                "[fyrqo] ctx.kv in memory has no room for more Idempotency-Keys, so the oldest are dropped before their `ttl` and a repeat of one runs again. Keep them in a stored driver (`data.kv`), and limit such routes with `rateLimit`."
            );
        }
    }
}

/// In how many parts [`MemoryKv`] keeps its values: whoever sweeps one, or makes it larger, holds up few others.
const PARTS: usize = 64;

/// One part of the values, each with the time when it expires.
#[derive(Default)]
struct Part {
    map: HashMap<String, (String, Option<f64>)>,
    /// With so many the next one takes out those that have expired.
    sweep_at: usize,
}

impl Part {
    fn keep(&mut self, key: &str, text: String, ttl: Option<f64>) {
        // Amortize the sweep across insertions without a timer or an unbounded expiry queue.
        if self.map.len() >= self.sweep_at {
            let now = now_ms();
            self.map.retain(|_, (_, expiry)| expiry.is_none_or(|t| t > now));
            self.sweep_at = self.map.len().saturating_mul(2).max(1);
        }
        self.map.insert(key.to_string(), (text, expires_at(ttl)));
    }
}

/// KV in memory, per process.
pub struct MemoryKv {
    parts: [Mutex<Part>; PARTS],
    /// Which part a key is in.
    hasher: std::hash::RandomState,
    answers: Mutex<Answers>,
}

impl Default for MemoryKv {
    fn default() -> MemoryKv {
        let parts = std::array::from_fn(|_| Mutex::default());
        MemoryKv { parts, hasher: std::hash::RandomState::new(), answers: Mutex::default() }
    }
}

impl MemoryKv {
    pub fn new() -> MemoryKv {
        MemoryKv::default()
    }

    /// Where `key` is when it is an answer to an idempotency key.
    fn answers(&self, key: &str) -> Option<std::sync::MutexGuard<'_, Answers>> {
        key.starts_with(d::IDEMPOTENCY_KV_PREFIX).then(|| locked(&self.answers))
    }

    /// Counts one more under `key` in one step: after `found` when others counted further.
    #[allow(clippy::cast_precision_loss)]
    pub(crate) fn count(&self, key: &str, found: u64, ttl: u64) -> u64 {
        let mut part = self.part(key);
        let own = part.map.get(key).filter(|(_, expiry)| !expired(*expiry)).and_then(|(text, _)| decode(text).ok());
        let count = own.map_or(0, |own| counted(&own)).max(found).saturating_add(1);
        part.keep(key, count.to_string(), Some(ttl as f64));
        count
    }

    fn part(&self, key: &str) -> std::sync::MutexGuard<'_, Part> {
        use std::hash::BuildHasher;
        #[allow(clippy::cast_possible_truncation)]
        let at = self.hasher.hash_one(key) as usize % PARTS;
        locked(&self.parts[at])
    }
}

impl KvStore for MemoryKv {
    fn in_memory(&self) -> bool {
        true
    }
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Value>> {
        let found = match self.answers(key) {
            Some(mut answers) => answers.get(key),
            None => {
                let mut part = self.part(key);
                match part.map.get(key) {
                    Some((_, e)) if expired(*e) => {
                        part.map.remove(key);
                        None
                    }
                    Some((v, _)) => Some(v.clone()),
                    None => None,
                }
            }
        };
        Box::pin(async move { found.map_or(Ok(Value::Null), |t| decode(&t)) })
    }
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, ttl: Option<f64>) -> BoxFuture<'a, Result<()>> {
        let r = encode(key, value).map(|text| {
            if let Some(mut answers) = self.answers(key) {
                answers.set(key, text, ttl);
            } else {
                self.part(key).keep(key, text, ttl);
            }
        });
        Box::pin(async move { r })
    }
    fn increment<'a>(&'a self, key: &'a str, ttl: u64) -> BoxFuture<'a, Result<u64>> {
        let count = self.count(key, 0, ttl);
        Box::pin(async move { Ok(count) })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>> {
        if let Some(mut answers) = self.answers(key) {
            answers.delete(key);
        } else {
            self.part(key).map.remove(key);
        }
        Box::pin(async { Ok(()) })
    }
}

pub use crate::spec::{DataOptions, Driver, DriverOptions};

/// The named stores of an app: `ctx.kvs.<name>` and `ctx.dbs.<name>` (`data.kvs`, `data.dbs`, or your own).
#[derive(Clone, Default)]
pub struct Named {
    pub kvs: indexmap::IndexMap<String, Arc<dyn KvStore>>,
    pub dbs: indexmap::IndexMap<String, Arc<dyn Database>>,
    /// How the app's sessions live: every context that has the stores can end the sessions of a person.
    pub(crate) sessions: crate::session::Life,
}

/// Refuses arrays and objects among a statement's parameters, as every SQLite driver does (D1 too): stored as
/// JSON text without a word, they would not be what the query compares with.
pub fn scalars(params: &[Value]) -> Result<()> {
    if params.iter().any(|v| matches!(v, Value::Array(_) | Value::Object(_) | Value::Url(_))) {
        return Err(crate::other("SQLite parameters must be scalar. Encode arrays and objects as JSON first."));
    }
    Ok(())
}

/// A KV store as compiled TS calls it: `Value` arguments, JS results.
pub struct KvCalls<'a>(pub &'a dyn KvStore);

impl KvCalls<'_> {
    /// `await kv.get(key)`: the value, or `null`, also with a driver that gives `undefined` for a key it lacks.
    pub async fn get(&self, key: &Value) -> Result<Value> {
        Ok(match self.0.get(&key.to_js_string()).await? {
            Value::Undefined => Value::Null,
            value => value,
        })
    }
    /// `await kv.set(key, value, { ttl })`.
    pub async fn set(&self, key: &Value, value: &Value, options: &Value) -> Result<Value> {
        self.0.set(&key.to_js_string(), value, ttl_of(options)).await?;
        Ok(Value::Undefined)
    }
    /// `await kv.delete(key)`.
    pub async fn delete(&self, key: &Value) -> Result<Value> {
        self.0.delete(&key.to_js_string()).await?;
        Ok(Value::Undefined)
    }
}

/// A database as compiled TS calls it.
pub struct DbCalls<'a>(pub &'a dyn Database);

impl DbCalls<'_> {
    /// `await db.query(sql, params)`: rows.
    pub async fn query(&self, sql: &Value, params: &Value) -> Result<Value> {
        Ok(Value::array(self.0.query(&sql.to_js_string(), params.items()).await?))
    }
    /// `await db.run(sql, params)`: `{ changes, lastInsertRowid }`.
    pub async fn run(&self, sql: &Value, params: &Value) -> Result<Value> {
        self.0.run(&sql.to_js_string(), params.items()).await
    }
    /// `await db.batch([{ sql, params }, …])`: one `{ changes, lastInsertRowid, rows }` per statement. A driver without
    /// batches fails as calling the missing method does in TS.
    pub async fn batch(&self, statements: &Value) -> Result<Value> {
        let statements: Vec<SqlStatement> = statements
            .items()
            .iter()
            .map(|s| SqlStatement { sql: s.get("sql").to_js_string(), params: s.get("params").items().to_vec() })
            .collect();
        match self.0.batch(&statements) {
            Some(run) => Ok(Value::array(run.await?)),
            None => Err(crate::other("ctx.db.batch is not a function: this driver has no batches")),
        }
    }
    /// `db.dialect`: its name, or `undefined`.
    pub fn dialect(&self) -> Value {
        self.0.dialect().map_or(Value::Undefined, Value::from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_executor::block_on;

    #[test]
    fn memory_drops_what_has_expired_as_more_comes() {
        let kv = MemoryKv::new();
        let set = |key: String, ttl: f64| block_on(kv.set(&key, &Value::str("x"), Some(ttl))).unwrap();
        (0..10_000).for_each(|n| set(format!("over:{n}"), -1.0));
        set("stays".into(), 60.0);
        (0..10_000).for_each(|n| set(format!("later:{n}"), -1.0));
        let kept: usize = kv.parts.iter().map(|part| locked(part).map.len()).sum();
        assert!(kept < 1000, "{kept}");
        assert_eq!(block_on(kv.get("stays")).unwrap().to_js_string(), "x");
        assert_eq!((kv.count("n", 0, 60), kv.count("n", 5, 60), kv.count("n", 0, 60)), (1, 6, 7));
        block_on(kv.delete("stays")).unwrap();
        assert!(block_on(kv.get("stays")).unwrap().is_nullish());
    }

    #[test]
    fn memory_keeps_the_newest_answers_to_idempotency_keys_and_all_that_is_not_one() {
        let kv = MemoryKv::new();
        let id = |n: &str| format!("{}:{n}", d::IDEMPOTENCY_KV_PREFIX);
        let set = |key: &str, value: &str| block_on(kv.set(key, &Value::str(value), Some(60.0))).unwrap();
        let get = |key: &str| block_on(kv.get(key)).unwrap();
        set("own", "value");
        set(&id("0"), "first");
        set(&id("1"), "second");
        // Written again, it is not the oldest any more.
        set(&id("0"), "again");
        (2..d::IDEMPOTENCY_MAX_ENTRIES).for_each(|n| set(&id(&n.to_string()), "x"));
        assert_eq!(get(&id("1")).to_js_string(), "second");
        assert!(!locked(&kv.answers).told);
        set(&id("new"), "one more");
        assert!(get(&id("1")).is_nullish() && locked(&kv.answers).told);
        assert_eq!(["0", "2", "new"].map(|n| get(&id(n)).to_js_string()), ["again", "x", "one more"]);
        // Large ones: a third of the bytes each.
        let most = usize::try_from(d::IDEMPOTENCY_MAX_BYTES).unwrap();
        let large = "x".repeat(most / 3 - 100);
        ["a", "b", "c", "d"].iter().for_each(|n| set(&id(n), &large));
        assert_eq!(["new", "a", "b", "c", "d"].map(|n| get(&id(n)).truthy()), [false, false, true, true, true]);
        // One that never fits is not kept, and takes no other's place.
        set(&id("d"), &"x".repeat(most));
        assert_eq!(["b", "c", "d"].map(|n| get(&id(n)).truthy()), [true, true, false]);
        // What is deleted makes room.
        block_on(kv.delete(&id("c"))).unwrap();
        set(&id("e"), &large);
        assert_eq!(["b", "c", "e"].map(|n| get(&id(n)).truthy()), [true, false, true]);
        assert_eq!(get("own").to_js_string(), "value");
        let answers = locked(&kv.answers);
        assert_eq!((answers.kept.len(), answers.order.len()), (2, 2));
    }
}
