//! The response cache of pages and GET endpoints with `revalidate`, like `@fyrqo/server` `cache.ts`.

use crate::{BoxFuture, Ctx};
use indexmap::IndexMap;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// A cached response.
#[derive(Clone, Debug, PartialEq, serde::Deserialize, serde::Serialize)]
pub struct CacheEntry {
    pub body: String,
    pub status: u16,
    pub headers: Vec<(String, String)>,
    /// When it was rendered (ms since epoch).
    pub time: f64,
}

/// `export const revalidate` of a page or GET endpoint: `60` is `Revalidate::after(60.0)`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Revalidate {
    /// Seconds a copy is fresh; the first request after it refreshes it.
    pub after: Option<f64>,
    /// Seconds between refreshes on a timer, on hosts that keep time (`Platform::timer`).
    pub every: Option<f64>,
    /// Seconds past `after` a stale copy may be served while a fresh one renders; `Some(0.0)` is `stale: false`.
    /// `None`: the app's `revalidate.stale`.
    pub stale: Option<f64>,
    /// Names `revalidateTag()` drops this route's copies by.
    pub tags: Vec<String>,
    /// The query parameters that make a copy of their own; the render of a copy sees these alone. `None`: all of them.
    pub query: Option<Vec<String>>,
}

impl Revalidate {
    /// `revalidate = seconds`.
    pub fn after(seconds: f64) -> Revalidate {
        Revalidate { after: Some(seconds), ..Revalidate::default() }
    }
    /// Resolved with the app's default `stale` (seconds, 0 for `false`).
    pub fn rule(&self, default_stale: f64) -> Rule {
        Rule {
            fresh: self.after.or(self.every).unwrap_or(f64::INFINITY),
            stale: self.stale.unwrap_or(default_stale),
            every: self.every,
            tags: self.tags.clone(),
            query: self.query.clone(),
        }
    }
}

/// A route's `revalidate`, resolved: how long a copy is fresh, how long stale, its timer and its tags.
#[derive(Clone, Debug, PartialEq)]
pub struct Rule {
    /// Seconds a copy is fresh (`after`, else `every`); infinite when neither is set (until invalidated).
    pub fresh: f64,
    pub stale: f64,
    pub every: Option<f64>,
    pub tags: Vec<String>,
    /// The query parameters that make a copy of their own; all of them without it.
    pub query: Option<Vec<String>>,
}

impl Rule {
    /// The `Cache-Control` a cached route sends when it sets no `cache`, so CDNs keep it by the same rules.
    pub fn cache_control(&self) -> String {
        if self.fresh.is_infinite() {
            return "public, max-age=0".to_string();
        }
        let base = format!("public, max-age=0, s-maxage={}", crate::js::number_to_string(self.fresh));
        if self.stale > 0.0 {
            format!("{base}, stale-while-revalidate={}", crate::js::number_to_string(self.stale))
        } else {
            base
        }
    }
}

/// Textual bodies only: a copy is kept as text, which would garble an image or a download.
pub fn textual(content_type: Option<&str>) -> bool {
    let Some(t) = content_type.map(str::to_ascii_lowercase) else { return true };
    t.starts_with("text/") || ["json", "xml", "javascript", "ecmascript"].iter().any(|k| t.contains(k))
}

/// What `revalidate_path` and `revalidate_tag` reach of an app's cache besides its store.
#[derive(Default)]
pub struct Indexes {
    /// The tags of each cached key (`revalidate.tags`), this instance's; bounded like the store.
    pub tagged: IndexMap<String, Vec<String>>,
    /// When `revalidate_tag` was last called for a tag (ms): from then on this instance takes older copies with the tag
    /// for missing, also those `tagged` does not know (a store may hold more copies than that, or other instances').
    pub(crate) changes: IndexMap<String, f64>,
    /// Copies that could not be shared. A visitor-specific response never enters this map.
    pub uncacheable: IndexMap<String, Unshared>,
    /// The copies of `every` routes somebody asked for since their timer last ran.
    pub(crate) asked: IndexMap<String, ()>,
    /// The routes a plugin's `derive` failed for without a visitor, by pattern: each is reported once, until it works.
    pub(crate) underived: HashSet<String>,
    /// How many entries each of these holds at most (`cache.maxEntries`).
    pub(crate) max: usize,
    /// Copies the build rendered (`prerender` with `revalidate`), by path, until a newer one is there. They stay in
    /// memory: each instance has them all.
    pub seed: HashMap<String, CacheEntry>,
    /// The copies on their way into the store, by cache key: until they are there, this instance answers from them.
    pub(crate) writes: HashMap<String, Writing>,
    /// When this instance last wrote a key (ms), for a second.
    pub(crate) written: HashMap<String, f64>,
    /// The app's languages, which can spell a page's address each in its own way (`translatePaths`).
    pub(crate) i18n: Option<Arc<crate::i18n::I18n>>,
    /// The `revalidate.query` lists of the app's routes: what a copy can be counted by.
    pub(crate) queries: Vec<Vec<String>>,
}

