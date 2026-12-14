//! The app: routes, layouts, loaders, actions, endpoints, hooks, error pages, ISR. A port of
//! `@fyrqo/server` `createHandler`, answering the same requests with the same responses.

use crate::cache::{CacheEntry, CacheStore, MemoryCache, cache_key};
use crate::cors::{is_preflight, preflight, with_cors};
use crate::defaults as d;
use crate::html::{SWAP_SCRIPT, escape, etag, tag, with_nonce};
use crate::http_rules::none_match;
use crate::js::Value;
use crate::options::{AppOptions, ClientManifest, Css};
use crate::render::{IslandUse, Render};
use crate::response::{Buffered, html, json_status, redirect, text};
use crate::router::{Matcher, Params, PrefixMatcher};
use crate::{Body, BoxFuture, Ctx, Error, MaybeSend, Platform, Request, Response, Result, Url};
use bytes::Bytes;
use futures_util::future::{FutureExt, Shared};
use futures_util::stream::{FuturesUnordered, StreamExt};
use http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use indexmap::IndexMap;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};

/// Pages regenerating right now, by cache key: each render with its number, one render per page however many
/// requests arrive. The request context shares it, so `revalidate_path` takes a page's render out: that render
/// began before the change and is not stored, and the next request renders anew. A page is in it only while
/// it renders, so it is as large as the renders running at once, never as the traffic so far.
pub(crate) type Regenerating = Arc<Mutex<HashMap<String, (u64, Shared<BoxFuture<'static, Option<CacheEntry>>>)>>>;

macro_rules! shared_fn {
    ($(#[$m:meta])* $name:ident = $($sig:tt)*) => {
        $(#[$m])*
        #[cfg(not(target_arch = "wasm32"))]
        pub type $name = Arc<dyn $($sig)* + Send + Sync>;
        $(#[$m])*
        #[cfg(target_arch = "wasm32")]
        pub type $name = Arc<dyn $($sig)*>;
    };
}

shared_fn!(/// A loader or action: `(ctx) -> data`.
    LoadFn = Fn(Arc<Ctx>) -> BoxFuture<'static, Result<Value>>);
shared_fn!(/// A component render: `(render, props) -> HTML`.
    RenderFn = Fn(Render, Value) -> BoxFuture<'static, Result<Value>>);
shared_fn!(/// `head` export: `({ params, url, data }) -> { title, description, meta, links }`.
    HeadFn = Fn(&Value) -> Value);
shared_fn!(/// An endpoint method handler.
    HandlerFn = Fn(Arc<Ctx>) -> BoxFuture<'static, Result<Response>>);
shared_fn!(/// `handle` from hooks: call `next.resolve(ctx)` to continue.
    HookFn = Fn(Arc<Ctx>, Next) -> BoxFuture<'static, Result<Response>>);
shared_fn!(/// `handleError` from hooks: `{ error: { name, message }, ctx: { requestId, url, request, params }, status, where }`.
    ErrorFn = Fn(Value) -> BoxFuture<'static, Result<Value>>);
shared_fn!(/// `audit` from hooks: gets each `ctx.audit` event, `{ event, at, requestId, ip, user, details }`.
    AuditFn = Fn(Value) -> BoxFuture<'static, Result<Value>>);
shared_fn!(/// `init` from hooks: runs once, with `{ env }`, before the first request is answered.
    InitFn = Fn(Value) -> BoxFuture<'static, Result<Value>>);
/// What a `before` hook gives: go on (with `{ locals }` to add to the request's), or the answer itself.
pub enum Before {
    Next(Value),
    Answer(Response),
}
shared_fn!(/// A `before` hook (RFC 0019 §6): after the guards, before the handler.
    BeforeFn = Fn(Arc<Ctx>) -> BoxFuture<'static, Result<Before>>);
shared_fn!(/// An `after` hook (RFC 0019 §6): gets the response and gives back the one to send.
    AfterFn = Fn(Arc<Ctx>, Response) -> BoxFuture<'static, Result<Response>>);
shared_fn!(
    /// Reports a failure while a response streams.
    StreamErrorFn = Fn(String)
);

/// A `+page`.
#[derive(Clone)]
pub struct PageModule {
    pub render: RenderFn,
    /// `export const guard`: runs before the loaders and the action.
    pub guard: Option<LoadFn>,
    /// `export const before`: after the guards, in order; `{ locals }` they return is added to `ctx.locals`.
    pub before: Vec<BeforeFn>,
    /// `export const after`: on the response, last first.
    pub after: Vec<AfterFn>,
    /// `export const rateLimit`.
    pub rate_limit: Option<crate::spec::RateLimitRule>,
    /// `export const idempotent = { ttl }`: the action runs once per `Idempotency-Key`; seconds a first answer is kept.
    pub idempotent: Option<u64>,
    pub load: Option<LoadFn>,
    pub action: Option<LoadFn>,
    pub head: Option<HeadFn>,
    /// `export const ssr = false`: a client-only page.
    pub ssr: bool,
    pub revalidate: Option<f64>,
    pub cache: Option<String>,
    pub prerender: bool,
    /// Island id/name for a client-only page.
    pub client: Option<(String, String)>,
    /// `export const search = …`: the page's props get `search` (`ctx.search`).
    pub search: bool,
}

impl PageModule {
    pub fn new(render: RenderFn) -> PageModule {
        PageModule {
            render,
            guard: None,
            before: Vec::new(),
            after: Vec::new(),
            rate_limit: None,
            idempotent: None,
            load: None,
            action: None,
            head: None,
            ssr: true,
            revalidate: None,
            cache: None,
            prerender: false,
            client: None,
            search: false,
        }
    }
}

/// A `+layout`.
#[derive(Clone)]
pub struct LayoutModule {
    pub render: RenderFn,
    pub load: Option<LoadFn>,
    pub head: Option<HeadFn>,
    /// `export const guard`: covers every page and endpoint below this layout.
    pub guard: Option<LoadFn>,
    /// `export const before`: for every route below this layout, after the global ones.
    pub before: Vec<BeforeFn>,
    /// `export const after`: for every route below this layout, before the global ones.
    pub after: Vec<AfterFn>,
}

/// An error page (`+error` / `+404`) with its layouts.
#[derive(Clone)]
pub struct Boundary {
    pub page: PageModule,
    pub layouts: Vec<Arc<LayoutModule>>,
}

/// A `+server` file: handlers by method.
#[derive(Clone, Default)]
pub struct EndpointModule {
    pub handlers: IndexMap<String, HandlerFn>,
    /// `export const guard`: runs before every method's handler.
    pub guard: Option<LoadFn>,
    /// `export const before`: after the guards, before every method's handler.
    pub before: Vec<BeforeFn>,
    /// `export const after`: on every method's response.
    pub after: Vec<AfterFn>,
    /// `export const rateLimit`.
    pub rate_limit: Option<crate::spec::RateLimitRule>,
    /// `export const idempotent = { ttl }`: unsafe methods run once per `Idempotency-Key`.
    pub idempotent: Option<u64>,
}

/// One route.
#[derive(Clone)]
pub struct Route {
    pub id: String,
    pub pattern: String,
    pub page: Option<PageModule>,
    pub layouts: Vec<Arc<LayoutModule>>,
    pub loading: Option<RenderFn>,
    pub error: Option<Arc<Boundary>>,
    pub not_found: Option<Arc<Boundary>>,
    pub endpoint: Option<EndpointModule>,
}

impl Route {
    pub fn new(pattern: &str) -> Route {
        Route {
            id: pattern.to_string(),
            pattern: pattern.to_string(),
            page: None,
            layouts: Vec::new(),
            loading: None,
            error: None,
            not_found: None,
            endpoint: None,
        }
    }
}

/// Error pages for URLs that match no route, by folder.
#[derive(Clone)]
pub struct Fallback {
    pub pattern: String,
    pub error: Option<Arc<Boundary>>,
    pub not_found: Option<Arc<Boundary>>,
}

/// Continues a request past `handle` in hooks.
pub struct Next {
    app: Arc<Inner>,
}

impl Next {
    pub async fn resolve(&self, ctx: Arc<Ctx>) -> Response {
        self.app.run(ctx).await
    }
}

/// Head data collected from layouts and the page.
#[derive(Clone, Debug, Default)]
pub struct HeadData {
    pub title: Option<String>,
    pub description: Option<String>,
    pub meta: Vec<Vec<(String, String)>>,
    pub links: Vec<Vec<(String, String)>>,
}

impl HeadData {
    fn merge(&mut self, h: &Value) {
        if !matches!(h, Value::Object(_)) {
            return;
        }
        let title = h.get("title");
        if !matches!(title, Value::Undefined) {
            self.title = Some(title.to_js_string());
        }
        let desc = h.get("description");
        if !matches!(desc, Value::Undefined) {
            self.description = Some(desc.to_js_string());
        }
        let attrs = |v: &Value| v.entries().into_iter().map(|(k, v)| (k, v.to_js_string())).collect::<Vec<_>>();
        self.meta.extend(h.get("meta").items().iter().map(attrs));
        self.links.extend(h.get("links").items().iter().map(attrs));
    }
}

struct Inner {
    matcher: Matcher<Arc<Route>>,
    hooks: Option<HookFn>,
    /// `before` and `after` from `src/hooks.ts`: around every route.
    before: Vec<BeforeFn>,
    after: Vec<AfterFn>,
    /// `handleError` from `src/hooks.ts`.
    on_error: Option<ErrorFn>,
    /// `audit` from `src/hooks.ts`.
    audit: Option<AuditFn>,
    /// `init` from `src/hooks.ts`, and its one run once started (every caller awaits the same one).
    init: Option<InitFn>,
    started: std::sync::OnceLock<Shared<BoxFuture<'static, std::result::Result<(), String>>>>,
    fallbacks: Vec<(PrefixMatcher, Fallback)>,
    not_found: Option<PageModule>,
    manifest: Arc<ClientManifest>,
    /// The island loader's `<script>`, `[in order, async]`: made once, not on every page that has islands.
    loaders: [Arc<str>; 2],
    options: AppOptions,
    trusted: Vec<String>,
    store: Arc<dyn CacheStore>,
    kv: Arc<dyn crate::data::KvStore>,
    db: Option<Arc<dyn crate::data::Database>>,
    files: Option<Arc<dyn crate::data::FileStore>>,
    /// `route()` input schemas by `"METHOD /pattern"`.
    operations: HashMap<String, crate::schema::Operation>,
    /// `src/channels/<name>.ts`, by name.
    channels: HashMap<String, Arc<crate::realtime::Channel>>,
    regenerating: Regenerating,
    /// Numbers the renders in `regenerating`.
    renders: std::sync::atomic::AtomicU64,
    /// The write to the store on its way for a page, with the delete that follows it when an invalidation came
    /// meanwhile. The next write of that page waits for it: an earlier render's late answer then cannot delete the
    /// newer copy, or land after it, whatever the store does first (make a write visible or acknowledge it).
    writing: Mutex<HashMap<String, Shared<BoxFuture<'static, ()>>>>,
    /// `images` as a JS value, for `<Image>` (`fyrqo::image`).
    image_options: Arc<Value>,
    /// `i18n`: catalogs and locale rules, read once.
    i18n: Option<Arc<crate::i18n::I18n>>,
}

/// A Fyrqo app: a WinterTC-style fetch handler (`app.fetch(request, platform)`).
#[derive(Clone)]
pub struct App {
    inner: Arc<Inner>,
}

/// Builds an [`App`].
#[derive(Default)]
pub struct AppBuilder {
    routes: Vec<Route>,
    hooks: Option<HookFn>,
    before: Vec<BeforeFn>,
    after: Vec<AfterFn>,
    on_error: Option<ErrorFn>,
    audit: Option<AuditFn>,
    init: Option<InitFn>,
    fallbacks: Vec<Fallback>,
    not_found: Option<PageModule>,
    manifest: ClientManifest,
    options: AppOptions,
    store: Option<Arc<dyn CacheStore>>,
    kv: Option<Arc<dyn crate::data::KvStore>>,
    db: Option<Arc<dyn crate::data::Database>>,
    files: Option<Arc<dyn crate::data::FileStore>>,
    operations: HashMap<String, crate::schema::Operation>,
    channels: Vec<crate::realtime::Channel>,
    channel_schemas: HashMap<String, crate::realtime::ContractSchemas>,
}

/// Wraps a typed loader/action into a [`LoadFn`].
pub fn data_fn<F, Fut, T>(f: F) -> LoadFn
where
    F: Fn(Arc<Ctx>) -> Fut + MaybeSend + crate::MaybeSync + 'static,
    Fut: Future<Output = Result<T>> + MaybeSend + 'static,
    T: serde::Serialize + 'static,
{
    let f = Arc::new(f);
    Arc::new(move |ctx| {
        let f = f.clone();
        Box::pin(async move { f(ctx).await.map(|t| to_value(&t)) })
    })
}

/// An [`AfterFn`] from an async `after` hook.
pub fn after_fn<F, Fut>(f: F) -> AfterFn
where
    F: Fn(Arc<Ctx>, Response) -> Fut + MaybeSend + crate::MaybeSync + 'static,
    Fut: Future<Output = Result<Response>> + MaybeSend + 'static,
{
    Arc::new(move |ctx, r| Box::pin(f(ctx, r)))
}

/// A [`BeforeFn`] from an async `before` hook.
pub fn before_fn<F, Fut>(f: F) -> BeforeFn
where
    F: Fn(Arc<Ctx>) -> Fut + MaybeSend + crate::MaybeSync + 'static,
    Fut: Future<Output = Result<Before>> + MaybeSend + 'static,
{
    Arc::new(move |ctx| Box::pin(f(ctx)))
}

/// `background(hook)` in `before`: the hook runs after the response (`ctx.defer`), never delaying it, so neither
/// its `locals` nor an answer it gives count.
pub fn background_before(f: BeforeFn) -> BeforeFn {
    Arc::new(move |ctx: Arc<Ctx>| {
        let f = f.clone();
        Box::pin(async move {
            let hook_ctx = ctx.clone();
            // Called inside the deferred task: nothing of the hook runs before the answer.
            ctx.defer(Box::pin(async move { f(hook_ctx).await.map(|_| Value::Undefined) })).await;
            Ok(Before::Next(Value::Undefined))
        })
    })
}

/// Runs `before` hooks in order. `{ locals }` one gives is added to `ctx.locals`; an answer one gives is the
/// response, and the hooks after it and the handler don't run.
async fn run_befores(hooks: &[BeforeFn], ctx: &Arc<Ctx>) -> Result<Option<Response>> {
    for hook in hooks {
        match hook(ctx.clone()).await? {
            Before::Answer(r) => return Ok(Some(r)),
            Before::Next(v) => {
                if let Value::Object(add) = v.get("locals")
                    && let Ok(mut locals) = ctx.locals.lock()
                {
                    locals.extend(add.iter().map(|(k, v)| (k.clone(), v.clone())));
                }
            }
        }
    }
    Ok(None)
}

/// A method's handler with its own hooks (`route({ before, after }, …)`): after validation, `before` in order (an
/// answer stops there), the handler, then `after` last first.
pub fn with_hooks(handler: HandlerFn, before: Vec<BeforeFn>, after: Vec<AfterFn>) -> HandlerFn {
    let hooks = Arc::new((before, after));
    Arc::new(move |ctx: Arc<Ctx>| {
        let (handler, hooks) = (handler.clone(), hooks.clone());
        Box::pin(async move {
            let mut r = match run_befores(&hooks.0, &ctx).await? {
                Some(r) => r,
                None => handler(ctx.clone()).await?,
            };
            for hook in hooks.1.iter().rev() {
                r = hook(ctx.clone(), r).await?;
            }
            Ok(r)
        })
    })
}

/// `background(hook)` in `after`: the hook runs after the response has been sent, with its status and headers
/// (not its body, which is on its way to the client); the response goes on unchanged.
pub fn background_after(f: AfterFn) -> AfterFn {
    Arc::new(move |ctx: Arc<Ctx>, r: Response| {
        let f = f.clone();
        Box::pin(async move {
            let mut head = Response::new(crate::Body::Empty);
            *head.status_mut() = r.status();
            *head.headers_mut() = r.headers().clone();
            let hook_ctx = ctx.clone();
            // Called inside the deferred task: nothing of the hook runs before the answer.
            ctx.defer(Box::pin(async move { f(hook_ctx, head).await.map(|_| Value::Undefined) })).await;
            Ok(r)
        })
    })
}

/// A [`RenderFn`] from an async render function (what the TSX compiler generates).
pub fn render_fn<F, Fut>(f: F) -> RenderFn
where
    F: Fn(Render, Value) -> Fut + MaybeSend + crate::MaybeSync + 'static,
    Fut: Future<Output = Result<Value>> + MaybeSend + 'static,
{
    Arc::new(move |r, p| Box::pin(f(r, p)))
}

/// A [`LoadFn`] from an async loader or action returning a JS value.
pub fn load_fn<F, Fut>(f: F) -> LoadFn
where
    F: Fn(Arc<Ctx>) -> Fut + MaybeSend + crate::MaybeSync + 'static,
    Fut: Future<Output = Result<Value>> + MaybeSend + 'static,
{
    Arc::new(move |ctx| Box::pin(f(ctx)))
}

/// A [`HandlerFn`] from an async endpoint handler.
pub fn handler_fn<F, Fut>(f: F) -> HandlerFn
where
    F: Fn(Arc<Ctx>) -> Fut + MaybeSend + crate::MaybeSync + 'static,
    Fut: Future<Output = Result<Response>> + MaybeSend + 'static,
{
    Arc::new(move |ctx| Box::pin(f(ctx)))
}

/// Wraps a `handleError` function into an [`ErrorFn`].
pub fn error_fn<F, Fut>(f: F) -> ErrorFn
where
    F: Fn(Value) -> Fut + MaybeSend + crate::MaybeSync + 'static,
    Fut: Future<Output = Result<Value>> + MaybeSend + 'static,
{
    Arc::new(move |v| Box::pin(f(v)))
}

pub fn hook_fn<F, Fut>(f: F) -> HookFn
where
    F: Fn(Arc<Ctx>, Next) -> Fut + MaybeSend + crate::MaybeSync + 'static,
    Fut: Future<Output = Result<Response>> + MaybeSend + 'static,
{
    Arc::new(move |ctx, next| Box::pin(f(ctx, next)))
}

/// A [`HeadFn`] from a `head` export (a function of `{ params, url, data }`, or a constant).
pub fn head_fn<F>(f: F) -> HeadFn
where
    F: Fn(Value) -> Result<Value> + MaybeSend + crate::MaybeSync + 'static,
{
    Arc::new(move |v| f(v.clone()).unwrap_or_default())
}

fn boxed<F, Fut, T>(f: F) -> impl Fn(Arc<Ctx>) -> BoxFuture<'static, Result<T>>
where
    F: Fn(Arc<Ctx>) -> Fut + 'static,
    Fut: Future<Output = Result<T>> + MaybeSend + 'static,
{
    move |ctx| Box::pin(f(ctx))
}

impl AppBuilder {
    fn route_mut(&mut self, pattern: &str) -> &mut Route {
        if let Some(i) = self.routes.iter().position(|r| r.pattern == pattern) {
            return &mut self.routes[i];
        }
        self.routes.push(Route::new(pattern));
        self.routes.last_mut().expect("just pushed")
    }

    /// Adds (or replaces) a whole route, e.g. one the TSX compiler generated.
    pub fn route(mut self, route: Route) -> Self {
        self.routes.retain(|r| r.pattern != route.pattern);
        self.routes.push(route);
        self
    }

    /// An API handler: `.api(Method::GET, "/api/users/[id]", get_user)`.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn api<F, Fut>(mut self, method: Method, pattern: &str, f: F) -> Self
    where
        F: Fn(Arc<Ctx>) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Response>> + Send + 'static,
    {
        let r = self.route_mut(pattern);
        r.endpoint.get_or_insert_with(EndpointModule::default).handlers.insert(method.to_string(), Arc::new(boxed(f)));
        self
    }
    #[cfg(target_arch = "wasm32")]
    pub fn api<F, Fut>(mut self, method: Method, pattern: &str, f: F) -> Self
    where
        F: Fn(Arc<Ctx>) -> Fut + 'static,
        Fut: Future<Output = Result<Response>> + 'static,
    {
        let r = self.route_mut(pattern);
        r.endpoint.get_or_insert_with(EndpointModule::default).handlers.insert(method.to_string(), Arc::new(boxed(f)));
        self
    }

    /// The loader of a page route (returns any `Serialize` data, available as `data` in TSX).
    pub fn loader<F, Fut, T>(mut self, pattern: &str, f: F) -> Self
    where
        F: Fn(Arc<Ctx>) -> Fut + MaybeSend + crate::MaybeSync + 'static,
        Fut: Future<Output = Result<T>> + MaybeSend + 'static,
        T: serde::Serialize + 'static,
    {
        let load = data_fn(f);
        if let Some(page) = self.route_mut(pattern).page.as_mut() {
            page.load = Some(load);
        }
        self
    }

    /// The action of a page route (form posts).
    pub fn action<F, Fut, T>(mut self, pattern: &str, f: F) -> Self
    where
        F: Fn(Arc<Ctx>) -> Fut + MaybeSend + crate::MaybeSync + 'static,
        Fut: Future<Output = Result<T>> + MaybeSend + 'static,
        T: serde::Serialize + 'static,
    {
        let action = data_fn(f);
        if let Some(page) = self.route_mut(pattern).page.as_mut() {
            page.action = Some(action);
        }
        self
    }

    /// A typed page loader: `.page_loader::<routes::BlogSlug, _, _, _>(|ctx, params| …)`. The
    /// route is a type from `fyrqo::routes!()`, its params a struct, and the data `fyrqo::Data`.
    pub fn page_loader<R, F, Fut, T>(self, f: F) -> Self
    where
        R: crate::router::Route,
        F: Fn(Arc<Ctx>, R::Params) -> Fut + MaybeSend + crate::MaybeSync + 'static,
        Fut: Future<Output = Result<T>> + MaybeSend + 'static,
        T: serde::Serialize + crate::Data + 'static,
    {
        let f = Arc::new(f);
        self.loader(R::ID, move |ctx: Arc<Ctx>| {
            let f = f.clone();
            async move {
                let params = R::params(&ctx)?;
                f(ctx, params).await
            }
        })
    }

    /// A typed page action (form posts), like [`AppBuilder::page_loader`].
    pub fn page_action<R, F, Fut, T>(self, f: F) -> Self
    where
        R: crate::router::Route,
        F: Fn(Arc<Ctx>, R::Params) -> Fut + MaybeSend + crate::MaybeSync + 'static,
        Fut: Future<Output = Result<T>> + MaybeSend + 'static,
        T: serde::Serialize + crate::Data + 'static,
    {
        let f = Arc::new(f);
        self.action(R::ID, move |ctx: Arc<Ctx>| {
            let f = f.clone();
            async move {
                let params = R::params(&ctx)?;
                f(ctx, params).await
            }
        })
    }

    /// A typed API handler: `.endpoint::<routes::ApiUsersId, _, _>(Method::GET, |ctx, params| …)`.
    pub fn endpoint<R, F, Fut>(self, method: Method, f: F) -> Self
    where
        R: crate::router::Route,
        F: Fn(Arc<Ctx>, R::Params) -> Fut + MaybeSend + crate::MaybeSync + 'static,
        Fut: Future<Output = Result<Response>> + MaybeSend + 'static,
    {
        let f = Arc::new(f);
        self.api(method, R::ID, move |ctx: Arc<Ctx>| {
            let f = f.clone();
            async move {
                let params = R::params(&ctx)?;
                f(ctx, params).await
            }
        })
    }

    /// `handle` (hooks): runs for every request.
    pub fn hooks(mut self, f: HookFn) -> Self {
        self.hooks = Some(f);
        self
    }
    /// `before` in `src/hooks.ts`: runs for every route, before the layouts' and the route's own.
    pub fn before(mut self, f: BeforeFn) -> Self {
        self.before.push(f);
        self
    }
    /// `after` in `src/hooks.ts`: runs on every route's response, after the route's and the layouts' own.
    pub fn after(mut self, f: AfterFn) -> Self {
        self.after.push(f);
        self
    }
    /// `handleError` in `src/hooks.ts`: told of every unexpected error, with `{ error, ctx, status, where }`.
    pub fn on_error(mut self, f: ErrorFn) -> Self {
        self.on_error = Some(f);
        self
    }
    /// `audit` in `src/hooks.ts`: where `ctx.audit` events go, instead of stdout.
    pub fn audit(mut self, f: AuditFn) -> Self {
        self.audit = Some(f);
        self
    }
    /// `init` in `src/hooks.ts`: runs once before the first request is answered; readiness waits for it.
    pub fn init(mut self, f: InitFn) -> Self {
        self.init = Some(f);
        self
    }
    pub fn fallback(mut self, f: Fallback) -> Self {
        self.fallbacks.push(f);
        self
    }
    pub fn not_found(mut self, page: PageModule) -> Self {
        self.not_found = Some(page);
        self
    }
    pub fn manifest(mut self, m: ClientManifest) -> Self {
        self.manifest = m;
        self
    }
    pub fn options(mut self, o: AppOptions) -> Self {
        self.options = o;
        self
    }
    /// Where ISR pages are cached. Default: in memory.
    pub fn cache(mut self, store: Arc<dyn CacheStore>) -> Self {
        self.store = Some(store);
        self
    }

    /// The store behind `ctx.kv` (default: in memory).
    pub fn kv(mut self, kv: Arc<dyn crate::data::KvStore>) -> Self {
        self.kv = Some(kv);
        self
    }

    /// The database behind `ctx.db`.
    pub fn db(mut self, db: Arc<dyn crate::data::Database>) -> Self {
        self.db = Some(db);
        self
    }

    /// The store behind `ctx.files`.
    pub fn files(mut self, files: Arc<dyn crate::data::FileStore>) -> Self {
        self.files = Some(files);
        self
    }

    /// A realtime channel (`src/channels/<name>.ts`), served at `/_fyrqo/ch/<name>`.
    pub fn channel(mut self, channel: crate::realtime::Channel) -> Self {
        self.channels.push(channel);
        self
    }

    /// Channel contracts (`channels.json`): incoming messages are validated against them.
    pub fn channel_schemas(mut self, schemas: HashMap<String, crate::realtime::ContractSchemas>) -> Self {
        self.channel_schemas = schemas;
        self
    }

    /// Input schemas for `route()` endpoints (`operations.json`): validated before the handler.
    pub fn operations(mut self, operations: HashMap<String, crate::schema::Operation>) -> Self {
        self.operations = operations;
        self
    }

    pub fn build(self) -> std::result::Result<App, String> {
        if let Some(c) = self.options.cors_options() {
            c.check()?;
        }
        let mut trusted = self.options.trusted_origins.clone();
        if let Some(c) = self.options.cors_options() {
            trusted.extend(c.origins.iter().filter(|o| *o != "*").cloned());
        }
        let max = self
            .options
            .isr
            .as_ref()
            .and_then(|i| i.max_entries)
            .map_or(usize::try_from(d::ISR_MAX_ENTRIES).unwrap_or(500), |n| usize::try_from(n).unwrap_or(usize::MAX));
        // Deepest folder first, like the TS build's fallbacks.
        let mut fallbacks = self.fallbacks;
        fallbacks.sort_by_key(|f| std::cmp::Reverse(f.pattern.split('/').filter(|s| !s.is_empty()).count()));
        Ok(App {
            inner: Arc::new(Inner {
                matcher: Matcher::new(self.routes.into_iter().map(|r| (r.pattern.clone(), Arc::new(r)))),
                hooks: self.hooks,
                before: self.before,
                after: self.after,
                on_error: self.on_error,
                audit: self.audit,
                init: self.init,
                started: std::sync::OnceLock::new(),
                fallbacks: fallbacks.into_iter().map(|f| (PrefixMatcher::new(&f.pattern), f)).collect(),
                not_found: self.not_found,
                loaders: [loader_script(&self.manifest, false).into(), loader_script(&self.manifest, true).into()],
                manifest: Arc::new(self.manifest),
                image_options: Arc::new(
                    self.options.images.as_ref().map(Value::from_serde).unwrap_or_else(crate::image::default_options),
                ),
                i18n: self.options.i18n.clone().map(|o| Arc::new(crate::i18n::I18n::new(o))),
                options: self.options,
                trusted,
                store: self.store.unwrap_or_else(|| Arc::new(MemoryCache::new(max))),
                kv: self.kv.unwrap_or_else(|| Arc::new(crate::data::MemoryKv::new())),
                db: self.db,
                files: self.files,
                operations: self.operations,
                channels: {
                    let mut schemas = self.channel_schemas;
                    self.channels
                        .into_iter()
                        .map(|c| {
                            let c = match schemas.remove(&c.name) {
                                Some(s) if c.schemas.is_none() => c.schemas(s),
                                _ => c,
                            };
                            (c.name.clone(), Arc::new(c))
                        })
                        .collect()
                },
                regenerating: Arc::new(Mutex::new(HashMap::new())),
                renders: std::sync::atomic::AtomicU64::new(0),
                writing: Mutex::new(HashMap::new()),
            }),
        })
    }
}

static DEFAULT_RULES: std::sync::LazyLock<Vec<crate::spec::HeaderRule>> =
    std::sync::LazyLock::new(crate::headers::default_rules);
const ENDPOINT_METHODS: [&str; 6] = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

fn header_str<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    h.get(name).and_then(|v| v.to_str().ok())
}

fn set_header(h: &mut HeaderMap, name: &str, value: &str) {
    if let (Ok(k), Ok(v)) = (HeaderName::try_from(name), HeaderValue::from_str(value)) {
        h.insert(k, v);
    }
}

fn wants_html(h: &HeaderMap) -> bool {
    header_str(h, "accept").unwrap_or("").contains("text/html")
}

fn is_form(method: &Method, h: &HeaderMap) -> bool {
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return false;
    }
    let t = header_str(h, "content-type").unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    t.is_empty() || t == "application/x-www-form-urlencoded" || t == "multipart/form-data" || t == "text/plain"
}

fn cross_site(ctx: &Ctx, trusted: &[String]) -> bool {
    if let Some(origin) = ctx.header("origin") {
        return origin != ctx.url.origin() && !trusted.iter().any(|t| t == origin);
    }
    ctx.header("sec-fetch-site") == Some("cross-site")
}

fn with_status(mut r: Response, status: u16) -> Response {
    *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    r
}

/// Copies headers set during the request (cookies...) onto an early response.
/// Adds `field` to the response's `Vary` unless it's there (or `*`).
fn vary_on(mut r: Response, field: &'static str) -> Response {
    let vary: Vec<&str> = r.headers().get_all(header::VARY).iter().filter_map(|v| v.to_str().ok()).collect();
    if let Some(v) = crate::http_rules::vary_with(Some(&vary.join(", ")), field)
        && let Ok(v) = HeaderValue::from_str(&v)
    {
        r.headers_mut().insert(header::VARY, v);
    }
    r
}

fn with_headers(mut r: Response, set: &HeaderMap) -> Response {
    // What the response had before: a header set several times (`RateLimit-Policy`) keeps all its values.
    let had: Vec<http::HeaderName> = set.keys().filter(|k| r.headers().contains_key(*k)).cloned().collect();
    for (k, v) in set {
        if *k == header::SET_COOKIE || !had.contains(k) {
            r.headers_mut().append(k.clone(), v.clone());
        }
    }
    r
}

fn html_response(body: String, status: u16, mut headers: HeaderMap) -> Response {
    let mut r = html(body, status);
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    *r.headers_mut() = headers;
    r
}

fn plain_error(status: u16, message: &str, headers: HeaderMap) -> Response {
    html_response(
        format!(
            "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{status}</title></head><body><h1>{status}</h1><p>{}</p></body></html>",
            escape(message)
        ),
        status,
        headers,
    )
}

fn loader_script(m: &ClientManifest, is_async: bool) -> String {
    format!(
        "<script type=\"module\"{}>{}</script>",
        if is_async { " async" } else { "" },
        replace_ci(&m.loader, "</script", "<\\/script")
    )
}

fn replace_ci(s: &str, needle: &str, with: &str) -> String {
    let lower = s.to_ascii_lowercase();
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while let Some(at) = lower[i..].find(needle) {
        out.push_str(&s[i..i + at]);
        out.push_str(with);
        i += at + needle.len();
    }
    out.push_str(&s[i..]);
    out
}

/// What a page adds to the document for its locale and the reader's preferences.
#[derive(Clone, Debug, Default)]
struct PageExtras {
    /// Attributes of `<html>`, with their leading space.
    html: String,
    /// Inline scripts at the top of `<head>` (prerendered pages).
    scripts: String,
    /// Alternate, canonical and `og:locale` tags, after the page's links.
    seo: String,
}

#[allow(clippy::too_many_arguments)]
fn document_start(
    o: &AppOptions,
    m: &ClientManifest,
    head: &HeadData,
    islands: &[IslandUse],
    streaming: bool,
    extras: Option<&PageExtras>,
    path: &str,
    nonce: Option<&str>,
) -> String {
    let nav = o.client_navigation();
    let mut h = String::from("<meta charset=\"utf-8\">");
    // `app.viewport`: its content, or no tag when it is off.
    let viewport = match &o.viewport {
        Some(crate::spec::Toggle::Off) => None,
        Some(crate::spec::Toggle::On(v)) => Some(v.as_str()),
        None => Some(d::VIEWPORT),
    };
    if let Some(content) = viewport {
        h.push_str(&tag("meta", &[("name", "viewport"), ("content", content)]));
    }
    // `security.sri`: the import map goes before any module loads, so `import()` of an island is checked too.
    let modules = !islands.is_empty() || (nav.is_some() && m.router.is_some());
    if let Some(map) = m.import_map.as_ref().filter(|_| modules) {
        h.push_str(&with_nonce(&format!("<script type=\"importmap\">{map}</script>"), nonce));
    }
    if let Some(x) = extras {
        h.push_str(&with_nonce(&x.scripts, nonce));
    }
    // `app.beforePaint`, after Fyrqo's own (a module can read the attributes they set), before any stylesheet.
    // The nonce on the tag only: the script's own text is the module's.
    for script in &m.before_paint {
        match nonce {
            Some(n) => h.push_str(&format!("<script nonce=\"{n}\">{script}</script>")),
            None => h.push_str(&format!("<script>{script}</script>")),
        }
    }
    h.push_str(&format!("<title>{}</title>", escape(head.title.as_deref().unwrap_or(""))));
    if let Some(desc) = head.description.as_deref().filter(|s| !s.is_empty()) {
        h.push_str(&tag("meta", &[("name", "description"), ("content", desc)]));
    }
    fn attrs(a: &[(String, String)]) -> Vec<(&str, &str)> {
        a.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect()
    }
    for m in &head.meta {
        h.push_str(&tag("meta", &attrs(m)));
    }
    for l in &head.links {
        h.push_str(&tag("link", &attrs(l)));
    }
    if let Some(x) = extras {
        h.push_str(&x.seo);
    }
    let mut style =
        if o.view_transitions == Some(false) { String::new() } else { "@view-transition{navigation:auto}".into() };
    if !islands.is_empty() || nav.is_some() || streaming {
        style.push_str("fyrqo-island{display:contents}");
    }
    if nav.is_some() {
        style.push_str("fyrqo-outlet{display:contents}");
    }
    if streaming {
        style.push_str("fyrqo-suspense{display:contents}");
    }
    if let Some(Css::Inline { inline }) = &m.css {
        style.push_str(inline);
    }
    if !style.is_empty() {
        h.push_str(&format!("<style>{}</style>", replace_ci(&style, "</style", "<\\/style")));
    }
    for href in &m.fonts {
        h.push_str(&tag(
            "link",
            &[("rel", "preload"), ("href", href), ("as", "font"), ("type", "font/woff2"), ("crossorigin", "")],
        ));
    }
    if let Some(Css::Href { href }) = &m.css {
        let mut a = vec![("rel", "stylesheet"), ("href", href.as_str())];
        a.extend(m.integrity.get(href).map(|i| ("integrity", i.as_str())));
        h.push_str(&tag("link", &a));
    }
    let mut preload: Vec<&str> = Vec::new();
    let preloads = o.islands.as_ref().and_then(|i| i.preload).unwrap_or(d::ISLAND_PRELOAD);
    for i in islands.iter().filter(|i| preloads && i.strategy == "load") {
        // The island's catalog chunk loads with it (`fyrqo/i18n`).
        for href in std::iter::once(&i.url).chain(i.catalog.as_ref()) {
            if !preload.contains(&href.as_str()) {
                preload.push(href);
            }
        }
    }
    for href in preload {
        let mut a = vec![("rel", "modulepreload"), ("href", href)];
        a.extend(m.integrity.get(href).map(|i| ("integrity", i.as_str())));
        h.push_str(&tag("link", &a));
    }
    if let (Some(nav), Some(router)) = (&nav, &m.router) {
        let mut settings: Vec<(String, Value)> = nav.entries().into_iter().filter(|(k, _)| k != "mode").collect();
        settings.retain(|(k, _)| k != "build" && k != "loading");
        // A page under other path rules for its policies (CSP...) has its own marker: the router
        // loads it as a document, so the browser applies them.
        let build = m.build.clone().unwrap_or_default();
        let key = o.headers.as_deref().map(|r| crate::headers::policy_key(r, path)).unwrap_or_default();
        settings.push(("build".into(), Value::str(if key.is_empty() { build } else { format!("{build}#{key}") })));
        if let Some(l) = &m.loading {
            settings.push(("loading".into(), Value::str(l.as_str())));
        }
        let content = Value::object(settings).to_json().unwrap_or_default();
        h.push_str(&tag("meta", &[("name", "fyrqo-nav"), ("content", &content)]));
        let integrity = m.integrity.get(router).map(|i| format!(" integrity=\"{i}\"")).unwrap_or_default();
        h.push_str(&with_nonce(
            &format!("<script type=\"module\" src=\"{}\"{integrity}></script>", escape(router)),
            nonce,
        ));
    }
    let prerender_off = o.prerender.as_ref().is_some_and(crate::spec::Toggle::is_off);
    if !prerender_off && !o.dev && nav.is_none() {
        let eagerness =
            o.prerender.as_ref().and_then(crate::spec::Toggle::on).map_or(d::SPECULATION_EAGERNESS, |p| p.as_str());
        h.push_str(&with_nonce(&format!(
            "<script type=\"speculationrules\">{{\"prerender\":[{{\"where\":{{\"and\":[{{\"href_matches\":\"/*\"}},{{\"not\":{{\"selector_matches\":\"[data-no-prerender]\"}}}}]}},\"eagerness\":{}}}]}}</script>",
            Value::str(eagerness).to_json().unwrap_or_default()
        ), nonce));
    }
    // The app's own head, from its config: trusted, so its scripts get the nonce too.
    if let Some(extra) = &o.head {
        h.push_str(&with_nonce(extra, nonce));
    }
    let html = match extras {
        Some(x) => x.html.clone(),
        None => format!(" lang=\"{}\"", escape(o.lang.as_deref().unwrap_or(d::LANG))),
    };
    let swap = if streaming { with_nonce(SWAP_SCRIPT, nonce) } else { std::borrow::Cow::Borrowed("") };
    format!("<!doctype html><html{html}><head>{h}</head><body>{swap}")
}

impl App {
    /// The `realtime` app options.
    pub fn realtime_options(&self) -> Option<&crate::realtime::RealtimeOptions> {
        self.inner.options.realtime.as_ref()
    }

    /// A realtime channel by name (`src/channels/<name>.ts`), for in-process transports.
    pub fn channel(&self, name: &str) -> Option<Arc<crate::realtime::Channel>> {
        self.inner.channels.get(name).cloned()
    }

    pub fn builder() -> AppBuilder {
        AppBuilder::default()
    }

    /// Handles one request (the WinterTC `fetch`).
    /// Whether this deployment serves `path`: the build's route lists, narrowed by `FYRQO_ROUTES_INCLUDE` /
    /// `FYRQO_ROUTES_EXCLUDE` as `env` has them. Servers ask it before a prerendered page.
    pub fn served_with(&self, path: &str, env: &dyn Fn(&str) -> Option<String>) -> bool {
        self.inner.served_with(path, env)
    }

    /// Whether the app has an `init` hook (servers report "starting" until it has run).
    pub fn has_init(&self) -> bool {
        self.inner.init.is_some()
    }

    /// Runs `init` from `src/hooks.ts` once, with `{ env }`: the first call starts it, every call awaits the same
    /// run. `Err` carries the failure's message; servers then keep the instance out of rotation.
    pub fn init(&self, env: Value) -> impl Future<Output = std::result::Result<(), String>> + use<> {
        let hook = self.inner.init.clone();
        self.inner
            .started
            .get_or_init(move || {
                let run = async move {
                    let Some(hook) = hook else { return Ok(()) };
                    hook(Value::object([("env".to_string(), env)])).await.map(|_| ()).map_err(|e| e.to_string())
                };
                let boxed: BoxFuture<'static, std::result::Result<(), String>> = Box::pin(run);
                boxed.shared()
            })
            .clone()
    }

    pub async fn fetch(&self, request: Request, platform: Arc<dyn Platform>) -> Response {
        // Hosts that never called `init` (Workers, tests) run it with the first request.
        if self.inner.init.is_some() && self.init(Value::object(Vec::<(String, Value)>::new())).await.is_err() {
            let mut r =
                crate::json_status(&serde_json::json!({ "status": 503, "message": "Service Unavailable" }), 503);
            r.headers_mut().insert(http::header::RETRY_AFTER, http::HeaderValue::from_static("5"));
            return r;
        }
        let inner = self.inner.clone();
        let (parts, body) = request.into_parts();
        let cors = inner.options.cors_options().cloned();
        if let Some(c) = &cors
            && is_preflight(&parts.method, &parts.headers)
        {
            return preflight(&parts.headers, c);
        }
        let scheme = parts.uri.scheme_str().unwrap_or("http").to_string();
        let host = parts
            .uri
            .authority()
            .map(|a| a.as_str().to_string())
            .or_else(|| header_str(&parts.headers, "host").map(str::to_string))
            .unwrap_or_else(|| "localhost".into());
        let target = parts.uri.path_and_query().map_or("/", |p| p.as_str()).to_string();
        let url = Url::new(&scheme, &host, &target);
        let method = parts.method.clone();
        let req_headers = parts.headers.clone();
        crate::platform::set_current(platform.clone());
        let mut ctx = Ctx::new(parts, url, body, platform);
        // The locale, before hooks (they see `ctx.locale`); routes match the path without its prefix.
        match &inner.i18n {
            Some(i18n) => {
                let loc = i18n.resolve(
                    &ctx.url,
                    crate::i18n::LocaleRequest {
                        cookie: header_str(&req_headers, "cookie"),
                        accept_language: header_str(&req_headers, "accept-language"),
                        user_agent: header_str(&req_headers, "user-agent"),
                    },
                );
                ctx.locale.clone_from(&loc.locale);
                ctx.resolution = Some(Arc::new(loc));
            }
            None => ctx.locale = inner.options.lang.clone().unwrap_or_else(|| d::LANG.to_string()),
        }
        ctx.store = Some(inner.store.clone());
        ctx.regenerating = Some(inner.regenerating.clone());
        ctx.kv = Some(inner.kv.clone());
        ctx.db = inner.db.clone();
        ctx.files = inner.files.clone();
        ctx.audit_sink = inner.audit.clone();
        ctx.on_error = inner.on_error.clone();
        // `ctx.session`: read before hooks, so they and every loader see it; written once the answer is ready.
        let session = match &inner.options.session {
            Some(o) => match crate::session::config(o, inner.dev(), &*ctx.platform) {
                Ok(cfg) => {
                    let now = (ctx.platform.now_ms() / 1000.0).floor() as i64;
                    let raw = ctx.cookie(&cfg.cookie);
                    let mut state = crate::session::State::load(raw.as_deref(), &cfg, now);
                    if cfg.store_kv {
                        // The data of a stored session: none there means it was ended on the server.
                        let data = match (&ctx.kv, state.is_new || !state.stored) {
                            (Some(kv), false) => kv.get(&crate::session::store_key(&state.id)).await.ok(),
                            _ => None,
                        };
                        match data.map(|v| v.to_json_value()) {
                            Some(serde_json::Value::Object(map)) => state.data = map,
                            _ if !state.is_new => state = crate::session::State::fresh(now, raw.is_some()),
                            _ => {}
                        }
                    }
                    let state = Arc::new(std::sync::Mutex::new(state));
                    ctx.session = Some(state.clone());
                    Some((cfg, state))
                }
                Err(message) => {
                    ctx.session_error = Some(message.into());
                    None
                }
            },
            None => None,
        };
        let now_ms = ctx.platform.now_ms();
        let rules = inner.options.headers.as_deref().unwrap_or(&DEFAULT_RULES);
        // `security.cspNonce`: a nonce per request, in the policy and on Fyrqo's scripts.
        let nonce: Option<Arc<str>> = crate::headers::wants_nonce(rules).then(|| {
            let mut bytes = [0u8; 16];
            crate::random::fill(&mut bytes);
            crate::session::b64url(&bytes).into()
        });
        ctx.nonce = nonce.clone();
        let ctx = Arc::new(ctx);
        let path = target.split('?').next().unwrap_or("/").to_string();
        let mut answer = inner.handle(ctx).await;
        if let Some((cfg, state)) = session {
            let now = (now_ms / 1000.0).floor() as i64;
            let commit = state.lock().unwrap_or_else(std::sync::PoisonError::into_inner).commit(&cfg, now);
            for key in &commit.delete {
                if let Err(e) = inner.kv.delete(key).await {
                    eprintln!("[fyrqo] session store: {e}");
                }
            }
            if let Some((key, data, ttl)) = &commit.set
                && let Err(e) = inner.kv.set(key, &Value::from(data.clone()), Some(*ttl as f64)).await
            {
                eprintln!("[fyrqo] session store: {e}");
            }
            if let Some(line) = commit.cookie
                && let Ok(v) = http::HeaderValue::from_str(&line)
            {
                answer.headers_mut().append(header::SET_COOKIE, v);
            }
        }
        let mut response = inner.finish(&method, &req_headers, answer);
        // `security` and `headers` from the config; without them (an app made by hand), the default security headers.
        let defaulted =
            response.extensions().get::<crate::headers::Defaulted>().map(|d| d.0.clone()).unwrap_or_default();
        crate::headers::apply_header_rules(response.headers_mut(), &path, rules, &defaulted);
        if let Some(n) = &nonce {
            crate::headers::apply_nonce(response.headers_mut(), n);
        }
        match &cors {
            Some(c) => with_cors(&req_headers, response, c),
            None => response,
        }
    }

    /// Renders a URL to complete HTML (for prerendering / SSG), with the status.
    pub async fn render_static(&self, url: &str, platform: Arc<dyn Platform>) -> (u16, Response) {
        self.render_static_with(url, &[], platform).await
    }

    /// [`App::render_static`] with request headers (a locale's cookie or `Accept-Language`).
    pub async fn render_static_with(
        &self,
        url: &str,
        headers: &[(String, String)],
        platform: Arc<dyn Platform>,
    ) -> (u16, Response) {
        let mut req = http::Request::builder()
            .uri(url)
            .header("accept", "text/html")
            .header(crate::defaults::PRERENDER_HEADER, "1");
        for (k, v) in headers {
            req = req.header(k.as_str(), v.as_str());
        }
        let r = self.fetch(req.body(Body::Empty).unwrap_or_default(), platform).await;
        (r.status().as_u16(), r)
    }

    /// The files a prerendered page is written to: one per locale with `i18n` (RFC 0007 §6).
    pub fn static_pages(&self, path: &str) -> Vec<crate::i18n::StaticPage> {
        match &self.inner.i18n {
            Some(i) => crate::i18n::static_pages(&i.options, path),
            None => vec![crate::i18n::StaticPage {
                url: path.to_string(),
                file: crate::router::file_for(path, true),
                headers: Vec::new(),
            }],
        }
    }
}

impl Inner {
    fn dev(&self) -> bool {
        self.options.dev
    }

    /// Logs an unexpected error and tells `handleError` (in the background), which can't change the answer.
    fn report(&self, message: &str, ctx: &Ctx, place: &'static str, status: u16, label: &str) {
        report_error(self.on_error.as_ref(), message, ctx, place, status, label);
    }
    /// The deployment's lists: `FYRQO_ROUTES_INCLUDE` / `FYRQO_ROUTES_EXCLUDE` (a binding, else the process env).
    fn deployed(env: &dyn Fn(&str) -> Option<String>) -> Option<crate::spec::RouteLists> {
        let list = |name: &str| env(name).map(|v| crate::paths::rules_of(&v)).filter(|v| !v.is_empty());
        let (include, exclude) = (list(d::ENV_ROUTES_INCLUDE), list(d::ENV_ROUTES_EXCLUDE));
        (include.is_some() || exclude.is_some()).then_some(crate::spec::RouteLists { include, exclude })
    }

    /// Whether this deployment serves `path`: the build's lists (`backend.routes`), narrowed by the deployment's.
    fn served_with(&self, path: &str, env: &dyn Fn(&str) -> Option<String>) -> bool {
        let deployed = Self::deployed(env);
        crate::paths::served(self.options.routes.as_ref(), path) && crate::paths::served(deployed.as_ref(), path)
    }

    fn served(&self, path: &str, platform: &dyn Platform) -> bool {
        self.served_with(path, &|name| platform.env(name))
    }

    /// Whether a page is served at all: when the lists leave none, every error is JSON.
    fn pages_served(&self, platform: &dyn Platform) -> bool {
        let deployed = Self::deployed(&|name| platform.env(name));
        if self.options.routes.is_none() && deployed.is_none() {
            return true;
        }
        self.matcher.values().any(|r| {
            r.page.is_some()
                && crate::paths::served(self.options.routes.as_ref(), &r.pattern)
                && crate::paths::served(deployed.as_ref(), &r.pattern)
        })
    }

    /// ETag + 304 for buffered GET/HEAD responses, and no body for HEAD.
    fn finish(&self, method: &Method, req: &HeaderMap, mut r: Response) -> Response {
        if *method != Method::GET && *method != Method::HEAD {
            return r;
        }
        let tagged = self.options.etag.unwrap_or(d::ETAG)
            && r.extensions().get::<Buffered>().is_some()
            && r.status() == StatusCode::OK
            && !r.headers().contains_key(header::ETAG)
            && !header_str(r.headers(), "cache-control").is_some_and(|c| c.contains("no-store"));
        if tagged && let Body::Full(bytes) = r.body() {
            let tag_value = etag(&String::from_utf8_lossy(bytes));
            set_header(r.headers_mut(), "etag", &tag_value);
            if none_match(header_str(req, "if-none-match"), &tag_value) {
                let mut headers = r.headers().clone();
                headers.remove(header::CONTENT_LENGTH);
                let mut out = with_status(http::Response::new(Body::Empty), 304);
                *out.headers_mut() = headers;
                return out;
            }
        }
        if *method == Method::HEAD && !r.body().is_empty() {
            *r.body_mut() = Body::Empty;
        }
        r
    }

    async fn handle(self: &Arc<Self>, ctx: Arc<Ctx>) -> Response {
        let p = &ctx.url.pathname;
        if p.len() > 1 && p.ends_with('/') {
            // A path, never a URL: no host can get in, and `//evil.example/a/` must not become a
            // protocol-relative `Location`.
            let path = crate::url::local_path(p.trim_end_matches('/'));
            return redirect(&format!("{path}{}", ctx.url.search), 308);
        }
        let Some(hook) = self.hooks.clone() else { return self.run(ctx).await };
        match hook(ctx.clone(), Next { app: self.clone() }).await {
            Ok(r) => r,
            Err(e) => self.from_thrown(e, &ctx, None).await,
        }
    }

    /// Routes the request; with `i18n`, redirects stay in the request's locale and pages whose
    /// locale was detected say what it depended on (`Vary`).
    async fn run(self: &Arc<Self>, ctx: Arc<Ctx>) -> Response {
        let mut r = self.dispatch(ctx.clone()).await;
        let (Some(i18n), Some(loc)) = (&self.i18n, &ctx.resolution) else { return r };
        let status = r.status().as_u16();
        if (300..400).contains(&status)
            && let Some(location) = header_str(r.headers(), "location").filter(|l| l.starts_with('/'))
        {
            let to = crate::i18n::localize_href(&i18n.options, location, &ctx.locale, &ctx.locale, &ctx.url.protocol);
            set_header(r.headers_mut(), "location", &to);
        }
        if header_str(r.headers(), "content-type").is_some_and(|c| c.starts_with("text/html")) {
            for v in &loc.vary {
                r.headers_mut().append(header::VARY, HeaderValue::from_static(v));
            }
        }
        r
    }

    async fn dispatch(self: &Arc<Self>, base: Arc<Ctx>) -> Response {
        if let Some(name) = base.url.pathname.strip_prefix(d::CHANNEL_PREFIX) {
            let name = crate::router::decode_uri_component(name).unwrap_or_else(|_| name.to_string());
            if let Some(channel) = self.channels.get(&name).cloned() {
                // Browsers send cookies with cross-site WebSockets and EventSources: refuse those.
                if cross_site(&base, &self.trusted) {
                    return text("Cross-site channel connection", 403);
                }
                if let Some(forwarded) = base.platform.forward_channel(&name, &base) {
                    return forwarded.await;
                }
                let can_upgrade = base.platform.can_upgrade();
                return crate::realtime::serve(&channel, &base, self.options.realtime.as_ref(), can_upgrade).await;
            }
        }
        if (base.method == Method::GET || base.method == Method::HEAD)
            && let Some(b) = self.options.builtins.iter().find(|b| b.path == base.url.pathname)
        {
            let mut r = Response::new(Body::from(b.body.clone()));
            set_header(r.headers_mut(), "content-type", &b.r#type);
            set_header(r.headers_mut(), "cache-control", crate::defaults::CACHE_BUILTIN);
            return with_headers(r, &Self::out_headers(&base));
        }
        let loc = base.resolution.clone();
        let found = match self.matcher.find(loc.as_ref().map_or(base.url.pathname.as_str(), |l| l.path.as_str())) {
            Ok(f) => f,
            Err(_) => return self.from_thrown(crate::error(400, "Malformed URL"), &base, None).await,
        };
        // `/es-xx/…`, a locale the app doesn't have: not the source's page under another URL.
        let first = |p: &str| p.split('/').nth(1).map(str::to_string);
        let unknown_locale = loc.as_ref().is_some_and(|l| l.not_found)
            && found.as_ref().is_some_and(|(r, _)| first(&r.pattern) != first(&base.url.pathname));
        let Some((route, params)) = found.filter(|_| {
            !unknown_locale
                && self.served(loc.as_ref().map_or(base.url.pathname.as_str(), |l| l.path.as_str()), &*base.platform)
        }) else {
            return self.from_thrown(crate::not_found(), &base, None).await;
        };
        let route = route.clone();
        let ctx = base.with_params(params);
        let response = match self.serve_route(&route, &ctx).await {
            Ok(r) => r,
            Err(e) => self.from_thrown(e, &ctx, Some(&route)).await,
        };
        // `after` hooks, on any answer (error pages too): the route's, the layouts' innermost first, the global ones.
        let own = Leaf::of(&route, wants_page(&route, &ctx)).after;
        let after: Vec<&AfterFn> =
            self.after.iter().chain(route.layouts.iter().flat_map(|l| l.after.iter())).chain(own).collect();
        let mut r = response;
        for hook in after.into_iter().rev() {
            r = match hook(ctx.clone(), r).await {
                Ok(next) => next,
                Err(e) => return self.from_thrown(e, &ctx, Some(&route)).await,
            };
        }
        r
    }

    /// `before` hooks: global, layouts outermost first, the route's.
    async fn run_before(&self, route: &Route, own: &[BeforeFn], ctx: &Arc<Ctx>) -> Result<Option<Response>> {
        // The `Arc`s, not borrows across the awaits: the future stays `Send` for any route.
        let hooks: Vec<BeforeFn> =
            self.before.iter().chain(route.layouts.iter().flat_map(|l| l.before.iter())).chain(own).cloned().collect();
        run_befores(&hooks, ctx).await
    }

    async fn serve_route(self: &Arc<Self>, route: &Arc<Route>, ctx: &Arc<Ctx>) -> Result<Response> {
        // The route's `search` schema (the page's, else the endpoint's), from operations.json.
        if let Some(op) = self.operations.get(&format!("SEARCH {}", route.pattern)) {
            let strict = matches!(self.options.invalid_search, Some(crate::spec::AppOptionsInvalidSearch::Status400));
            match crate::schema::parse_search(op, ctx, strict) {
                Ok(v) => {
                    let _ = ctx.search.set(v);
                }
                Err(issues) => return Ok(with_headers(crate::schema::invalid(&issues), &Self::out_headers(ctx))),
            }
        }
        let get = ctx.method == Method::GET || ctx.method == Method::HEAD;
        let wants_page = wants_page(route, ctx);
        // A page and an endpoint at one URL: `Accept` picks the answer, so caches must key on it.
        let negotiated = get && route.page.is_some() && route.endpoint.is_some();
        let answer = |r: Response| if negotiated { vary_on(r, "Accept") } else { r };
        // A page at a URL without its locale: to the reader's locale's URL.
        if wants_page
            && let Some(loc) = &ctx.resolution
            && let Some(to) = &loc.redirect
        {
            let mut r = crate::response::redirect(to, loc.status.unwrap_or(302));
            set_header(r.headers_mut(), "cache-control", "no-store");
            for v in &loc.vary {
                r.headers_mut().append(header::VARY, HeaderValue::from_static(v));
            }
            return Ok(answer(r));
        }
        let Leaf { guard: leaf, rate_limit: own_limit, idempotent, before, .. } = Leaf::of(route, wants_page);
        // `export const idempotent`: a repeated `Idempotency-Key` gets the first answer.
        let scope = || {
            let who = ctx.known_session_id().or_else(|| ctx.platform.client_address()).unwrap_or_default();
            format!("{}:{who}", route.id)
        };
        // Rate limits first: a refused request runs nothing of the app.
        let mut limits = crate::rate_limit::matching_rules(self.options.rate_limit.as_ref(), &ctx.url.pathname);
        if let Some(r) = own_limit {
            limits.push((route.id.clone(), r.clone()));
        }
        if !limits.is_empty()
            && let Some(kv) = &ctx.kv
        {
            let who = |key: &crate::spec::RateLimitKey| match key {
                crate::spec::RateLimitKey::Session => ctx.known_session_id().or_else(|| ctx.platform.client_address()),
                _ => ctx.platform.client_address(),
            };
            let limited = crate::rate_limit::check(&limits, kv.as_ref(), who, ctx.platform.now_ms()).await?;
            if limited.retry_after.is_some() {
                ctx.audit("rate.limited", Value::object([("route", Value::str(route.id.as_str()))]));
                return Ok(answer(crate::rate_limit::too_many_requests(&limited)));
            }
            if let Ok(mut h) = ctx.out_headers.lock() {
                crate::rate_limit::append(&mut h, &limited);
            }
        }
        // The route's guards, outermost layout first: `false` is a 403, a thrown redirect or error answers.
        for g in route.layouts.iter().filter_map(|l| l.guard.as_ref()).chain(leaf) {
            if matches!(g(ctx.clone()).await?, Value::Bool(false)) {
                ctx.audit(
                    "guard.denied",
                    Value::object([("route", Value::str(route.id.as_str())), ("status", Value::from(403u16))]),
                );
                return Err(Error::Http { status: 403, message: "Forbidden".to_string() });
            }
        }
        if let Some(r) = self.run_before(route, before, ctx).await? {
            return Ok(answer(r));
        }
        if let Some(endpoint) = route.endpoint.as_ref().filter(|_| !wants_page) {
            if is_form(&ctx.method, &ctx.headers) && cross_site(ctx, &self.trusted) {
                ctx.audit("csrf.refused", Value::object([("path", Value::str(ctx.url.pathname.as_str()))]));
                return Ok(text("Cross-site form submission", 403));
            }
            let method = if ctx.method == Method::HEAD { "GET".to_string() } else { ctx.method.to_string() };
            if let Some(f) = endpoint.handlers.get(&method) {
                if let Some(op) = self.operations.get(&format!("{method} {}", route.pattern)) {
                    let (input, issues) = crate::schema::read_input(op, ctx).await;
                    if !issues.is_empty() {
                        return Ok(with_headers(crate::schema::invalid(&issues), &Self::out_headers(ctx)));
                    }
                    let _ = ctx.input.set(input);
                }
                // Headers the hooks set (a rotated session cookie…) go on the endpoint's answer too.
                let r = match (idempotent, &ctx.kv) {
                    (Some(ttl), Some(kv)) => {
                        crate::idempotency::once(ctx, kv.as_ref(), &scope(), ttl, || f(ctx.clone())).await?
                    }
                    _ => f(ctx.clone()).await?,
                };
                return Ok(answer(with_headers(r, &Self::out_headers(ctx))));
            }
            let allow: Vec<&str> =
                ENDPOINT_METHODS.iter().copied().filter(|m| endpoint.handlers.contains_key(*m)).collect();
            let mut r = text("Method Not Allowed", 405);
            set_header(r.headers_mut(), "allow", &allow.join(", "));
            return Ok(with_headers(r, &Self::out_headers(ctx)));
        }
        if let Some(page) = &route.page {
            if let Some(seconds) = page.revalidate.filter(|_| {
                !self.dev()
                    && get
                    && ctx.header(crate::defaults::PRERENDER_HEADER) != Some("1")
                    && !crate::cache::not_shared(page.cache.as_deref())
                    // Decided before the lookup: hooks that marked this request's answer personal (a cookie,
                    // `private`, `no-store`) get a render of its own, whatever copy the cache holds.
                    && !Self::personal(&Self::out_headers(ctx))
            }) {
                return self.from_cache(route, ctx, seconds).await.map(answer);
            }
            if let (Some(ttl), Some(kv)) = (idempotent, &ctx.kv) {
                let run = || self.render_page(route, ctx, HeaderMap::new());
                return crate::idempotency::once(ctx, kv.as_ref(), &scope(), ttl, run).await.map(answer);
            }
            return self.render_page(route, ctx, HeaderMap::new()).await.map(answer);
        }
        Ok(text("Method Not Allowed", 405))
    }

    fn out_headers(ctx: &Ctx) -> HeaderMap {
        ctx.out_headers.lock().map(|h| h.clone()).unwrap_or_default()
    }

    /// Whether response headers say the answer is one visitor's: it sets a cookie, or is `private` or `no-store`.
    fn personal(headers: &HeaderMap) -> bool {
        headers.contains_key(header::SET_COOKIE)
            || crate::cache::not_shared(headers.get(header::CACHE_CONTROL).and_then(|v| v.to_str().ok()))
    }

    async fn render_page(self: &Arc<Self>, route: &Arc<Route>, ctx: &Arc<Ctx>, _h: HeaderMap) -> Result<Response> {
        let page = route.page.as_ref().ok_or_else(crate::not_found)?;
        let mut form = Value::Undefined;
        if ctx.method != Method::GET && ctx.method != Method::HEAD {
            let Some(action) = &page.action else {
                let mut r = text("Method Not Allowed", 405);
                set_header(r.headers_mut(), "allow", "GET, HEAD");
                return Ok(r);
            };
            if cross_site(ctx, &self.trusted) {
                ctx.audit("csrf.refused", Value::object([("path", Value::str(ctx.url.pathname.as_str()))]));
                return Ok(text("Cross-site form submission", 403));
            }
            form = action(ctx.clone()).await?;
        }
        let loading = route.loading.clone();
        let p = page.clone();
        let base = Value::object([("params", ctx.to_value().get("params")), ("url", ctx.to_value().get("url"))]);
        let base2 = base.clone();
        // `search` only for pages with a schema: page islands serialize their props.
        let search = page.search.then(|| ctx.search());
        let view = move |r: Render, data: Value| -> BoxFuture<'static, Result<Value>> {
            let mut entries = vec![
                ("params".to_string(), base2.get("params")),
                ("url".to_string(), base2.get("url")),
                ("data".to_string(), data),
                ("form".to_string(), form.clone()),
            ];
            if let Some(s) = &search {
                entries.push(("search".to_string(), s.clone()));
            }
            let props = Value::object(entries);
            let p = p.clone();
            let loading = loading.clone();
            Box::pin(async move {
                if !p.ssr {
                    let (id, name) = p.client.clone().unwrap_or_default();
                    let fb: Option<BoxFuture<'static, Result<Value>>> =
                        loading.clone().map(|l| l(r.clone(), Value::object(Vec::<(String, Value)>::new())));
                    let mut only = props.entries();
                    only.push(("client:only".into(), Value::Bool(true)));
                    let render = p.render.clone();
                    return r.island(&id, &name, Value::object(only), move |r2| render(r2, Value::Undefined), fb).await;
                }
                match loading {
                    Some(l) => {
                        let render = p.render.clone();
                        r.suspense(
                            move |r2| render(r2, props),
                            move |r3| l(r3, Value::object(Vec::<(String, Value)>::new())),
                        )
                        .await
                    }
                    None => (p.render)(r, props).await,
                }
            })
        };
        let leaf_load = page.load.clone();
        let ctx2 = ctx.clone();
        let mut response = self
            .render_tree(
                page.head.clone(),
                &route.layouts,
                ctx,
                200,
                move || match leaf_load {
                    Some(f) => f(ctx2),
                    None => Box::pin(async { Ok(Value::Undefined) }),
                },
                view,
            )
            .await?;
        if !response.headers().contains_key(header::CACHE_CONTROL) {
            set_header(response.headers_mut(), "cache-control", page.cache.as_deref().unwrap_or(d::CACHE_PAGE));
            // Only the framework's default: a `headers` rule in the config may replace it (`page.cache` too).
            response.extensions_mut().insert(crate::headers::Defaulted(vec!["cache-control"]));
        }
        let _ = base;
        Ok(response)
    }

    /// Runs layout loaders and the leaf's in parallel, then renders the document.
    async fn render_tree<L, V>(
        self: &Arc<Self>,
        leaf_head: Option<HeadFn>,
        layouts: &[Arc<LayoutModule>],
        ctx: &Arc<Ctx>,
        status: u16,
        load_leaf: L,
        view: V,
    ) -> Result<Response>
    where
        L: FnOnce() -> BoxFuture<'static, Result<Value>>,
        V: FnOnce(Render, Value) -> BoxFuture<'static, Result<Value>>,
    {
        let mut loads: Vec<BoxFuture<'static, Result<Value>>> = layouts
            .iter()
            .map(|l| match &l.load {
                Some(f) => f(ctx.clone()),
                None => Box::pin(async { Ok(Value::Undefined) }) as BoxFuture<'static, Result<Value>>,
            })
            .collect();
        loads.push(load_leaf());
        let timeout = self.options.render_timeout.unwrap_or(d::RENDER_TIMEOUT);
        let deadline = ctx.platform.now_ms() + timeout as f64;
        let results =
            race(futures_util::future::join_all(loads), ctx.platform.sleep(timeout)).await.ok_or(Error::Timeout)?;
        let results: Vec<Value> = results.into_iter().collect::<Result<_>>()?;
        let cv = ctx.to_value();
        let mut head = HeadData::default();
        for (i, l) in layouts.iter().enumerate() {
            if let Some(h) = &l.head {
                head.merge(&h(&with_data(&cv, &results[i])));
            }
        }
        let leaf_data = results.last().cloned().unwrap_or_default();
        if let Some(h) = &leaf_head {
            head.merge(&h(&with_data(&cv, &leaf_data)));
        }
        let prerender = ctx.header(crate::defaults::PRERENDER_HEADER) == Some("1");
        let (extras, page, prefs) = self.page_extras(ctx, &mut head, prerender);
        let render = Render::new(self.manifest.clone(), self.dev(), !prerender)
            .with_props_warn(self.options.islands.as_ref().and_then(|i| i.props_warn))
            .with_image_options(self.image_options.clone())
            .with_page(page, prefs);
        let outlet = self.options.client_navigation().is_some();
        let params = cv.get("params");
        let url = cv.get("url");
        let mut node = view(render.clone(), leaf_data).await?;
        if outlet {
            node = Value::html(format!("<fyrqo-outlet>{}</fyrqo-outlet>", crate::html::esc(&node)));
        }
        for (i, layout) in layouts.iter().enumerate().rev() {
            let props = Value::object([
                ("params", params.clone()),
                ("url", url.clone()),
                ("data", results[i].clone()),
                ("children", node),
            ]);
            node = (layout.render)(render.clone(), props).await?;
        }
        let shell = crate::html::esc(&node);
        let islands = render.islands();
        let pending = render.take_deferred();
        let headers = Self::out_headers(ctx);
        if pending.is_empty() {
            let nonce = ctx.nonce.as_deref();
            let tail =
                if islands.is_empty() { std::borrow::Cow::Borrowed("") } else { with_nonce(&self.loaders[0], nonce) };
            let doc = format!(
                "{}{shell}{tail}</body></html>",
                document_start(
                    &self.options,
                    &self.manifest,
                    &head,
                    &islands,
                    false,
                    extras.as_ref(),
                    &ctx.url.pathname,
                    nonce
                )
            );
            return Ok(html_response(doc, status, headers));
        }
        Ok(self.stream_response(
            &head,
            shell,
            &islands,
            pending,
            render,
            status,
            headers,
            ctx.platform.clone(),
            deadline,
            extras.as_ref(),
            &ctx.url.pathname,
            ctx.nonce.as_deref(),
            {
                let (me, c) = (self.clone(), ctx.clone());
                let f: StreamErrorFn =
                    Arc::new(move |m: String| me.report(&m, &c, "stream", status, "streaming failed"));
                f
            },
        ))
    }

    /// What a page adds to the document for its locale and the reader's preferences (`None`:
    /// neither, and the document is what it always was), its head translated.
    fn page_extras(
        &self,
        ctx: &Ctx,
        head: &mut HeadData,
        prerender: bool,
    ) -> (Option<PageExtras>, Option<crate::i18n::Page>, Vec<(String, String)>) {
        let prefs = self.options.preferences.as_ref().filter(|p| !p.declared.is_empty());
        if self.i18n.is_none() && prefs.is_none() {
            return (None, None, Vec::new());
        }
        let mut x = PageExtras::default();
        let mut page = None;
        if let Some(i18n) = &self.i18n {
            let o = &i18n.options;
            let locale = ctx.locale.as_str();
            head.title = head.title.take().map(|t| i18n.translate_head(locale, &t));
            head.description = head.description.take().map(|t| i18n.translate_head(locale, &t));
            for m in &mut head.meta {
                for (k, v) in m.iter_mut() {
                    if k == "content" {
                        *v = i18n.translate_head(locale, v);
                    }
                }
            }
            x.html = format!(" {}", i18n.html_lang(locale));
            let prefixed =
                matches!(o.routing, crate::spec::I18nRouting::Prefix | crate::spec::I18nRouting::PrefixExceptSource);
            let path =
                if prefixed { crate::i18n::split_prefix(o, &ctx.url.pathname).1 } else { ctx.url.pathname.clone() };
            let origin = ctx.url.origin();
            let canonical = head.links.iter().any(|l| l.iter().any(|(k, v)| k == "rel" && v == "canonical"));
            x.seo = i18n.seo_tags(
                &crate::i18n::SeoPage {
                    locale,
                    path: &path,
                    search: &ctx.url.search,
                    origin: (!prerender).then_some(origin.as_str()),
                    protocol: &ctx.url.protocol,
                },
                canonical,
            );
            if prerender && let Some(s) = &o.script {
                x.scripts = format!("<script>{s}</script>");
            }
            page = Some(crate::i18n::Page {
                i18n: i18n.clone(),
                locale: locale.to_string(),
                protocol: ctx.url.protocol.clone(),
            });
        } else {
            x.html = format!(" lang=\"{}\"", escape(self.options.lang.as_deref().unwrap_or(d::LANG)));
        }
        let mut values = Vec::new();
        if let Some(p) = prefs {
            values = crate::i18n::read_preferences(p, ctx.header("cookie"));
            x.html.push_str(&crate::i18n::preference_attrs(p, &values));
            if prerender {
                x.scripts = format!("<script>{}</script>{}", p.script, x.scripts);
            }
        }
        (Some(x), page, values)
    }

    #[allow(clippy::too_many_arguments)]
    fn stream_response(
        &self,
        head: &HeadData,
        shell: String,
        islands: &[IslandUse],
        pending: Vec<(u32, BoxFuture<'static, Result<Value>>)>,
        render: Render,
        status: u16,
        mut headers: HeaderMap,
        platform: Arc<dyn Platform>,
        deadline: f64,
        extras: Option<&PageExtras>,
        path: &str,
        nonce: Option<&str>,
        on_error: StreamErrorFn,
    ) -> Response {
        // The island loader goes out once, after the first HTML that holds an island: a page without one sends no
        // code for them. `async`: islands wake up without waiting for the rest of the stream.
        let mut loader = Some(match with_nonce(&self.loaders[1], nonce) {
            std::borrow::Cow::Borrowed(_) => self.loaders[1].clone(),
            std::borrow::Cow::Owned(script) => Arc::from(script),
        });
        let first = format!(
            "{}{shell}{}",
            document_start(&self.options, &self.manifest, head, islands, true, extras, path, nonce),
            if islands.is_empty() { None } else { loader.take() }.as_deref().unwrap_or("")
        );
        let running: FuturesUnordered<BoxFuture<'static, (u32, Option<String>)>> = FuturesUnordered::new();
        let wrap = move |platform: Arc<dyn Platform>,
                         id: u32,
                         fut: BoxFuture<'static, Result<Value>>,
                         on_error: StreamErrorFn|
              -> BoxFuture<'static, (u32, Option<String>)> {
            Box::pin(async move {
                let left = (deadline - platform.now_ms()).max(0.0);
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                match race(fut, platform.sleep(left as u64)).await {
                    Some(Ok(v)) => (id, Some(crate::html::esc(&v))),
                    Some(Err(e)) => {
                        on_error(format!("region {id}: {e}"));
                        (id, None)
                    }
                    None => (id, None),
                }
            })
        };
        for (id, fut) in pending {
            running.push(wrap(platform.clone(), id, fut, on_error.clone()));
        }
        struct S {
            running: FuturesUnordered<BoxFuture<'static, (u32, Option<String>)>>,
            render: Render,
            platform: Arc<dyn Platform>,
            first: Option<String>,
            /// The island loader, until it is sent.
            loader: Option<Arc<str>>,
            done: bool,
            on_error: StreamErrorFn,
        }
        let state = S { running, render, platform, first: Some(first), loader, done: false, on_error };
        let stream = futures_util::stream::unfold(state, move |mut s| async move {
            if let Some(f) = s.first.take() {
                return Some((Ok::<Bytes, crate::body::BoxError>(Bytes::from(f)), s));
            }
            if s.done {
                return None;
            }
            loop {
                let Some((id, html)) = s.running.next().await else {
                    s.done = true;
                    return Some((Ok(Bytes::from_static(b"</body></html>")), s));
                };
                // A finished region may contain regions of its own: they stream too.
                for (nid, fut) in s.render.take_deferred() {
                    s.running.push(wrap(s.platform.clone(), nid, fut, s.on_error.clone()));
                }
                if let Some(h) = html {
                    let wake = if s.render.islands().is_empty() { None } else { s.loader.take() };
                    return Some((
                        Ok(Bytes::from(format!(
                            "<template data-fq=\"{id}\">{h}</template><fyrqo-swap></fyrqo-swap>{}",
                            wake.as_deref().unwrap_or("")
                        ))),
                        s,
                    ));
                }
            }
        });
        set_header(&mut headers, "content-type", "text/html; charset=utf-8");
        set_header(&mut headers, "x-accel-buffering", "no");
        let mut r = with_status(http::Response::new(Body::stream(stream)), status);
        *r.headers_mut() = headers;
        r
    }

    fn boundary_for(&self, status: u16, route: Option<&Route>, pathname: &str) -> Option<Arc<Boundary>> {
        let pick = |e: &Option<Arc<Boundary>>, n: &Option<Arc<Boundary>>| {
            if status == 404 { n.clone().or_else(|| e.clone()) } else { e.clone() }
        };
        if let Some(r) = route {
            if let Some(b) = pick(&r.error, &r.not_found) {
                return Some(b);
            }
        } else {
            for (test, f) in &self.fallbacks {
                if test.test(pathname)
                    && let Some(b) = pick(&f.error, &f.not_found)
                {
                    return Some(b);
                }
            }
        }
        if status == 404
            && let Some(p) = &self.not_found
        {
            return Some(Arc::new(Boundary { page: p.clone(), layouts: Vec::new() }));
        }
        None
    }

    async fn render_error(
        self: &Arc<Self>,
        status: u16,
        message: &str,
        ctx: &Arc<Ctx>,
        route: Option<&Route>,
        stack: Option<String>,
    ) -> Response {
        if let Ok(mut h) = ctx.out_headers.lock() {
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        }
        let Some(boundary) = self.boundary_for(status, route, &ctx.url.pathname) else {
            return plain_error(status, message, Self::out_headers(ctx));
        };
        let cv = ctx.to_value();
        let mut props = vec![
            ("status".to_string(), Value::from(status)),
            ("message".into(), Value::str(message)),
            ("params".into(), cv.get("params")),
            ("url".into(), cv.get("url")),
            ("requestId".into(), Value::str(ctx.request_id())),
        ];
        if let Some(s) = stack {
            props.push(("stack".into(), Value::str(s)));
        }
        let props = Value::object(props);
        for layouts in [boundary.layouts.clone(), Vec::new()] {
            let page = boundary.page.clone();
            let p1 = props.clone();
            let p2 = props.clone();
            let empty = layouts.is_empty();
            match self
                .render_tree(
                    page.head.clone(),
                    &layouts,
                    ctx,
                    status,
                    move || Box::pin(async move { Ok(p1) }),
                    move |r, _| (page.render)(r, p2),
                )
                .await
            {
                Ok(r) => return r,
                Err(e) => {
                    self.report(&e.to_string(), ctx, "error-page", status, "error page failed to render");
                    if empty {
                        break;
                    }
                }
            }
        }
        plain_error(status, message, Self::out_headers(ctx))
    }

    fn from_thrown<'a>(
        self: &'a Arc<Self>,
        e: Error,
        ctx: &'a Arc<Ctx>,
        route: Option<&'a Route>,
    ) -> BoxFuture<'a, Response> {
        Box::pin(async move {
            let (status, message, known) = match e {
                Error::Response(r) => return with_headers(r, &Self::out_headers(ctx)),
                Error::Timeout => (504, "The page took too long to load".to_string(), true),
                Error::Http { status, message } => (status, message, true),
                Error::Other(m) => {
                    let label = route.map_or_else(|| ctx.url.pathname.clone(), |r| format!("route {}", r.id));
                    self.report(&m, ctx, "request", 500, &label);
                    (500, if self.dev() { m } else { "Something went wrong".into() }, false)
                }
            };
            if !wants_html(&ctx.headers) || !self.pages_served(&*ctx.platform) {
                let body = Value::object([("status", Value::from(status)), ("message", Value::str(message))]);
                return with_headers(json_status(&body.to_json_value(), status), &Self::out_headers(ctx));
            }
            let _ = known;
            self.render_error(status, &message, ctx, route, None).await
        })
    }

    /// Serves a `revalidate` page from the cache: HIT while fresh; past `revalidate`, STALE (served at once,
    /// refreshed behind) within `stale_while_revalidate` when `serve_stale`, else MISS (rendered fresh for this
    /// request, once however many requests wait). The copy's age decides, whatever the store keeps.
    async fn from_cache(self: &Arc<Self>, route: &Arc<Route>, ctx: &Arc<Ctx>, seconds: f64) -> Result<Response> {
        // Translated: one entry per locale (`query` and `none` routing serve them at one URL).
        let key =
            if self.i18n.is_some() { format!("{}#{}", cache_key(&ctx.url), ctx.locale) } else { cache_key(&ctx.url) };
        let page = route.page.clone().ok_or_else(crate::not_found)?;
        let swr =
            self.options.isr.as_ref().and_then(|i| i.stale_while_revalidate).unwrap_or(d::ISR_STALE_WHILE_REVALIDATE);
        let serve_stale = self.options.isr.as_ref().and_then(|i| i.serve_stale).unwrap_or(d::ISR_SERVE_STALE);
        // Seconds past `revalidate` a copy may still be served: none when stale copies aren't served.
        #[allow(clippy::cast_precision_loss)]
        let stale_for = if serve_stale { swr as f64 } else { 0.0 };
        let now = ctx.platform.now_ms();
        let send = |entry: &CacheEntry, state: &str| -> Response {
            let mut r = html(entry.body.clone(), entry.status);
            let headers = r.headers_mut();
            headers.clear();
            for (k, v) in &entry.headers {
                if let (Ok(k), Ok(v)) = (HeaderName::try_from(k.as_str()), HeaderValue::from_str(v)) {
                    headers.append(k, v);
                }
            }
            set_header(headers, crate::defaults::CACHE_STATE_HEADER, state);
            #[allow(clippy::cast_possible_truncation)]
            // A copy rendered for this request is newer than `now`: its age is 0, never negative.
            set_header(headers, "age", &(((now - entry.time) / 1000.0).floor().max(0.0) as i64).to_string());
            let cc = page.cache.clone().unwrap_or_else(|| {
                let s_maxage = crate::js::number_to_string(seconds);
                if serve_stale {
                    format!("public, max-age=0, s-maxage={s_maxage}, stale-while-revalidate={swr}")
                } else {
                    format!("public, max-age=0, s-maxage={s_maxage}")
                }
            });
            set_header(headers, "cache-control", &cc);
            r
        };
        if let Some(entry) = self.store.get(&key).await {
            let age = now - entry.time;
            if age < seconds * 1000.0 {
                return Ok(send(&entry, "HIT"));
            }
            if age < (seconds + stale_for) * 1000.0 {
                let task = self.regenerate(key.clone(), route.clone(), ctx.clone());
                ctx.platform.wait_until(Box::pin(async move {
                    let _ = task.await;
                }));
                return Ok(send(&entry, "STALE"));
            }
        }
        if let Some(fresh) = self.regenerate(key, route.clone(), ctx.clone()).await {
            return Ok(send(&fresh, "MISS"));
        }
        self.render_page(route, ctx, HeaderMap::new()).await
    }

    /// Renders a page into the cache, once however many requests ask at the same time.
    fn regenerate(
        self: &Arc<Self>,
        key: String,
        route: Arc<Route>,
        ctx: Arc<Ctx>,
    ) -> Shared<BoxFuture<'static, Option<CacheEntry>>> {
        let mut map = self.regenerating.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((_, r)) = map.get(&key) {
            return r.clone();
        }
        let id = self.renders.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let this = self.clone();
        let k = key.clone();
        let fut: BoxFuture<'static, Option<CacheEntry>> = Box::pin(async move {
            let mut parts = http::Request::new(()).into_parts().0;
            parts.headers.insert(header::ACCEPT, HeaderValue::from_static("text/html"));
            parts.headers.insert(crate::defaults::PRERENDER_HEADER, HeaderValue::from_static("1"));
            // The copy is for everyone, so nothing of the visitor who caused it gets in: a new context has no
            // cookie or other header of theirs, and no `locals` (the hooks filled those for that visitor).
            let mut fresh = Ctx::new(parts, ctx.url.clone(), Body::Empty, ctx.platform.clone());
            fresh.store = ctx.store.clone();
            fresh.regenerating.clone_from(&ctx.regenerating);
            fresh.kv = ctx.kv.clone();
            fresh.db = ctx.db.clone();
            fresh.files = ctx.files.clone();
            // The request's public routing inputs, as TS keeps them: its locale and typed query.
            fresh.locale.clone_from(&ctx.locale);
            fresh.resolution.clone_from(&ctx.resolution);
            fresh.search = ctx.search.clone();
            let fresh = Arc::new(fresh).with_params(ctx.params.clone());
            let res = this.render_page(&route, &fresh, HeaderMap::new()).await;
            let out = match res {
                // Only successful, non-personal pages are shared between visitors: no cookie, and no
                // `private` or `no-store` from the page or its loaders.
                Ok(r)
                    if r.status() == StatusCode::OK
                        && !r.headers().contains_key(header::SET_COOKIE)
                        && !crate::cache::not_shared(
                            r.headers().get(header::CACHE_CONTROL).and_then(|v| v.to_str().ok()),
                        ) =>
                {
                    let headers: Vec<(String, String)> = r
                        .headers()
                        .iter()
                        .filter(|(k, _)| *k != header::CACHE_CONTROL)
                        .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
                        .collect();
                    let status = r.status().as_u16();
                    let body = r.into_body().bytes(None).await.ok().map(|b| String::from_utf8_lossy(&b).into_owned());
                    match body {
                        Some(body) => {
                            let entry = CacheEntry { body, status, headers, time: fresh.platform.now_ms() };
                            // Invalidated while it rendered: its visitors asked before the change and get
                            // this copy, the cache does not.
                            if this.renders_still(&k, id) {
                                this.write(&k, id, entry.clone()).await;
                            }
                            Some(entry)
                        }
                        None => None,
                    }
                }
                _ => None,
            };
            // Not the render a later request started for the same page after an invalidation.
            if let Ok(mut m) = this.regenerating.lock()
                && m.get(&k).is_some_and(|(n, _)| *n == id)
            {
                m.remove(&k);
            }
            out
        });
        let shared = fut.shared();
        map.insert(key, (id, shared.clone()));
        shared
    }

    /// Stores render `id`'s copy of `key`, after the write of an earlier render of it that is still on its way.
    async fn write(self: &Arc<Self>, key: &str, id: u64, entry: CacheEntry) {
        let before = self.writing.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(key).cloned();
        let (this, k) = (self.clone(), key.to_string());
        let write: BoxFuture<'static, ()> = Box::pin(async move {
            // An earlier render's write, invalidated while the store answered: its delete goes first.
            if let Some(before) = before {
                before.await;
                if !this.renders_still(&k, id) {
                    return;
                }
            }
            this.store.set(&k, entry).await;
            // An invalidation between the check and the write (another thread, or a store that answers later)
            // deleted first: what it dropped does not come back.
            if !this.renders_still(&k, id) {
                this.store.delete(&k).await;
            }
        });
        let write = write.shared();
        self.writing.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(key.to_string(), write.clone());
        write.clone().await;
        let mut writing = self.writing.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if writing.get(key).is_some_and(|w| w.ptr_eq(&write)) {
            writing.remove(key);
        }
    }

    /// Whether render `id` is still the one on its way for `key`: `revalidate_path` has not taken it out.
    fn renders_still(&self, key: &str, id: u64) -> bool {
        self.regenerating.lock().is_ok_and(|m| m.get(key).is_some_and(|(n, _)| *n == id))
    }
}

/// Loader data as a JS value. Values (with deferred parts) are kept as they are.
fn to_value<T: serde::Serialize + 'static>(t: &T) -> Value {
    if let Some(v) = (t as &dyn std::any::Any).downcast_ref::<Value>() {
        return v.clone();
    }
    if let Some(m) = (t as &dyn std::any::Any).downcast_ref::<HashMap<&'static str, Value>>() {
        return Value::object(m.iter().map(|(k, v)| (*k, v.clone())));
    }
    Value::from_serde(t)
}

fn with_data(ctx: &Value, data: &Value) -> Value {
    let mut entries = ctx.entries();
    entries.push(("data".into(), data.clone()));
    Value::object(entries)
}

/// The first of two futures to finish: `Some(a)` or `None` if `b` (a timer) won.
async fn race<A: Future, B: Future>(a: A, b: B) -> Option<A::Output> {
    use futures_util::future::{Either, select};
    let (a, b) = (std::pin::pin!(a), std::pin::pin!(b));
    match select(a, b).await {
        Either::Left((v, _)) => Some(v),
        Either::Right(_) => None,
    }
}

/// Route params, for handlers that build URLs.
pub fn params_of(ctx: &Ctx) -> &Params {
    &ctx.params
}

/// The request's id: the host's, a valid `X-Request-Id`, the trace id of `traceparent`, or a new one.
pub(crate) fn request_id_of(headers: &HeaderMap, platform: &dyn Platform) -> String {
    if let Some(id) = platform.request_id().filter(|i| !i.is_empty()) {
        return id;
    }
    if let Some(v) =
        header_str(headers, crate::defaults::REQUEST_ID_HEADER).filter(|v| crate::http_rules::is_request_id(v))
    {
        return v.to_string();
    }
    if let Some((trace, _, _)) = crate::trace::parse_traceparent(header_str(headers, "traceparent")) {
        return trace;
    }
    let mut b = [0u8; 16];
    crate::random::fill(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

/// Logs an unexpected error and tells `handleError` (in the background), which can't change the answer.
pub(crate) fn report_error(
    on_error: Option<&ErrorFn>,
    message: &str,
    ctx: &Ctx,
    place: &'static str,
    status: u16,
    label: &str,
) {
    eprintln!("[fyrqo] {label} (request {}): {message}", ctx.request_id());
    let Some(hook) = on_error.cloned() else { return };
    let url = Value::object([
        ("href", Value::str(ctx.url.href())),
        ("pathname", Value::str(ctx.url.pathname.as_str())),
        ("search", Value::str(ctx.url.search.as_str())),
    ]);
    let input = Value::object([
        ("error", Value::object([("name", Value::str("Error")), ("message", Value::str(message))])),
        (
            "ctx",
            Value::object([
                ("requestId", Value::str(ctx.request_id())),
                ("url", url),
                ("request", Value::object([("method", Value::str(ctx.method.as_str()))])),
                ("params", Value::object(ctx.params.iter().map(|(k, v)| (k.clone(), Value::str(v.as_str()))))),
            ]),
        ),
        ("status", Value::from(status)),
        ("where", Value::str(place)),
    ]);
    // Called now (it sees the request as it was); what it awaits runs in the background.
    let task = hook(input);
    ctx.platform.wait_until(Box::pin(async move {
        if let Err(e) = task.await {
            eprintln!("[fyrqo] handleError failed: {e}");
        }
    }));
}

/// Whether a request gets the route's page rather than its endpoint: a GET or HEAD that asks for HTML.
fn wants_page(route: &Route, ctx: &Ctx) -> bool {
    let get = ctx.method == Method::GET || ctx.method == Method::HEAD;
    route.page.is_some() && get && wants_html(&ctx.headers)
}

/// What the module that answers (the page, or the endpoint) adds around its handler.
struct Leaf<'a> {
    guard: Option<&'a LoadFn>,
    rate_limit: Option<&'a crate::spec::RateLimitRule>,
    idempotent: Option<u64>,
    before: &'a [BeforeFn],
    after: &'a [AfterFn],
}

impl<'a> Leaf<'a> {
    fn of(route: &'a Route, page: bool) -> Self {
        match (route.endpoint.as_ref().filter(|_| !page), route.page.as_ref()) {
            (Some(e), _) => Leaf {
                guard: e.guard.as_ref(),
                rate_limit: e.rate_limit.as_ref(),
                idempotent: e.idempotent,
                before: &e.before,
                after: &e.after,
            },
            (None, Some(p)) => Leaf {
                guard: p.guard.as_ref(),
                rate_limit: p.rate_limit.as_ref(),
                idempotent: p.idempotent,
                before: &p.before,
                after: &p.after,
            },
            (None, None) => Leaf { guard: None, rate_limit: None, idempotent: None, before: &[], after: &[] },
        }
    }
}
