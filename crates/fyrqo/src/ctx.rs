//! The request context loaders, actions, endpoints and hooks receive (`RequestContext`).

use crate::js::{Object, Value};
use crate::router::Params;
use crate::{Body, Error, Platform, Result, Url};
use bytes::Bytes;
use futures_util::future::{FutureExt, Shared};
use http::{HeaderMap, Method};
use std::sync::atomic::Ordering::Relaxed;
use std::sync::{Arc, Mutex};

mod stores;

/// One request. Shared (`Arc<Ctx>`) between the layout loaders and the page loader, which run
/// in parallel; everything mutable sits behind a lock.
pub struct Ctx {
    pub method: Method,
    pub url: Url,
    /// The address as the visitor sent it, where the path of `url` is written another way: what `ctx.request.url` says
    /// in the JavaScript beside a server.
    pub(crate) asked: Option<Arc<str>>,
    /// Whether the answer has left the app, for the JavaScript beside a server.
    pub(crate) sent: Option<crate::beside::Sent>,
    /// What the app gives each of its requests: `ctx.kv`, `ctx.db`…, read as the request's own.
    pub(crate) services: Arc<Services>,
    pub headers: HeaderMap,
    pub params: Params,
    /// `ctx.route.id`: the matched route's id (`/blog/[slug]`), a channel connection's path, `None` where no route
    /// matched.
    pub(crate) route_id: Option<Arc<str>>,
    pub platform: Arc<dyn Platform>,
    pub(crate) body: Mutex<Option<Body>>,
    /// The route found ahead for `handle` (its `ctx.route.id`), until routing takes it.
    pub(crate) ahead: Mutex<Option<crate::app::Found>>,
    /// What answers this request, once routed: its rules (RFC 0019 §7). Shared by the copies made past routing.
    pub(crate) answered_by: Arc<std::sync::OnceLock<crate::app::AnsweredBy>>,
    /// Values hooks put here for loaders (`ctx.locals.user`).
    pub locals: Mutex<Object>,
    /// What the plugins' `derive` put on the context (`ctx.tenant`, RFC 0031): read with [`Ctx::derived`].
    pub derived: Mutex<Object>,
    /// The plugins whose `after` runs on this request's answer (their index), in the order they entered.
    pub(crate) plugins_entered: Mutex<Vec<usize>>,
    pub(crate) access: crate::app::Access,
    /// Typed values for Rust code (`ctx.extensions.lock().insert(user)`).
    pub extensions: Mutex<http::Extensions>,
    /// What the app sets for the answer, whatever that will be (`ctx.setHeader`, `ctx.cookies`). Shared by the copies
    /// made past routing: when `handle` fails after `resolve`, its error page has what the route set too.
    pub(crate) out_headers: Arc<Mutex<HeaderMap>>,
    /// The answer is the visitor's own: the app read a cookie they sent (`ctx.cookies.get`), or a guard that may know
    /// them decides. Shared by the copies made past routing.
    pub(crate) own: Arc<std::sync::atomic::AtomicBool>,
    /// `ctx.job`: in a job's run, which job and which attempt.
    pub job: Option<crate::jobs::JobInfo>,
    /// Validated `route()` input: `{ params, query, body }`.
    pub input: std::sync::OnceLock<Value>,
    /// The query string parsed with the route's `search` schema (`ctx.search`).
    pub search: std::sync::OnceLock<Value>,
    /// The request's locale (`ctx.locale`): resolved from the URL, cookie or header with `i18n`, else the app's `lang`.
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
    /// What this request tells the server in front (its route, its phases), when asked or in dev. Shared by the copies
    /// made past routing.
    pub(crate) observed: Option<Arc<crate::timing::Observed>>,
    /// The app's body codecs (RFC 0031 §6), set when an endpoint is called: a `route()`'s own `after` hooks get the
    /// data its handler returned written by `Accept`, as on the TS runtime.
    pub(crate) codecs: std::sync::OnceLock<crate::codec::Codecs>,
    /// The request is the TypeScript server's, and this is what crossed of it for a Rust endpoint.
    pub(crate) crossing: Option<Box<crate::endpoint::Crossing>>,
}