/// When a copy that could not be shared is tried for again.
#[derive(Clone, Copy)]
pub struct Unshared {
    /// Until then (ms) each visitor gets a render of their own.
    pub until: f64,
    /// Whether a visitor's own answer has ended such a wait before.
    pub tried: bool,
}

/// The copy this instance made last for a key, until the store is done with it.
pub(crate) struct Writing {
    /// `None` once an invalidation dropped it.
    pub entry: Option<CacheEntry>,
    /// The render it is of.
    pub id: u64,
    /// The seconds it can still be served.
    pub ttl: f64,
    /// An invalidation came while the store was writing.
    pub dropped: bool,
    /// When the store is surely done with it (ms): a host may end a request's work before that.
    pub until: f64,
}

/// An app's [`Indexes`], shared with its requests.
pub type Index = Arc<Mutex<Indexes>>;

impl Indexes {
    /// `revalidate_tag(tag)` is called at `now`: the keys of the copies known to have the tag.
    fn change(&mut self, tag: &str, now: f64) -> HashSet<String> {
        self.changes.shift_remove(tag);
        self.changes.insert(tag.to_string(), now);
        bound(&mut self.changes, self.max);
        self.tagged.iter().filter(|(_, tags)| tags.iter().any(|t| t == tag)).map(|(key, _)| key.clone()).collect()
    }

    /// Whether `revalidate_tag` was called for one of `tags` since `copy` was made, wherever it is kept.
    pub(crate) fn changed_since(&self, copy: &CacheEntry, tags: &[String]) -> bool {
        !self.changes.is_empty() && tags.iter().any(|tag| self.changes.get(tag).is_some_and(|at| copy.time < *at))
    }
}

/// Drops the oldest entries of a map past `max`.
pub(crate) fn bound<V>(map: &mut IndexMap<String, V>, max: usize) {
    while map.len() > max {
        map.shift_remove_index(0);
    }
}

