//! The request context loaders, actions, endpoints and hooks receive (`RequestContext`).

use crate::js::{Object, Value};
use crate::router::Params;
use crate::{Body, Error, Platform, Result, Url};
use bytes::Bytes;
use http::{HeaderMap, HeaderName, Method};
use std::sync::{Arc, Mutex};

/// One request. Shared (`Arc<Ctx>`) between the layout loaders and the page loader, which run
/// in parallel; everything mutable sits behind a lock.
pub struct Ctx {
    pub method: Method,
    pub url: Url,
    pub headers: HeaderMap,
    pub params: Params,
    /// `ctx.route.id`: the matched route's id (`/blog/[slug]`), a channel connection's path, `None` before routing
    /// and where no route matched.
    pub(crate) route_id: Option<Arc<str>>,
    pub platform: Arc<dyn Platform>,
    pub(crate) body: Mutex<Option<Body>>,
    /// The route rules of this request (RFC 0019 §7), once routed: its body limit, and what `App::fetch` puts on the
    /// answer (headers, CORS, the CDN's tags). Shared by the copies made past routing.
    pub(crate) rules: Arc<std::sync::OnceLock<Arc<crate::spec::RouteRules>>>,
    /// `app.cdn`: where `revalidate_tag` purges the CDN's copies too.
    pub(crate) cdn: Option<Arc<crate::spec::CdnOptions>>,
    /// Values hooks put here for loaders (`ctx.locals.user`).
    pub locals: Mutex<Object>,
    /// What the plugins' `derive` put on the context (`ctx.tenant`, RFC 0031): read with [`Ctx::derived`].
    pub derived: Mutex<Object>,
    /// The plugins whose `after` runs on this request's answer (their index), in the order they entered.
    pub(crate) plugins_entered: Mutex<Vec<usize>>,
    /// Typed values for Rust code (`ctx.extensions.lock().insert(user)`).
    pub extensions: Mutex<http::Extensions>,
    pub(crate) out_headers: Mutex<HeaderMap>,
    /// The page cache, for `revalidatePath()` in endpoints and actions.
    pub store: Option<Arc<dyn crate::cache::CacheStore>>,
    /// The app's renders on their way into `store`: `revalidate_path` takes the page's out.
    pub(crate) regenerating: Option<crate::app::Regenerating>,
    /// The app's tags of cached keys and its build's copies: what `revalidate_path` and `revalidate_tag` drop.
    pub(crate) cache_index: Option<crate::cache::Index>,
    /// `ctx.kv`.
    pub kv: Option<Arc<dyn crate::data::KvStore>>,
    /// `ctx.db`.
    pub db: Option<Arc<dyn crate::data::Database>>,
    /// `ctx.files`.
    pub files: Option<Arc<dyn crate::data::FileStore>>,
    /// `ctx.kvs` and `ctx.dbs`: the named stores.
    pub named: Arc<crate::data::Named>,
    /// `ctx.jobs` (`src/jobs`).
    pub jobs: Option<Arc<crate::jobs::Jobs>>,
    /// `ctx.job`: in a job's run, which job and which attempt.
    pub job: Option<crate::jobs::JobInfo>,
    /// Validated `route()` input: `{ params, query, body }`.
    pub input: std::sync::OnceLock<Value>,
    /// The query string parsed with the route's `search` schema (`ctx.search`).
    pub search: std::sync::OnceLock<Value>,
    /// The request's locale (`ctx.locale`): resolved from the URL, cookie or header with `i18n`,
    /// else the app's `lang`.
    pub locale: String,
    /// The locale resolution (`i18n`), read when routing and rendering.
    pub(crate) resolution: Option<Arc<crate::i18n::Resolution>>,
    /// `ctx.session` (`app.session`): shared by the copies made past routing, so a loader's change is kept.
    pub(crate) session: Option<Arc<Mutex<crate::session::State>>>,
    /// The request's store instances (`useStore`, RFC 0016): shared by the copies made past routing, and by its render.
    pub(crate) stores: Arc<crate::store::Stores>,
    /// Why `ctx.session` can't be used (no keys in production), said on use: requests that don't use it still work.
    pub(crate) session_error: Option<Arc<str>>,
    /// This request's CSP nonce (`security.cspNonce`).
    pub(crate) nonce: Option<Arc<str>>,
    /// This request's id (`ctx.requestId`), drawn when first read: most requests are never logged or reported. Shared
    /// by the copies made past routing, so they all read the same one.
    pub(crate) request_id: Arc<std::sync::OnceLock<Box<str>>>,
    /// `audit` from hooks: where `ctx.audit` events go; without it, one JSON line on stdout.
    pub(crate) audit_sink: Option<crate::app::AuditFn>,
    /// `handleError` from hooks: where a failure of deferred work (`ctx.defer`) is reported.
    pub(crate) on_error: Option<crate::app::ErrorFn>,
    /// `app.deferMaxTasks`: deferred tasks running at once per instance; past it, `defer` awaits its task.
    pub(crate) defer_max: usize,
    /// What this request tells the server in front (its route, its phases), when asked or in dev. Shared by the copies
    /// made past routing.
    pub(crate) observed: Option<Arc<crate::timing::Observed>>,
    /// The app's body codecs (RFC 0031 §6), set when an endpoint is called: a `route()`'s own `after` hooks get the
    /// data its handler returned written by `Accept`, as on the TS runtime.
    pub(crate) codecs: std::sync::OnceLock<crate::codec::Codecs>,
}