/// The app's stores and hooks, as each request has them.
#[derive(Clone)]
pub struct Services {
    /// `app.cdn`: where `revalidate_tag` purges the CDN's copies too.
    pub(crate) cdn: Option<Arc<crate::spec::CdnOptions>>,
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
    /// `ctx.channels` (`src/channels`).
    pub channels: Option<crate::realtime::Channels>,
    /// `audit` from hooks: where `ctx.audit` events go; without it, one JSON line on stdout.
    pub(crate) audit_sink: Option<crate::app::AuditFn>,
    /// `handleError` from hooks: where a failure of deferred work (`ctx.defer`) is reported.
    pub(crate) on_error: Option<crate::jobs::JobFn>,
    /// `app.deferMaxTasks`: deferred tasks running at once per instance; past it, `defer` awaits its task.
    pub(crate) defer_max: usize,
}

impl Default for Services {
    fn default() -> Services {
        Services {
            cdn: None,
            store: None,
            regenerating: None,
            cache_index: None,
            kv: None,
            db: None,
            files: None,
            named: Arc::default(),
            jobs: None,
            channels: None,
            audit_sink: None,
            on_error: None,
            defer_max: usize::try_from(crate::defaults::BACKGROUND_MAX_TASKS).unwrap_or(usize::MAX),
        }
    }
}

/// The services of a request that no app has: none.
fn services() -> Arc<Services> {
    static NONE: std::sync::LazyLock<crate::near::Near<Services>> =
        std::sync::LazyLock::new(|| crate::near::Near::new(Services::default()));
    NONE.get().clone()
}

impl std::ops::Deref for Ctx {
    type Target = Services;
    fn deref(&self) -> &Services {
        &self.services
    }
}

impl std::ops::DerefMut for Ctx {
    fn deref_mut(&mut self) -> &mut Services {
        Arc::make_mut(&mut self.services)
    }
}

impl Ctx {
    /// `ctx.path`: the path that routes and their rules are chosen by, the same for each address of a page. It has the
    /// source language's names, no language prefix and no slash at the end (`/pricing` for `/es/precios`).
    pub fn path(&self) -> &str {
        self.resolution.as_ref().map_or(self.url.pathname.as_str(), |loc| loc.path.as_str())
    }

    pub fn new(parts: http::request::Parts, url: Url, body: Body, platform: Arc<dyn Platform>) -> Ctx {
        Ctx::in_locale(parts, url, body, platform, crate::defaults::LANG.to_string())
    }

    /// A request in `locale`: the app's language, before the request's own is known.
    pub(crate) fn in_locale(
        parts: http::request::Parts,
        url: Url,
        body: Body,
        platform: Arc<dyn Platform>,
        locale: String,
    ) -> Ctx {
        Ctx {
            method: parts.method,
            url,
            asked: None,
            sent: None,
            services: services(),
            headers: parts.headers,
            params: Params::new(),
            route_id: None,
            platform,
            body: Mutex::new(Some(body)),
            ahead: Mutex::default(),
            answered_by: Arc::default(),
            locals: Mutex::new(Object::new()),
            derived: Mutex::new(Object::new()),
            plugins_entered: Mutex::new(Vec::new()),
            access: crate::app::Access::default(),
            extensions: Mutex::new(parts.extensions),
            out_headers: Arc::default(),
            own: Arc::default(),
            job: None,
            input: std::sync::OnceLock::new(),
            search: std::sync::OnceLock::new(),
            locale,
            resolution: None,
            session: None,
            stores: Arc::default(),
            session_error: None,
            nonce: None,
            request_id: Arc::default(),
            observed: None,
            codecs: std::sync::OnceLock::new(),
            crossing: None,
        }
    }

    /// Tells the TypeScript server of something a Rust endpoint did to its request: whether it is one.
    pub(crate) fn crossed(&self, call: impl FnOnce() -> serde_json::Value) -> bool {
        self.crossing.as_ref().map(|crossing| crossing.call(call())).is_some()
    }

    /// `f`, its time from here on added to `phase` when the request is timed; with no timing, `f` alone, no clock read.
    /// No `async fn`, as `unless_panic` says.
    pub(crate) fn timed<T>(&self, phase: crate::timing::Phase, f: impl Future<Output = T>) -> impl Future<Output = T> {
        let timing = self.observed.as_ref().and_then(|o| o.timing.as_ref());
        let since = timing.map(|timing| (timing, self.platform.now_ms()));
        f.map(move |out| {
            if let Some((timing, since)) = since {
                timing.add(phase, self.platform.now_ms() - since);
            }
            out
        })
    }