pub(crate) fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Where cached responses live: in memory by default; implement it over Redis, KV, a database... A cache is a help,
/// never a condition: one that fails logs why and gives `None`, and the page is rendered.
pub trait CacheStore: crate::MaybeSend + crate::MaybeSync {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Option<CacheEntry>>;
    fn set<'a>(&'a self, key: &'a str, entry: CacheEntry) -> BoxFuture<'a, ()>;
    /// `set`, with the seconds the entry can still be served (fresh, then stale), for a store that expires. What the
    /// cache calls: each build has keys of its own, so an earlier build's entries only leave a store this way.
    fn set_with_ttl<'a>(&'a self, key: &'a str, entry: CacheEntry, ttl: f64) -> BoxFuture<'a, ()> {
        let _ = ttl;
        self.set(key, entry)
    }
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

/// Whether a `Cache-Control` value forbids sharing the response (`private`, `no-store`; RFC 9111 §5.2.2).
pub fn not_shared(cache_control: Option<&str>) -> bool {
    cache_control.is_some_and(|cc| {
        cc.split(',').any(|d| {
            let name = d.split('=').next().unwrap_or("").trim();
            name.eq_ignore_ascii_case("private") || name.eq_ignore_ascii_case("no-store")
        })
    })
}

/// The cache key of a URL: host, path and query, so one host can't poison another's pages. An endpoint's answer
/// is keyed `GET <key>`, apart from a page at the same URL.
pub fn cache_key(url: &crate::Url) -> String {
    format!("{}{}{}", url.host, url.pathname, url.search)
}

/// The key of an endpoint's copy written in `ty` by `Accept` (`codecs`, RFC 0031 §6): JSON's is `key` itself, as
/// without codecs; another type's ends in ` <type>` (a URL's path and query never hold a space). As `variantKey` in TS.
pub fn variant_key(key: String, ty: Option<&str>) -> String {
    match ty {
        Some(t) if t != "application/json" => format!("{key} {t}"),
        _ => key,
    }
}

/// A path as the keys have it: `/café/` is `/caf%C3%A9` there. A query string after it stays.
fn as_keyed(written: &str) -> String {
    let (page, query) = written.split_at(written.find('?').unwrap_or(written.len()));
    crate::paths::canonical_path(&crate::router::static_path(page), "ignore") + query
}

/// A path with a query names one copy. A route with `revalidate.query` keeps it under the parameters it counts: these
/// addresses, for the `lists` of the app.
fn counted_paths(lists: &[Vec<String>], path: &str) -> Vec<String> {
    let Some(at) = path.find('?') else { return Vec::new() };
    lists.iter().map(|names| format!("{}{}", &path[..at], crate::url::named_query(&path[at..], names))).collect()
}

/// Drops `path` (and its query-string variants) from a store, for every host and locale.
pub async fn revalidate_path(store: &dyn CacheStore, path: &str) {
    let path = as_keyed(path);
    for key in store.keys().await {
        if cached_path(&key, &path) {
            store.delete(&key).await;
        }
    }
}

impl Ctx {
    /// Drops a cached page (and its query variants): `revalidatePath('/news')`. A render of the page that is on
    /// its way read the data before this call, and is not cached.
    pub async fn revalidate_path(&self, path: &str) {
        if self.crossed(|| serde_json::json!(["revalidatePath", path])) {
            return;
        }
        let path = as_keyed(path);
        let (counted, i18n) = self.cache_index.as_ref().map_or_else(Default::default, |index| {
            let index = locked(index);
            (counted_paths(&index.queries, &path), index.i18n.clone())
        });
        let spelled = i18n.as_ref().map(|i| &i.options);
        let holds = |key: &str| {
            holds_page(key, &path, spelled, false) || counted.iter().any(|own| holds_page(key, own, spelled, true))
        };
        self.forget(holds);
        if let Some(store) = &self.store {
            for key in store.keys().await {
                if holds(&key) {
                    store.delete(&key).await;
                }
            }
        }
    }

    /// Drops every cached copy whose route lists `tag` in `revalidate.tags`: `revalidateTag('news')`. A render of
    /// such a copy on its way is not cached. This instance serves no older copy from then on, however many its store
    /// holds; other instances that share the store go on with the copies this one never saw. With `app.cdn`, the CDN's
    /// copies are purged too (a failure is logged).
    pub async fn revalidate_tag(&self, tag: &str) {
        if self.crossed(|| serde_json::json!(["revalidateTag", tag])) {
            return;
        }
        let now = self.platform.now_ms();
        let mut keys = self.cache_index.as_ref().map_or_else(HashSet::new, |index| locked(index).change(tag, now));
        if let Some(renders) = &self.regenerating {
            keys.extend(locked(renders).iter().filter(|(_, r)| r.has_tag(tag)).map(|(key, _)| key.clone()));
        }
        self.forget(|key| keys.contains(key));
        if let Some(store) = &self.store {
            for key in &keys {
                store.delete(key).await;
            }
        }
        if let Some(cdn) = &self.cdn {
            crate::builtins::purge(cdn, &[tag.to_string()], self.platform.clone()).await;
        }
    }