impl Ctx {
    /// The canonical path used to select the route and all its policy levels.
    pub(crate) fn route_path(&self) -> &str {
        self.resolution.as_ref().map_or(self.url.pathname.as_str(), |loc| loc.path.as_str())
    }

    pub fn new(parts: http::request::Parts, url: Url, body: Body, platform: Arc<dyn Platform>) -> Ctx {
        Ctx {
            method: parts.method,
            url,
            headers: parts.headers,
            params: Params::new(),
            route_id: None,
            platform,
            body: Mutex::new(Some(body)),
            rules: Arc::default(),
            cdn: None,
            locals: Mutex::new(Object::new()),
            derived: Mutex::new(Object::new()),
            plugins_entered: Mutex::new(Vec::new()),
            extensions: Mutex::new(parts.extensions),
            out_headers: Mutex::new(HeaderMap::new()),
            store: None,
            regenerating: None,
            cache_index: None,
            kv: None,
            db: None,
            files: None,
            named: Arc::default(),
            jobs: None,
            job: None,
            input: std::sync::OnceLock::new(),
            search: std::sync::OnceLock::new(),
            locale: crate::defaults::LANG.to_string(),
            resolution: None,
            session: None,
            stores: Arc::default(),
            session_error: None,
            nonce: None,
            request_id: Arc::default(),
            audit_sink: None,
            on_error: None,
            defer_max: usize::try_from(crate::defaults::BACKGROUND_MAX_TASKS).unwrap_or(usize::MAX),
            observed: None,
            codecs: std::sync::OnceLock::new(),
        }
    }

    /// `f`, its time added to `phase` when the request is timed; with no timing, `f` alone, no clock read.
    pub(crate) async fn timed<T>(&self, phase: crate::timing::Phase, f: impl std::future::Future<Output = T>) -> T {
        let Some(timing) = self.observed.as_ref().and_then(|o| o.timing.as_ref()) else { return f.await };
        let since = self.platform.now_ms();
        let out = f.await;
        timing.add(phase, self.platform.now_ms() - since);
        out
    }

    /// The same request with route params (the context passed past routing).
    pub(crate) fn with_params(self: &Arc<Self>, params: Params) -> Arc<Ctx> {
        self.routed(params, self.route_id.clone())
    }

    /// The same request past routing: the route's params and `ctx.route.id`.
    pub(crate) fn routed(self: &Arc<Self>, params: Params, route_id: Option<Arc<str>>) -> Arc<Ctx> {
        Arc::new(Ctx {
            method: self.method.clone(),
            url: self.url.clone(),
            headers: self.headers.clone(),
            params,
            route_id,
            platform: self.platform.clone(),
            body: Mutex::new(self.body.lock().ok().and_then(|mut b| b.take())),
            rules: self.rules.clone(),
            cdn: self.cdn.clone(),
            locals: Mutex::new(self.locals.lock().map(|l| l.clone()).unwrap_or_default()),
            derived: Mutex::new(self.derived.lock().map(|l| l.clone()).unwrap_or_default()),
            plugins_entered: Mutex::new(Vec::new()),
            extensions: Mutex::new(self.extensions.lock().map(|e| e.clone()).unwrap_or_default()),
            out_headers: Mutex::new(self.out_headers.lock().map(|h| h.clone()).unwrap_or_default()),
            store: self.store.clone(),
            regenerating: self.regenerating.clone(),
            cache_index: self.cache_index.clone(),
            kv: self.kv.clone(),
            db: self.db.clone(),
            files: self.files.clone(),
            named: self.named.clone(),
            jobs: self.jobs.clone(),
            job: self.job.clone(),
            input: self.input.clone(),
            search: self.search.clone(),
            locale: self.locale.clone(),
            resolution: self.resolution.clone(),
            session: self.session.clone(),
            stores: self.stores.clone(),
            session_error: self.session_error.clone(),
            nonce: self.nonce.clone(),
            request_id: self.request_id.clone(),
            audit_sink: self.audit_sink.clone(),
            on_error: self.on_error.clone(),
            defer_max: self.defer_max,
            observed: self.observed.clone(),
            codecs: self.codecs.clone(),
        })
    }

