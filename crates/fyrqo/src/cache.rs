//! Incremental regeneration (ISR), like `@fyrqo/server` `cache.ts`.

use crate::BoxFuture;
use indexmap::IndexMap;
use std::sync::Mutex;

/// A cached page.
#[derive(Clone, Debug, PartialEq)]
pub struct CacheEntry {
    pub body: String,
    pub status: u16,
    pub headers: Vec<(String, String)>,
    /// When it was rendered (ms since epoch).
    pub time: f64,
}

/// Where cached pages live: in memory by default; implement it over Redis, KV, a database...
pub trait CacheStore: crate::MaybeSend + crate::MaybeSync {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Option<CacheEntry>>;
    fn set<'a>(&'a self, key: &'a str, entry: CacheEntry) -> BoxFuture<'a, ()>;
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, ()>;
    /// Lets `revalidate_path("/blog")` drop `/blog?page=2` too.
    fn keys(&self) -> BoxFuture<'_, Vec<String>> {
        Box::pin(async { Vec::new() })
    }
}

/// Up to `max` pages in memory, least recently used dropped first.
pub struct MemoryCache {
    max: usize,
    map: Mutex<IndexMap<String, CacheEntry>>,
}

impl MemoryCache {
    pub fn new(max: usize) -> MemoryCache {
        MemoryCache { max, map: Mutex::new(IndexMap::new()) }
    }
}

impl CacheStore for MemoryCache {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Option<CacheEntry>> {
        let entry = self.map.lock().ok().and_then(|mut m| {
            let e = m.shift_remove(key)?;
            m.insert(key.to_string(), e.clone());
            Some(e)
        });
        Box::pin(async move { entry })
    }
    fn set<'a>(&'a self, key: &'a str, entry: CacheEntry) -> BoxFuture<'a, ()> {
        if let Ok(mut m) = self.map.lock() {
            m.shift_remove(key);
            m.insert(key.to_string(), entry);
            while m.len() > self.max {
                m.shift_remove_index(0);
            }
        }
        Box::pin(async {})
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, ()> {
        if let Ok(mut m) = self.map.lock() {
            m.shift_remove(key);
        }
        Box::pin(async {})
    }
    fn keys(&self) -> BoxFuture<'_, Vec<String>> {
        let keys = self.map.lock().map(|m| m.keys().cloned().collect()).unwrap_or_default();
        Box::pin(async move { keys })
    }
}

/// The cache key of a URL: host, path and query, so one host can't poison another's pages.
pub fn cache_key(url: &crate::Url) -> String {
    format!("{}{}{}", url.host, url.pathname, url.search)
}

/// Drops `path` (and its query-string variants) from a store, for every host.
pub async fn revalidate_path(store: &dyn CacheStore, path: &str) {
    for key in store.keys().await {
        let rest = key.find('/').map_or(key.as_str(), |at| &key[at..]);
        if rest == path || rest.starts_with(&format!("{path}?")) {
            store.delete(&key).await;
        }
    }
}