    /// The validated input of a `route()` endpoint (`{ params, query, body }`), for compiled TypeScript.
    ///
    /// # Panics
    /// In an `#[fyrqo::api]` function behind the TypeScript server: it has these values as its arguments.
    pub fn input(&self) -> Value {
        assert!(
            self.crossing.is_none(),
            "ctx.input() is for compiled TypeScript: the function has it as its arguments"
        );
        self.input.get().cloned().unwrap_or_else(|| {
            Value::object([
                ("params", self.params_value()),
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

    /// `ctx.params` as a JS value.
    pub(crate) fn params_value(&self) -> Value {
        Value::object(self.params.iter().map(|(k, v)| (k.clone(), Value::str(v.as_str()))))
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
            Err(_) => Value::str(crate::response::latin1(bytes)),
        })
    }
    /// A query string value.
    pub fn query(&self, name: &str) -> Option<String> {
        self.url.query(name)
    }
    /// A cookie from the request.
    pub fn cookie(&self, name: &str) -> Option<String> {
        let value = self.sent_cookie(name);
        if value.is_some() {
            self.own.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        value
    }
    /// A guard decides about the request. It often goes by what nobody sees it read (a library for sign-ins is given the
    /// headers), so the cookies or the credentials a request has are enough: what they open is not for everybody.
    pub(crate) fn guarded(&self) {
        if self.headers.contains_key(http::header::COOKIE) || self.headers.contains_key(http::header::AUTHORIZATION) {
            self.own.store(true, std::sync::atomic::Ordering::Relaxed);
        }
    }
    /// [`Ctx::cookie`] for the framework's own use, which makes the answer nobody's.
    pub(crate) fn sent_cookie(&self, name: &str) -> Option<String> {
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
    /// Sets a response header (cookies are appended). One that cannot be sent is left out, and the log says why:
    /// [`Ctx::try_set_header`] gives the error.
    pub fn set_header(&self, name: &str, value: &str) {
        if let Err(e) = self.try_set_header(name, value) {
            eprintln!("[fyrqo] ctx.set_header: {e}");
        }
    }
    /// `ctx.setHeader(name, value)`.
    ///
    /// # Errors
    /// A `TypeError` for a name or a value that no header can have: a line break, or a character past U+00FF.
    pub fn try_set_header(&self, name: &str, value: &str) -> Result<()> {
        let (k, v) = crate::response::header(name, value)?;
        if let Ok(mut h) = self.out_headers.lock() {
            if k == http::header::SET_COOKIE {
                h.append(k, v);
            } else {
                h.insert(k, v);
            }
        }
        Ok(())
    }
    /// What the server refuses a request with: an error like the app's, so an API gets JSON and a browser the error
    /// page. `fields` go on the answer, and no cache keeps it.
    pub(crate) fn refusal(&self, status: u16, message: &str, fields: &[(&str, &str)]) -> crate::Error {
        for (name, value) in [("cache-control", "no-store")].iter().chain(fields) {
            self.set_header(name, value);
        }
        crate::error(status, message)
    }
    /// The 413 of a body over the route's `bodyLimit`, whether its `Content-Length` says so or its bytes do once read.
    /// The connection is closed: the rest of the body is not read.
    pub(crate) fn too_large(&self) -> crate::Error {
        self.refusal(413, "Payload Too Large", &[("connection", "close")])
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

    pub(crate) fn with_session<T>(&self, f: impl FnOnce(&mut crate::session::State) -> T) -> Result<T> {
        let Some(s) = &self.session else {
            return Err(Error::Other(
                self.session_error
                    .as_deref()
                    .unwrap_or(
                        "[fyrqo] ctx.session needs the sessions plugin in fyrqo.config.ts: `plugins: [sessions()]`",
                    )
                    .to_string(),
            ));
        };
        let mut guard = s.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        guard.used = true;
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
        let json = value.json_tree()?;
        if self.session.is_some() {
            self.crossed(|| serde_json::json!(["set", key, json]));
        }
        self.with_session(|s| s.set(key, json)).map(|()| Value::Undefined)
    }
    /// `ctx.session.delete(key)`.
    pub fn session_delete(&self, key: &str) -> Result<Value> {
        if self.session.is_some() {
            self.crossed(|| serde_json::json!(["delete", key]));
        }
        self.with_session(|s| s.delete(key)).map(|()| Value::Undefined)
    }
    /// `await ctx.session.regenerate()`.
    pub fn session_regenerate(&self) -> Result<Value> {
        self.session_renewed(|| serde_json::json!(["regenerate"]))
    }
    /// The new id of `call`, which the TypeScript server gets when this is an endpoint behind it.
    pub(crate) fn session_renewed(&self, call: impl FnOnce() -> serde_json::Value) -> Result<Value> {
        let now = self.now_s();
        // (The TypeScript server writes the event itself when it does it.)
        if self.session.is_some() && !self.crossed(call) {
            self.audit("session.regenerated", Value::object::<_, String>([]));
        }
        self.with_session(|s| s.regenerate(now)).map(|()| Value::Undefined)
    }
    /// `ctx.session.destroy()`.
    pub fn session_destroy(&self) -> Result<Value> {
        self.session_dropped(|| serde_json::json!(["destroy"]))
    }
    /// The end of the session by `call`, as [`Ctx::session_renewed`].
    pub(crate) fn session_dropped(&self, call: impl FnOnce() -> serde_json::Value) -> Result<Value> {
        let now = self.now_s();
        if self.session.is_some() && !self.crossed(call) {
            self.audit("session.destroyed", Value::object::<_, String>([]));
        }
        self.with_session(|s| s.destroy(now)).map(|()| Value::Undefined)
    }
    /// The id of a session the visitor already has: `None` with sessions off or a new one (its id changes on each
    /// request until the cookie comes back).
    pub fn known_session_id(&self) -> Option<String> {
        let crossed = self.crossing.is_some();
        self.with_session(|s| (!s.is_new && !(crossed && s.other)).then(|| s.id.clone())).ok().flatten()
    }
    /// `ctx.session.id`.
    ///
    /// # Errors
    /// Without sessions. In a Rust endpoint behind the TypeScript server also after `regenerate()` or `destroy()`: that
    /// server draws the new id once the function has returned.
    pub fn session_id(&self) -> Result<Value> {
        let crossed = self.crossing.is_some();
        self.with_session(|s| (!(crossed && s.other)).then(|| Value::str(s.id())))?.ok_or_else(|| {
            crate::other(
                "ctx.session: the TypeScript server draws the new id once this Rust function has returned, so it has \
                 none yet",
            )
        })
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
    /// id and the address, to `audit` in hooks, else one JSON line on stdout. One the hook fails on is a line on stderr.
    pub fn audit(&self, event: &str, details: Value) {
        if self.crossing.is_some() {
            let details = match &details {
                Value::Object(_) => {
                    details.json_tree().unwrap_or_else(|e| serde_json::json!({ "error": e.to_string() }))
                }
                _ => serde_json::json!({}),
            };
            self.crossed(|| serde_json::json!(["audit", event, details]));
            return;
        }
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
        let line = |entry: Value| Value::object([("audit", entry)]).to_json().unwrap_or_default();
        match &self.audit_sink {
            Some(sink) => {
                let kept = entry.clone();
                // The hook lost it: the log still has the event.
                let lost = move || eprintln!("{}", line(kept));
                crate::background::run(&self.platform, "audit", || sink(entry), lost);
            }
            None => println!("{}", line(entry)),
        }
    }

    /// `ctx.defer(task)`: runs `task` after the response has been sent, never delaying it (the host keeps it
    /// alive; servers finish it before a graceful stop). A failure goes to `handleError` (`where: "background"`).
    /// Past `app.deferMaxTasks` at once, it is awaited here instead: back-pressure, not an unbounded queue.
    pub async fn defer(self: &Arc<Self>, task: crate::BoxFuture<'static, Result<Value>>) {
        let ctx = self.clone();
        let full = DEFERRED.fetch_add(1, Relaxed) >= self.defer_max;
        let place = Place;
        let run: crate::BoxFuture<'static, ()> = Box::pin(async move {
            let _place = place;
            let done = crate::error::unless_panic("the task", task).await;
            if let Err(e) = done.and_then(crate::answers::unless_error)
                && !ctx.ended_with_visitor(&e)
            {
                crate::app::report_error(
                    ctx.on_error.as_ref(),
                    &e.to_string(),
                    &ctx,
                    "background",
                    200,
                    "deferred work failed",
                );
            }
        });
        if !full {
            return crate::platform::background(&self.platform, run);
        }
        let mut awaited = Awaited(&self.platform, Some(run.shared()));
        if let Some(run) = &awaited.1 {
            run.clone().await;
        }
        awaited.1 = None;
    }

    /// Whether `e` says that the visitor has left, and work made with `ctx.request.signal` ended with that: not an error
    /// of the app's.
    pub(crate) fn ended_with_visitor(&self, e: &Error) -> bool {
        matches!(e, Error::Thrown { name: "AbortError", .. }) && self.platform.gone().now_or_never().is_some()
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
    ///
    /// # Panics
    /// In a Rust endpoint behind the TypeScript server, for a value that JSON has no form for (a `Map`, a function, a
    /// client of a database): the request ends with a 500, and the log says what to do.
    pub fn local(&self, name: &str) -> Value {
        let value = self.locals.lock().ok().and_then(|l| l.get(name).cloned());
        // One that the function set itself is there.
        if let (None, Some(crossing)) = (&value, &self.crossing) {
            crossing.assert_came("ctx.locals", name);
        }
        value.unwrap_or_default()
    }
    /// A value a plugin's `derive` put on the context (`ctx.tenant`), `undefined` without it.
    ///
    /// # Panics
    /// As [`Ctx::local`].
    pub fn derived(&self, name: &str) -> Value {
        if let Some(crossing) = &self.crossing {
            crossing.assert_came("ctx", name);
        }
        self.derived.lock().ok().and_then(|d| d.get(name).cloned()).unwrap_or_default()
    }
    pub fn set_local(&self, name: &str, value: Value) {
        // In its place among the calls: an audit event says who the user was at that moment.
        if self.crossing.is_some()
            && let Ok(json) = value.json_tree()
        {
            self.crossed(|| serde_json::json!(["local", name, json]));
        }
        if let Ok(mut l) = self.locals.lock() {
            l.insert(name.to_string(), value);
        }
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
    /// parameter receives, so it can reach `ctx.platform` and its bindings. (An `#[fyrqo::api]` function gets its
    /// request's own context, and this one when TypeScript calls it as an export.)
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
        if self.crossing.is_some() {
            return Err(crate::endpoint::no_body());
        }
        let body = self.body.lock().ok().and_then(|mut b| b.take());
        if body.is_none() && self.input.get().is_some() {
            return Err(crate::endpoint::read_already());
        }
        let limit = self.body_limit();
        let read = body.unwrap_or_default().bytes_while(limit, inspect).await;
        read.map_err(|e| match crate::body::unread(&e, limit.is_some(), &*self.platform) {
            crate::Error::Http { status: 413, .. } => self.too_large(),
            e => e,
        })
    }
    /// The body as text, decoded as `request.text()` decodes it (a leading byte-order mark is dropped).
    pub async fn text(&self) -> Result<String> {
        Ok(crate::body::utf8(&self.bytes().await?))
    }
    async fn parsed<T: serde::de::DeserializeOwned>(&self) -> Result<serde_json::Result<T>> {
        let bytes = self.bytes().await?;
        // `request.json()` decodes the text first, so a file saved with a byte-order mark parses.
        Ok(serde_json::from_slice(crate::body::without_bom(&bytes)))
    }
    /// The body as JSON; a parse error is a 400.
    pub async fn json<T: serde::de::DeserializeOwned>(&self) -> Result<T> {
        self.parsed().await?.map_err(|e| crate::error(400, format!("Invalid JSON: {e}")))
    }
    /// The body as JSON, as a JS value (`await ctx.request.json()` in compiled TS). A parse error is a 400 in the words
    /// of the TypeScript server, which leaves out what its parser says: each JavaScript engine says it another way.
    pub async fn json_value(&self) -> Result<Value> {
        let value: serde_json::Value = self.parsed().await?.map_err(|_| crate::error(400, "Invalid JSON"))?;
        Ok(Value::from(value))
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
            // As the TypeScript server: a form says that it is one. `form()` above also takes one that does not.
            return match crate::http_rules::media_type(self.header("content-type")).as_str() {
                "application/x-www-form-urlencoded" | "multipart/form-data" => {
                    Ok(crate::js::form_value(self.form().await?))
                }
                _ => Err(crate::error(400, "Expected a form")),
            };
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
                    ("params", self.params_value()),
                    ("url", self.url.to_value()),
                    ("path", Value::str(self.path())),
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

/// One of [`DEFERRED`], given back however its task ends.
struct Place;

impl Drop for Place {
    fn drop(&mut self) {
        DEFERRED.fetch_sub(1, Relaxed);
    }
}

/// Deferred work that its request waits for. When that ends first, because the visitor left, the host does the rest.
struct Awaited<'a>(&'a Arc<dyn Platform>, Option<Shared<crate::BoxFuture<'static, ()>>>);

impl Drop for Awaited<'_> {
    fn drop(&mut self) {
        if let Some(rest) = self.1.take() {
            crate::platform::background(self.0, Box::pin(rest));
        }
    }
}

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