    /// The validated input of a `route()` endpoint (`{ params, query, body }`).
    pub fn input(&self) -> Value {
        self.input.get().cloned().unwrap_or_else(|| {
            Value::object([
                ("params", Value::object(self.params.iter().map(|(k, v)| (k.clone(), Value::str(v.as_str()))))),
                ("query", Value::object(Vec::<(String, Value)>::new())),
                ("body", Value::Undefined),
            ])
        })
    }

    /// `ctx.search`: the query string parsed with the route's `search` schema, `{}` without one.
    pub fn search(&self) -> Value {
        self.search.get().cloned().unwrap_or_else(|| Value::object(Vec::<(String, Value)>::new()))
    }

    /// `ctx.route.id`: the matched route's id (`/blog/[slug]`), or a channel connection's path (`/_fyrqo/ch/chat`);
    /// `None` where no route matched.
    pub fn route_id(&self) -> Option<&str> {
        self.route_id.as_deref()
    }

    /// `ctx.route` as a JS value: `{ id }`, `id` `null` where no route matched.
    pub fn route_value(&self) -> Value {
        Value::object([("id", self.route_id.as_deref().map_or(Value::Null, Value::str))])
    }

    /// `useStore(def)` in a loader, an action, an endpoint or a hook: the instance its scope gives this request.
    pub fn use_store(&self, def: &'static crate::store::Def, key: &Value) -> Result<Arc<crate::store::Instance>> {
        self.stores.use_store(def, key)
    }

    /// The request's stores, which its render shares.
    pub fn stores(&self) -> Arc<crate::store::Stores> {
        self.stores.clone()
    }

