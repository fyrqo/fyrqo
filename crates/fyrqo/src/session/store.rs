//! Where sessions' data lives when it is not in the cookie: the trait, and the store over `ctx.kv`.

use super::SessionData;
use std::sync::Arc;

/// Where sessions' data lives when it is not in the cookie, as the TypeScript `SessionStore`: `store: 'kv'` uses
/// [`KvSessionStore`] over `ctx.kv`, and `App::builder().session_store(…)` takes any other. Fyrqo ships the trait,
/// not drivers for other products (RFC 0023).
///
/// The id is 128 random bits Fyrqo draws, never one a client chose: the cookie that carries it is encrypted with the
/// app's keys. A store that fails fails the request (a 500), so a session is never trusted, or reported ended, when
/// the store could not say. Only a session that nobody changed goes on without its longer life.
pub trait SessionStore: crate::MaybeSend + crate::MaybeSync {
    /// The data of session `id`, or `None` when there is none: never stored, ended, or past its time to live.
    fn get<'a>(&'a self, id: &'a str) -> crate::BoxFuture<'a, crate::Result<Option<SessionData>>>;
    /// Keeps `data` as the data of session `id` for `ttl` seconds from now (at least 1), replacing what was there.
    fn set<'a>(&'a self, id: &'a str, data: &'a SessionData, ttl: u64) -> crate::BoxFuture<'a, crate::Result<()>>;
    /// Ends session `id`: the next `get` of it answers `None`.
    fn delete<'a>(&'a self, id: &'a str) -> crate::BoxFuture<'a, crate::Result<()>>;
    /// Whether the sessions end with the process.
    #[doc(hidden)]
    fn in_memory(&self) -> bool {
        false
    }
}

/// A [`SessionStore`] over a [`crate::data::KvStore`], each session's data under a prefix and its id
/// (`fyrqo:session:<id>` by default): what `store: 'kv'` uses with `ctx.kv`.
pub struct KvSessionStore {
    kv: Arc<dyn crate::data::KvStore>,
    prefix: String,
}

impl KvSessionStore {
    /// Sessions in `kv`, under `fyrqo:session:`.
    pub fn new(kv: Arc<dyn crate::data::KvStore>) -> KvSessionStore {
        KvSessionStore::with_prefix(kv, crate::defaults::SESSION_KV_PREFIX)
    }
    /// Sessions in `kv`, under `prefix`.
    pub fn with_prefix(kv: Arc<dyn crate::data::KvStore>, prefix: &str) -> KvSessionStore {
        KvSessionStore { kv, prefix: prefix.to_string() }
    }
    /// Sessions in this process's memory, for tests and one-instance servers: they end when it restarts.
    pub fn memory() -> KvSessionStore {
        KvSessionStore::new(Arc::new(crate::data::MemoryKv::new()))
    }
    fn key(&self, id: &str) -> String {
        format!("{}{id}", self.prefix)
    }
}

impl SessionStore for KvSessionStore {
    fn in_memory(&self) -> bool {
        self.kv.in_memory()
    }
    fn get<'a>(&'a self, id: &'a str) -> crate::BoxFuture<'a, crate::Result<Option<SessionData>>> {
        Box::pin(async move {
            Ok(match self.kv.get(&self.key(id)).await? {
                crate::js::Value::Object(o) => Some(
                    o.iter()
                        .map(|(k, v)| Ok((k.to_string(), v.json_tree()?)))
                        .collect::<crate::Result<SessionData>>()?,
                ),
                _ => None,
            })
        })
    }
    fn set<'a>(&'a self, id: &'a str, data: &'a SessionData, ttl: u64) -> crate::BoxFuture<'a, crate::Result<()>> {
        Box::pin(async move {
            let value = crate::js::Value::from(serde_json::Value::Object(data.clone()));
            self.kv.set(&self.key(id), &value, Some(ttl as f64)).await
        })
    }
    fn delete<'a>(&'a self, id: &'a str) -> crate::BoxFuture<'a, crate::Result<()>> {
        Box::pin(async move { self.kv.delete(&self.key(id)).await })
    }
}