    /// Takes the copies `names` says out of what this instance holds, and all of the build's. First, before anything
    /// is awaited: from here on a render of one that is on its way no longer stores its result, and a request starts a
    /// render of its own.
    fn forget(&self, names: impl Fn(&str) -> bool) {
        let (Some(renders), Some(index)) = (&self.regenerating, &self.cache_index) else { return };
        // In one step, and in the order a render that stores its copy locks them.
        let (mut renders, mut index) = (locked(renders), locked(index));
        renders.retain(|key, _| !names(key));
        index.seed.clear();
        index.uncacheable.retain(|key, _| !names(key));
        index.tagged.retain(|key, _| !names(key));
        for (_, copy) in index.writes.iter_mut().filter(|(key, _)| names(key)) {
            (copy.entry, copy.dropped) = (None, true);
        }
    }
}

/// Whether a cache key (its build, then `host + path + query`, then `#<locale>` for a translated page, then ` <type>`
/// for an endpoint's copy in a codec's type) holds `path` or one of its query-string variants, in any locale:
/// `/es/blog#es` holds `/blog`.
pub fn cached_path(key: &str, path: &str) -> bool {
    holds_page(key, path, None, false)
}

/// [`cached_path`], where `/es/noticias#es` holds `/news` too when the languages say so (`translatePaths`).
/// `alone`: `path` itself, and no variant of it.
fn holds_page(key: &str, path: &str, i18n: Option<&crate::spec::I18nOptions>, alone: bool) -> bool {
    let rest = key.find('/').map_or(key, |at| &key[at..]);
    // A URL's path and query never hold `#` or a space: what follows `#` is the locale, and a space the type.
    let rest = rest.split_once(' ').map_or(rest, |(own, _)| own);
    let (url, locale) = rest.split_once('#').map_or((rest, None), |(u, l)| (u, Some(l)));
    let holds = |url: &str| url.strip_prefix(path).is_some_and(|q| q.is_empty() || !alone && q.starts_with('?'));
    let Some(locale) = locale else { return holds(url) };
    [Cow::Borrowed(url), unprefixed(url, locale)].iter().any(|own| {
        let (address, query) = own.split_at(own.find('?').unwrap_or(own.len()));
        holds(own)
            || i18n.is_some_and(|o| holds(&format!("{}{query}", crate::i18n::spelling(o, address, locale, true))))
    })
}

/// `url` without its locale's prefix: `/es/blog?page=2` → `/blog?page=2`, `/es` → `/`.
fn unprefixed<'a>(url: &'a str, locale: &str) -> Cow<'a, str> {
    match url.strip_prefix('/').and_then(|u| u.strip_prefix(locale)) {
        Some(rest) if rest.starts_with('/') => rest.into(),
        Some(rest) if rest.is_empty() || rest.starts_with('?') => format!("/{rest}").into(),
        _ => url.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::cached_path;

    #[test]
    fn a_key_holds_its_path_its_query_variants_and_its_locale_copies() {
        assert!(cached_path("localhost/blog", "/blog"));
        assert!(cached_path("localhost/blog?page=2", "/blog"));
        assert!(!cached_path("localhost/blogroll", "/blog"));
        assert!(cached_path("localhost/blog#en", "/blog"));
        assert!(cached_path("localhost/es/blog#es", "/blog"));
        assert!(cached_path("localhost/es/blog?page=2#es", "/blog"));
        assert!(cached_path("localhost/es#es", "/"));
        assert!(!cached_path("localhost/es/blog#fr", "/blog"));
        assert!(!cached_path("localhost/es/blog", "/blog"));
        // Of any build.
        assert!(cached_path("k3v9:localhost/blog?page=2", "/blog"));
        assert!(cached_path("k3v9:GET localhost/es/blog#es", "/blog"));
        // One address alone, and no variant of it.
        assert!(super::holds_page("k3v9:localhost/es/blog?page=2#es", "/blog?page=2", None, true));
        assert!(!super::holds_page("localhost/blog?page=2", "/blog", None, true));
        // An endpoint's copy in a codec's type.
        assert!(cached_path("GET localhost/api/lines application/x-ndjson", "/api/lines"));
        assert!(cached_path("GET localhost/es/api/lines?a=1#es application/x-ndjson", "/api/lines"));
        assert!(!cached_path("GET localhost/api/linesx application/x-ndjson", "/api/lines"));
    }

    #[test]
    fn a_key_with_a_translated_address_holds_the_page_it_is_of() {
        let options: crate::spec::I18nOptions = serde_json::from_value(serde_json::json!({
            "source": "en", "routing": "prefix-except-source",
            "detect": ["url"], "cookie": false, "catalogs": {},
            "pathTranslations": { "es": { "/news/[id]": "/noticias/[id]", "/news": "/noticias" } },
        }))
        .unwrap();
        let holds = |key: &str, path: &str| super::holds_page(key, path, Some(&options), false);
        // Under the language's prefix, on its domain, and as the app's folders spell it.
        for key in ["localhost/es/noticias#es", "a.es/noticias?page=2#es", "localhost/es/news#es", "localhost/news#en"]
        {
            assert!(holds(key, "/news"), "{key}");
        }
        assert!(holds("localhost/es/noticias/41#es", "/news/41"));
        assert!(!holds("localhost/es/noticias/41#es", "/news"));
        assert!(!holds("localhost/fr/noticias#fr", "/news"));
        assert!(!holds("localhost/noticias", "/news"));
    }
}