    /// A route param (`[slug]`).
    pub fn param(&self, name: &str) -> Option<&str> {
        self.params.get(name).map(String::as_str)
    }
    /// A request header.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| std::str::from_utf8(v.as_bytes()).ok())
    }
    /// A Fetch header, including opaque field bytes supplied by an HTTP/1 client.
    pub fn header_value(&self, name: &str) -> Option<Value> {
        let bytes = self.headers.get(name)?.as_bytes();
        Some(match std::str::from_utf8(bytes) {
            Ok(text) => Value::str(text),
            Err(_) => Value::str(bytes.iter().copied().map(char::from).collect::<String>()),
        })
    }
    /// A query string value.
    pub fn query(&self, name: &str) -> Option<String> {
        self.url.query(name)
    }
    /// A cookie from the request.
    pub fn cookie(&self, name: &str) -> Option<String> {
        // The latest pending change shadows the request, including a deletion.
        if let Ok(headers) = self.out_headers.lock() {
            let mut pending = None;
            for line in headers.get_all(http::header::SET_COOKIE) {
                let Ok(line) = line.to_str() else { continue };
                let mut parts = line.split(';');
                if let Some(value) = crate::http_rules::read_cookie(parts.next(), name) {
                    pending = Some((!parts.any(|p| p.trim().eq_ignore_ascii_case("max-age=0"))).then_some(value));
                }
            }
            if let Some(value) = pending {
                return value;
            }
        }
        // A raw UTF-8 cookie must not suppress the rest of the line, or a later HTTP/2 line.
        self.headers
            .get_all(http::header::COOKIE)
            .iter()
            .find_map(|v| crate::http_rules::read_cookie(Some(&String::from_utf8_lossy(v.as_bytes())), name))
    }
    /// Sets a response header (cookies are appended).
    pub fn set_header(&self, name: &str, value: &str) {
        let (Ok(k), Some(v)) = (HeaderName::try_from(name), crate::response::header_value(name, value)) else { return };
        if let Ok(mut h) = self.out_headers.lock() {
            if k == http::header::SET_COOKIE {
                h.append(k, v);
            } else {
                h.insert(k, v);
            }
        }
    }
    /// `ctx.cookies.set(name, value, options)`: `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/` unless `options`
    /// (`maxAge`, `expires` as ms, `path`, `domain`, `secure`, `httpOnly`, `sameSite`, `partitioned`, `priority`) says otherwise.
    pub fn set_cookie(&self, name: &str, value: &str, options: &Value) {
        let _ = self.try_set_cookie(name, value, options);
    }
    pub fn try_set_cookie(&self, name: &str, value: &str, options: &Value) -> Result<()> {
        let line = crate::session::cookie_line(name, value, options).ok_or_else(|| crate::other("Invalid cookie"))?;
        self.set_header("set-cookie", &line);
        Ok(())
    }
    /// `ctx.cookies.delete(name, { path, domain })`.
    pub fn delete_cookie(&self, name: &str, options: &Value) {
        let _ = self.try_delete_cookie(name, options);
    }
    pub fn try_delete_cookie(&self, name: &str, options: &Value) -> Result<()> {
        let mut o = Object::new();
        for k in ["path", "domain"] {
            let v = options.get(k);
            if !matches!(v, Value::Undefined) {
                o.insert(k.to_string(), v);
            }
        }
        o.insert("maxAge".to_string(), Value::Number(0.0));
        o.insert("expires".to_string(), Value::Number(0.0));
        self.try_set_cookie(name, "", &Value::Object(Arc::new(o)))
    }

    fn with_session<T>(&self, f: impl FnOnce(&mut crate::session::State) -> T) -> Result<T> {
        let Some(s) = &self.session else {
            return Err(Error::Other(
                self.session_error
                    .as_deref()
                    .unwrap_or("[fyrqo] ctx.session needs `app.session` in fyrqo.config.ts")
                    .to_string(),
            ));
        };
        let mut guard = s.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        Ok(f(&mut guard))
    }
    fn now_s(&self) -> i64 {
        (self.platform.now_ms() / 1000.0).floor() as i64
    }
    /// `ctx.session.get(key)`.
    pub fn session_get(&self, key: &str) -> Result<Value> {
        self.with_session(|s| s.get(key).cloned().map(Value::from).unwrap_or_default())
    }
    /// `ctx.session.has(key)`.
    pub fn session_has(&self, key: &str) -> Result<Value> {
        self.with_session(|s| Value::Bool(s.get(key).is_some()))
    }
    /// `ctx.session.set(key, value)`.
    pub fn session_set(&self, key: &str, value: &Value) -> Result<Value> {
        let json = value.to_json_value();
        self.with_session(|s| s.set(key, json)).map(|()| Value::Undefined)
    }
    /// `ctx.session.delete(key)`.
    pub fn session_delete(&self, key: &str) -> Result<Value> {
        self.with_session(|s| s.delete(key)).map(|()| Value::Undefined)
    }
    /// `await ctx.session.regenerate()`.
    pub fn session_regenerate(&self) -> Result<Value> {
        let now = self.now_s();
        if self.session.is_some() {
            self.audit("session.regenerated", Value::object::<_, String>([]));
        }
        self.with_session(|s| s.regenerate(now)).map(|()| Value::Undefined)
    }
    /// `ctx.session.destroy()`.
    pub fn session_destroy(&self) -> Result<Value> {
        let now = self.now_s();
        if self.session.is_some() {
            self.audit("session.destroyed", Value::object::<_, String>([]));
        }
        self.with_session(|s| s.destroy(now)).map(|()| Value::Undefined)
    }
    /// The id of a session the visitor already has: `None` with sessions off or a new one (its id changes on each
    /// request until the cookie comes back).
    pub fn known_session_id(&self) -> Option<String> {
        self.with_session(|s| (!s.is_new).then(|| s.id.clone())).ok().flatten()
    }
    /// `ctx.session.id`.
    pub fn session_id(&self) -> Result<Value> {
        self.with_session(|s| Value::str(s.id()))
    }
    /// `ctx.session.isNew`.
    pub fn session_is_new(&self) -> Result<Value> {
        self.with_session(|s| Value::Bool(s.is_new))
    }
    /// `ctx.session.authAge()`: seconds since the last `regenerate()`, `undefined` if never.
    pub fn session_auth_age(&self) -> Result<Value> {
        let now = self.now_s();
        self.with_session(|s| s.auth_age(now).map_or(Value::Undefined, |a| Value::Number(a as f64)))
    }

    /// `ctx.audit(event, details)`: who (`ctx.locals.user`'s `id`, or the value itself), what, when, the request
    /// id and the address, to `audit` in hooks, else one JSON line on stdout.
    pub fn audit(&self, event: &str, details: Value) {
        let user = match self.local("user") {
            Value::Object(o) => o.get("id").cloned().unwrap_or(Value::Null),
            v => v,
        };
        let user = if matches!(user, Value::String(_) | Value::Number(_)) { user } else { Value::Null };
        let details = if matches!(details, Value::Object(_)) { details } else { Value::object::<_, String>([]) };
        let mut fields = vec![
            ("event", Value::str(event)),
            ("at", Value::str(crate::js::iso_string(self.platform.now_ms()))),
            ("requestId", Value::str(self.request_id())),
            ("ip", self.platform.client_address().map_or(Value::Null, Value::from)),
            ("user", user),
            ("details", details),
        ];
        if let Some(t) = self.platform.trace_id() {
            fields.push(("traceId", Value::str(t)));
        }
        let entry = Value::object(fields);
        match &self.audit_sink {
            Some(sink) => {
                let task = sink(entry);
                let task = Box::pin(async move {
                    if let Err(e) = task.await {
                        eprintln!("[fyrqo] audit failed: {e}");
                    }
                });
                crate::platform::background(&self.platform, task);
            }
            None => println!("{}", Value::object([("audit", entry)]).to_json().unwrap_or_default()),
        }
    }

    /// `ctx.defer(task)`: runs `task` after the response has been sent, never delaying it (the host keeps it
    /// alive; servers finish it before a graceful stop). A failure goes to `handleError` (`where: "background"`).
    /// Past `app.deferMaxTasks` at once, it is awaited here instead: back-pressure, not an unbounded queue.
    pub async fn defer(self: &Arc<Self>, task: crate::BoxFuture<'static, Result<Value>>) {
        let ctx = self.clone();
        let run = async move {
            if let Err(e) = task.await.and_then(crate::answers::unless_error) {
                crate::app::report_error(
                    ctx.on_error.as_ref(),
                    &e.to_string(),
                    &ctx,
                    "background",
                    200,
                    "deferred work failed",
                );
            }
            DEFERRED.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
        };
        if DEFERRED.fetch_add(1, std::sync::atomic::Ordering::Relaxed) >= self.defer_max {
            run.await;
        } else {
            crate::platform::background(&self.platform, Box::pin(run));
        }
    }

    /// `ctx.requestId`.
    pub fn request_id(&self) -> &str {
        self.request_id.get_or_init(|| crate::app::request_id_of(&self.headers, &*self.platform).into())
    }
    /// `ctx.nonce`: this request's CSP nonce, `undefined` without `security.cspNonce`.
    pub fn nonce(&self) -> Value {
        self.nonce.as_deref().map_or(Value::Undefined, Value::str)
    }

    /// `ctx.locals.<name>`.
    pub fn local(&self, name: &str) -> Value {
        self.locals.lock().ok().and_then(|l| l.get(name).cloned()).unwrap_or_default()
    }
    /// A value a plugin's `derive` put on the context (`ctx.tenant`), `undefined` without it.
    pub fn derived(&self, name: &str) -> Value {
        self.derived.lock().ok().and_then(|d| d.get(name).cloned()).unwrap_or_default()
    }
    pub fn set_local(&self, name: &str, value: Value) {
        if let Ok(mut l) = self.locals.lock() {
            l.insert(name.to_string(), value);
        }
    }
    /// Drops a cached page (and its query variants): `revalidatePath('/news')`. A render of the page that is on
    /// its way read the data before this call, and is not cached.
    pub async fn revalidate_path(&self, path: &str) {
        // First, before anything is awaited: from here on that render no longer stores its result, and a
        // request starts a render of its own.
        if let Some(renders) = &self.regenerating
            && let Ok(mut renders) = renders.lock()
        {
            renders.retain(|key, _| !crate::cache::cached_path(key, path));
        }
        if let Some(index) = &self.cache_index
            && let Ok(mut index) = index.lock()
        {
            index.seed.clear();
            index.uncacheable.retain(|key, _| !crate::cache::cached_path(key, path));
            index.tagged.retain(|key, _| !crate::cache::cached_path(key, path));
        }
        if let Some(store) = &self.store {
            crate::cache::revalidate_path(store.as_ref(), path).await;
        }
    }
    /// Drops every cached copy whose route lists `tag` in `revalidate.tags`: `revalidateTag('news')`. A render of
    /// such a copy on its way is not cached. The tags are this instance's. With `app.cdn`, the CDN's copies are
    /// purged too (a failure is logged).
    pub async fn revalidate_tag(&self, tag: &str) {
        self.drop_tag(tag).await;
        if let Some(cdn) = &self.cdn {
            crate::builtins::purge(cdn, &[tag.to_string()], self.platform.clone()).await;
        }
    }
    async fn drop_tag(&self, tag: &str) {
        let keys: Vec<String> = self
            .cache_index
            .as_ref()
            .and_then(|i| i.lock().ok())
            .map(|mut index| {
                index.seed.clear();
                let keys: Vec<String> = index
                    .tagged
                    .iter()
                    .filter(|(_, tags)| tags.iter().any(|t| t == tag))
                    .map(|(k, _)| k.clone())
                    .collect();
                for k in &keys {
                    index.uncacheable.shift_remove(k);
                    index.tagged.shift_remove(k);
                }
                keys
            })
            .unwrap_or_default();
        if let Some(renders) = &self.regenerating
            && let Ok(mut renders) = renders.lock()
        {
            renders.retain(|key, _| !keys.contains(key));
        }
        if let Some(store) = &self.store {
            for key in &keys {
                store.delete(key).await;
            }
        }
    }
    fn kv_store(&self) -> Result<&Arc<dyn crate::data::KvStore>> {
        self.kv.as_ref().ok_or_else(|| crate::other("ctx.kv is not configured"))
    }
    fn database(&self) -> Result<&Arc<dyn crate::data::Database>> {
        self.db.as_ref().ok_or_else(|| {
            crate::other("ctx.db is not configured: set `data.db` in fyrqo.config.ts, or give the app a database")
        })
    }
    /// `await ctx.kv.get(key)`: the value, or `null`.
    pub async fn kv_get(&self, key: &Value) -> Result<Value> {
        crate::data::KvCalls(self.kv_store()?.as_ref()).get(key).await
    }
    /// `await ctx.kv.set(key, value, { ttl })`.
    pub async fn kv_set(&self, key: &Value, value: &Value, options: &Value) -> Result<Value> {
        crate::data::KvCalls(self.kv_store()?.as_ref()).set(key, value, options).await
    }
    /// `await ctx.kv.delete(key)`.
    pub async fn kv_delete(&self, key: &Value) -> Result<Value> {
        crate::data::KvCalls(self.kv_store()?.as_ref()).delete(key).await
    }
    /// `await ctx.db.query(sql, params)`: rows.
    pub async fn db_query(&self, sql: &Value, params: &Value) -> Result<Value> {
        crate::data::DbCalls(self.database()?.as_ref()).query(sql, params).await
    }
    /// `await ctx.db.run(sql, params)`: `{ changes, lastInsertRowid }`.
    pub async fn db_run(&self, sql: &Value, params: &Value) -> Result<Value> {
        crate::data::DbCalls(self.database()?.as_ref()).run(sql, params).await
    }
    /// `await ctx.db.batch(statements)`: atomic; one `{ changes, lastInsertRowid }` per statement.
    pub async fn db_batch(&self, statements: &Value) -> Result<Value> {
        crate::data::DbCalls(self.database()?.as_ref()).batch(statements).await
    }
    /// `ctx.db.dialect`: `sqlite` for the built-in drivers, or `undefined`.
    pub fn db_dialect(&self) -> Result<Value> {
        Ok(crate::data::DbCalls(self.database()?.as_ref()).dialect())
    }
    /// `ctx.kvs.<name>`: a named KV store (`data.kvs`).
    pub fn kvs(&self, name: &str) -> Result<crate::data::KvCalls<'_>> {
        self.named
            .kvs
            .get(name)
            .map(|kv| crate::data::KvCalls(kv.as_ref()))
            .ok_or_else(|| crate::other(format!("ctx.kvs.{name} is not configured: set `data.kvs.{name}`")))
    }
    /// `ctx.dbs.<name>`: a named database (`data.dbs`).
    pub fn dbs(&self, name: &str) -> Result<crate::data::DbCalls<'_>> {
        self.named
            .dbs
            .get(name)
            .map(|db| crate::data::DbCalls(db.as_ref()))
            .ok_or_else(|| crate::other(format!("ctx.dbs.{name} is not configured: set `data.dbs.{name}`")))
    }
    fn jobs_of(&self) -> Result<&Arc<crate::jobs::Jobs>> {
        self.jobs.as_ref().ok_or_else(|| crate::other("[fyrqo] ctx.jobs: this app has no jobs (a module in src/jobs/)"))
    }
    /// `await ctx.jobs.send(name, payload, { delay, key })`: the job's id.
    pub async fn jobs_send(&self, name: &Value, payload: &Value, options: &Value) -> Result<Value> {
        let id = self
            .jobs_of()?
            .send(&self.platform, Some(self.request_id()), &name.to_js_string(), payload, options)
            .await?;
        Ok(Value::str(id))
    }
    /// `await ctx.jobs.failed(limit)`: the dead letters, newest first.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub async fn jobs_failed(&self, limit: &Value) -> Result<Value> {
        let limit = match limit {
            Value::Number(n) if *n >= 0.0 => *n as usize,
            _ => usize::try_from(crate::defaults::JOBS_FAILED_LIST).unwrap_or(100),
        };
        self.jobs_of()?.failed(limit).await
    }
    /// `await ctx.jobs.retry(id)`: whether a dead letter with that id was queued again.
    pub async fn jobs_retry(&self, id: &Value) -> Result<Value> {
        Ok(Value::Bool(self.jobs_of()?.retry(&self.platform, &id.to_js_string()).await?))
    }
    fn file_store(&self) -> Result<&Arc<dyn crate::data::FileStore>> {
        self.files
            .as_ref()
            .ok_or_else(|| crate::other("ctx.files is not configured: set `data.files` in fyrqo.config.ts"))
    }
    /// `await (await ctx.files.get(key))?.text()`: the body, or `None`.
    pub async fn files_text(&self, key: &Value) -> Result<Option<String>> {
        let key = key.to_js_string();
        self.file_store()?.get_text(crate::data::safe_key(&key)?).await
    }
    /// `await ctx.files.put(key, text, { type })`.
    pub async fn files_put(&self, key: &Value, body: &Value, options: &Value) -> Result<Value> {
        let key = key.to_js_string();
        let content_type = match options.get("type") {
            Value::Undefined | Value::Null => None,
            t => Some(t.to_js_string()),
        };
        self.file_store()?.put(crate::data::safe_key(&key)?, &body.to_js_string(), content_type.as_deref()).await?;
        Ok(Value::Undefined)
    }
    /// `await ctx.files.delete(key)`.
    pub async fn files_delete(&self, key: &Value) -> Result<Value> {
        let key = key.to_js_string();
        self.file_store()?.delete(crate::data::safe_key(&key)?).await?;
        Ok(Value::Undefined)
    }
    /// `await ctx.files.list(prefix)`: sorted keys.
    pub async fn files_list(&self, prefix: &Value) -> Result<Value> {
        let prefix = if matches!(prefix, Value::Undefined) { String::new() } else { prefix.to_js_string() };
        let keys = self.file_store()?.list(&prefix).await?;
        Ok(Value::array(keys.into_iter().map(Value::str).collect()))
    }

    /// An environment variable or platform binding.
    pub fn env(&self, name: &str) -> Option<String> {
        self.platform.env(name)
    }

    fn host_bindings(&self, name: &str) -> Result<&dyn crate::platform::Bindings> {
        self.platform.bindings().ok_or_else(|| crate::other(format!("binding {name}: not available on this host")))
    }
    /// `platform.env.NAME` as a Workers KV namespace.
    pub fn binding_kv(&self, name: &str) -> Result<Arc<dyn crate::platform::RawKv>> {
        self.host_bindings(name)?.kv(name)
    }
    /// `platform.env.NAME` as a D1 database.
    pub fn binding_d1(&self, name: &str) -> Result<Arc<dyn crate::platform::RawD1>> {
        self.host_bindings(name)?.d1(name)
    }
    /// `platform.env.NAME` as an R2 bucket.
    pub fn binding_r2(&self, name: &str) -> Result<Arc<dyn crate::platform::RawR2>> {
        self.host_bindings(name)?.r2(name)
    }
    /// `platform.env.NAME` as a queue producer.
    pub fn binding_queue(&self, name: &str) -> Result<Arc<dyn crate::platform::RawQueue>> {
        self.host_bindings(name)?.queue(name)
    }

    /// A context with no request, on the platform of the request that runs now ([`current`], or a
    /// [`TestPlatform`] when there is none): what a `#[fyrqo::export]` function's `ctx: &Ctx`
    /// parameter receives, so it can reach `ctx.platform` and its bindings.
    ///
    /// [`current`]: crate::platform::current
    /// [`TestPlatform`]: crate::TestPlatform
    pub fn detached() -> Ctx {
        let platform = crate::platform::current().unwrap_or_else(|| Arc::new(crate::TestPlatform::default()));
        let (parts, ()) = http::Request::new(()).into_parts();
        Ctx::new(parts, Url::new("http", "localhost", "/"), Body::default(), platform)
    }

    /// The request body (once). Past the route's `bodyLimit`, a 413.
    pub async fn bytes(&self) -> Result<Bytes> {
        self.bytes_while(|_| true).await
    }
    pub(crate) async fn bytes_while(&self, inspect: impl FnMut(&[u8]) -> bool) -> Result<Bytes> {
        let body = self.body.lock().ok().and_then(|mut b| b.take()).unwrap_or_default();
        let limit = self.rules.get().and_then(|r| r.body_limit).and_then(|n| usize::try_from(n).ok());
        body.bytes_while(limit, inspect).await.map_err(|e| match limit {
            Some(_) if e.to_string() == crate::body::TOO_LARGE => crate::error(413, "Payload Too Large"),
            _ => Error::Other(e.to_string()),
        })
    }
    /// The body as text, decoded as `request.text()` decodes it (a leading byte-order mark is dropped).
    pub async fn text(&self) -> Result<String> {
        Ok(crate::body::utf8(&self.bytes().await?))
    }
    /// The body as JSON; a parse error is a 400.
    pub async fn json<T: serde::de::DeserializeOwned>(&self) -> Result<T> {
        let bytes = self.bytes().await?;
        // `request.json()` decodes the text first, so a file saved with a byte-order mark parses.
        serde_json::from_slice(crate::body::without_bom(&bytes))
            .map_err(|e| crate::error(400, format!("Invalid JSON: {e}")))
    }
    /// The body as JSON, as a JS value (`await ctx.request.json()` in compiled TS).
    pub async fn json_value(&self) -> Result<Value> {
        Ok(Value::from(self.json::<serde_json::Value>().await?))
    }
    /// A form body as name/value pairs: urlencoded, or the text fields of `multipart/form-data`
    /// (file parts skipped, as `route()` bodies do in TS). A broken multipart body is a 400.
    pub async fn form(&self) -> Result<Vec<(String, String)>> {
        if let Some(boundary) = self.header("content-type").and_then(crate::multipart::boundary) {
            let bytes = self.bytes().await?;
            return crate::multipart::text_fields(&bytes, &boundary)
                .ok_or_else(|| crate::error(400, "Invalid multipart form"));
        }
        if crate::http_rules::media_type(self.header("content-type")) == "multipart/form-data" {
            return Err(crate::error(400, "Invalid multipart form"));
        }
        // Not `text()`: a urlencoded body is parsed from its bytes, and keeps a byte-order mark it starts with.
        Ok(crate::url::query_pairs(&String::from_utf8_lossy(&self.bytes().await?)))
    }
    /// `await ctx.request.formData()` for compiled TS: the form's fields by name, the first value of each
    /// (`form.get(name)`). A text field is a string. A file part is a [`Value::File`] whose bytes are a slice
    /// of the body: the form holds what the body limit let in, once. A broken multipart body is a 400.
    pub async fn form_data(&self) -> Result<Value> {
        let Some(boundary) = self.header("content-type").and_then(crate::multipart::boundary) else {
            return Ok(crate::js::form_value(self.form().await?));
        };
        let body = self.bytes().await?;
        let parts =
            crate::multipart::parts(&body, &boundary).ok_or_else(|| crate::error(400, "Invalid multipart form"))?;
        let read_at = self.platform.now_ms().floor();
        Ok(crate::js::form_fields(parts.into_iter().map(|part| part.field(read_at))))
    }
    /// As a JS object, for compiled TS (`{ params, url, locals, ... }`).
    pub fn to_value(&self) -> Value {
        // What the plugins derived first: a key of the context's own is never one of theirs (`derive` refuses it).
        let derived: Vec<(String, Value)> =
            self.derived.lock().map(|d| d.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
        Value::object(
            derived.into_iter().chain(
                [
                    ("params", Value::object(self.params.iter().map(|(k, v)| (k.clone(), Value::str(v.as_str()))))),
                    (
                        "url",
                        Value::object([
                            ("href", Value::str(self.url.href())),
                            ("pathname", Value::str(self.url.pathname.as_str())),
                            ("search", Value::str(self.url.search.as_str())),
                            ("origin", Value::str(self.url.origin())),
                            ("host", Value::str(self.url.host.as_str())),
                        ]),
                    ),
                    ("locals", Value::Object(Arc::new(self.locals.lock().map(|l| l.clone()).unwrap_or_default()))),
                    ("route", self.route_value()),
                    ("search", self.search()),
                    ("locale", Value::str(self.locale.as_str())),
                    ("job", self.job.as_ref().map_or(Value::Undefined, crate::jobs::JobInfo::to_value)),
                    ("tls", self.tls_value()),
                ]
                .map(|(k, v)| (k.to_string(), v)),
            ),
        )
    }

    /// `ctx.tls.peer`: the client certificate of a mutual-TLS connection, verified against `server.tls.clientCa`.
    pub fn tls_peer(&self) -> Option<Arc<crate::spec::TlsPeer>> {
        self.platform.tls_peer()
    }

    /// `ctx.tls` as compiled TypeScript reads it: `{ peer }`, `peer` undefined without a client certificate.
    pub fn tls_value(&self) -> Value {
        let peer = self.tls_peer().map_or(Value::Undefined, |p| {
            Value::object([
                ("subject", Value::str(p.subject.as_str())),
                ("sans", Value::array(p.sans.iter().map(|s| Value::str(s.as_str())).collect())),
                ("fingerprint256", Value::str(p.fingerprint256.as_str())),
                ("notAfter", Value::str(p.not_after.as_str())),
            ])
        });
        Value::object([("peer", peer)])
    }
}

/// Deferred work (`ctx.defer`) running at once, in this process.
static DEFERRED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

#[cfg(test)]
mod response_changes {
    use super::*;

    #[test]
    fn cookies_and_non_ascii_fields() {
        let mut request = http::Request::new(());
        request
            .headers_mut()
            .insert("cookie", http::HeaderValue::from_bytes("city=Zürich; id=before".as_bytes()).unwrap());
        request.headers_mut().insert("x-note", http::HeaderValue::from_bytes(b"caf\xe9").unwrap());
        let ctx = Ctx::new(
            request.into_parts().0,
            Url::new("http", "localhost", "/"),
            Body::Empty,
            Arc::new(crate::platform::TestPlatform::default()),
        );
        assert_eq!(ctx.header_value("x-note").unwrap().as_str(), Some("café"));
        assert_eq!(ctx.cookie("id").as_deref(), Some("before"));
        ctx.set_cookie("id", "new value", &Value::Undefined);
        assert_eq!(ctx.cookie("id").as_deref(), Some("new value"));
        ctx.delete_cookie("id", &Value::Undefined);
        assert_eq!(ctx.cookie("id"), None);
        assert!(ctx.try_set_cookie("bad name", "x", &Value::Undefined).is_err());
        assert_eq!(crate::response::redirect("/é", 303).headers()["location"], "/%C3%A9");
    }
}
