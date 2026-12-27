//! The app: routes, layouts, loaders, actions, endpoints, hooks, error pages, the response cache. A port of
//! `@fyrqo/server` `createHandler`, answering the same requests with the same responses.

mod access;
mod cache_io;
mod cached;
mod routing;
mod ruled;
mod starting;
pub(crate) use access::Access;
#[cfg(feature = "renderer")]
use access::{Admission, Folder, at_home, drawn_with, pages_of, root_of};
use access::{Check, checks_of, hand_back};
pub(crate) use cached::Regenerating;
pub(crate) use routing::Found;
pub(crate) use ruled::AnsweredBy;
pub use ruled::rule_set;

use crate::Render;
#[cfg(feature = "renderer")]
use crate::answers::data_of;
use crate::answers::{caught, decision, unless_error};
use crate::builtins::{is_preflight, preflight, with_cors};
use crate::cache::{CacheEntry, CacheStore, MemoryCache, Revalidate};
use crate::defaults as d;
use crate::error::unless_panic;
#[cfg(feature = "renderer")]
use crate::html::escape;
#[cfg(feature = "renderer")]
use crate::html::{SWAP_SCRIPT, tag, with_nonce};
use crate::http_rules::none_match;
use crate::jobs::JobFn;
use crate::js::Value;
use crate::options::{AppOptions, ClientManifest};
#[cfg(feature = "renderer")]
use crate::options::{Css, RouteCss};
use crate::paths::RequestPath;
#[cfg(feature = "renderer")]
use crate::render::{IslandUse, Region};
#[cfg(feature = "renderer")]
use crate::response::html;
use crate::response::{Buffered, redirect, text};
use crate::router::{Matcher, Params};
use crate::timing::Phase;
use crate::{Body, BoxFuture, Ctx, Error, MaybeSend, Platform, Request, Response, Result, Url};
#[cfg(feature = "renderer")]
use bytes::Bytes;
use futures_util::TryStreamExt;
#[cfg(feature = "renderer")]
use futures_util::stream::{FuturesUnordered, StreamExt};
use http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use indexmap::IndexMap;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex};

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
shared_fn!(/// A `before` hook (RFC 0019 §6): after the guard of its layout or route, before the handler.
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
    /// `export const before`: after the page's guard, in order; `{ locals }` they return is added to `ctx.locals`.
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
    /// `export const revalidate`: kept in the response cache, and refreshed.
    pub revalidate: Option<Revalidate>,
    /// `export const cache`: its `Cache-Control` (an object or `false` is turned into the value at build).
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
    /// `export const before`: after the endpoint's guard, before every method's handler.
    pub before: Vec<BeforeFn>,
    /// `export const after`: on every method's response.
    pub after: Vec<AfterFn>,
    /// `export const rateLimit`.
    pub rate_limit: Option<crate::spec::RateLimitRule>,
    /// `export const idempotent = { ttl }`: unsafe methods run once per `Idempotency-Key`.
    pub idempotent: Option<u64>,
    /// `export const revalidate`: the GET answer is kept in the response cache, and refreshed.
    pub revalidate: Option<Revalidate>,
    /// `export const cache`: the GET answer's `Cache-Control` when the handler sets none.
    pub cache: Option<String>,
}

/// The route id of pages no route matched, and of routes a build's lists do not have.
pub const ANY_ROUTE: &str = "*";

/// One route.
#[derive(Clone)]
pub struct Route {
    pub id: String,
    pub pattern: String,
    /// Its rules (RFC 0019 §7) as the build resolved them; empty, those of its modules' fields.
    pub rules: crate::spec::RouteRuleSet,
    pub page: Option<PageModule>,
    pub layouts: Vec<Arc<LayoutModule>>,
    pub loading: Option<RenderFn>,
    pub error: Option<Arc<Boundary>>,
    pub not_found: Option<Arc<Boundary>>,
    pub endpoint: Option<EndpointModule>,
    /// Its rules once a request has asked for them.
    #[doc(hidden)]
    pub ruled: ruled::Ruled,
}

impl Route {
    pub fn new(pattern: &str) -> Route {
        Route {
            id: pattern.to_string(),
            pattern: pattern.to_string(),
            rules: crate::spec::RouteRuleSet::default(),
            page: None,
            layouts: Vec::new(),
            loading: None,
            error: None,
            not_found: None,
            endpoint: None,
            ruled: ruled::Ruled::default(),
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

/// A folder as the build knows it: its path under `src/routes`, and the rules a page in it has of its layouts.
type BuiltFolder = (Option<String>, crate::spec::RouteRuleSet, Fallback);

/// Deepest folder first, like the TypeScript build.
#[cfg(feature = "renderer")]
fn sorted_folders(mut folders: Vec<BuiltFolder>) -> Vec<Folder> {
    folders.sort_by_key(|(_, _, f)| std::cmp::Reverse(f.pattern.split('/').filter(|s| !s.is_empty()).count()));
    folders.into_iter().map(Folder::new).collect()
}

/// Continues a request past `handle` in hooks.
pub struct Next {
    app: Arc<Inner>,
    /// Where the route's answer leads: that is in the request's locale already.
    sent: Arc<Mutex<Option<HeaderValue>>>,
}

impl Next {
    pub async fn resolve(&self, ctx: Arc<Ctx>) -> Response {
        let routed = self.app.run(ctx).await;
        if self.app.i18n.is_some() {
            *crate::cache::locked(&self.sent) = routed.headers().get(header::LOCATION).cloned();
        }
        routed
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

#[cfg(feature = "renderer")]
impl HeadData {
    /// Adds what a [`HeadFn`] gave. An error it threw, or an answer it returned, is the page's.
    fn merge(&mut self, h: Value) -> Result<()> {
        let h = data_of(unless_error(h)?)?;
        if !matches!(h, Value::Object(_)) {
            return Ok(());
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
        Ok(())
    }
}

struct Inner {
    /// What each request has of the app, made with the first one.
    services: std::sync::OnceLock<crate::near::Near<crate::ctx::Services>>,
    /// Whether browsers make pages of this app ahead: the answer to a change lets those go.
    pages_ahead: bool,
    replay: crate::idempotency::Replay,
    counts: crate::builtins::Counts,
    matcher: Matcher<Arc<Route>>,
    /// `app.cdn`: purged by `revalidate_tag`, its tag header on the answers of routes with `revalidate.tags`.
    cdn: Option<Arc<crate::spec::CdnOptions>>,
    hooks: Option<HookFn>,
    /// `before` and `after` from `src/hooks.ts`: around every route.
    before: Vec<BeforeFn>,
    after: Vec<AfterFn>,
    /// `handleError` from `src/hooks.ts`.
    on_error: Option<JobFn>,
    /// `audit` from `src/hooks.ts`.
    audit: Option<AuditFn>,
    /// `init` from `src/hooks.ts`, and its run.
    init: Option<InitFn>,
    started: starting::Starting,
    #[cfg(feature = "renderer")]
    folders: Vec<Folder>,
    #[cfg(feature = "renderer")]
    not_found: Option<PageModule>,
    #[cfg(feature = "renderer")]
    manifest: Arc<ClientManifest>,
    /// The island loader's `<script>`, `[in order, async]`: made once, not on every page that has islands.
    #[cfg(feature = "renderer")]
    loaders: [Arc<str>; 2],
    options: AppOptions,
    trusted: Vec<String>,
    store: Arc<dyn CacheStore>,
    /// The build the copies in `store` belong to (`<cacheId>:`): every key starts with it, so another build's copy is
    /// none of ours.
    build: String,
    kv: Arc<dyn crate::data::KvStore>,
    db: Option<Arc<dyn crate::data::Database>>,
    files: Option<Arc<dyn crate::data::FileStore>>,
    /// Where sessions' data lives: the app's own, or `ctx.kv`'s for `store: 'kv'`; `None` keeps it in the cookie.
    session_store: Option<Arc<dyn crate::session::SessionStore>>,
    named: Arc<crate::data::Named>,
    /// `route()` input schemas by `"METHOD /pattern"`.
    operations: Operations,
    /// `codecs` (RFC 0031 §6): `None` without them, so bodies and answers are as they always were.
    codecs: Option<crate::codec::Codecs>,
    /// `src/channels/<name>.ts`, by name.
    channels: Option<crate::realtime::Channels>,
    /// The rules of every channel's address: CORS for the origins whose connections it takes.
    channel_rules: Arc<crate::spec::RouteRules>,
    /// `src/jobs/<name>.ts`: `ctx.jobs`, and what the hosts run.
    jobs: Option<Arc<crate::jobs::Jobs>>,
    regenerating: Regenerating,
    /// Numbers the renders in `regenerating`.
    renders: std::sync::atomic::AtomicU64,
    /// How many copies are on their way into `store` (`index.writes`): a hit looks for its own only when there are any.
    writing: std::sync::atomic::AtomicUsize,
    /// Whether `store` fails now, by what is asked of it (a read, a write): said once, until it works again.
    failing: [std::sync::atomic::AtomicBool; 2],
    /// The tags of cached keys, the copies on their way into the store and the build's (`seed.json`), shared with the
    /// requests.
    index: crate::cache::Index,
    /// The `revalidate.every` timers armed, by cache key: each with its number, and how to cancel it. One dropped
    /// past the bound is cancelled, so the sleeping tasks are as bounded as the map.
    timers: Mutex<IndexMap<String, (u64, Option<crate::platform::Cancel>)>>,
    /// `cache.maxEntries`: bounds the store, the tags and the timers.
    max_entries: usize,
    /// `images` as a JS value, for `<Image>` (`fyrqo::image`).
    #[cfg(feature = "renderer")]
    image_options: Arc<Value>,
    /// `i18n`: catalogs and locale rules, read once.
    i18n: Option<Arc<crate::i18n::I18n>>,
    /// `security.report`: the script inventory pages are compared with, and where reports go.
    #[cfg(feature = "security-headers")]
    monitor: Option<Arc<crate::inventory::Monitor>>,
    /// The plugins (RFC 0031), in the config's order: empty, none of their code runs.
    plugins: Vec<Arc<dyn crate::plugin::Plugin>>,
    /// `ready` of `src/hooks.ts`: asked by the server's readiness check.
    ready: Option<JobFn>,
    /// The file with the JavaScript that runs beside the app (RFC 0046 §4).
    beside: Option<String>,
    beside_processes: Option<usize>,
    /// The program with functions of another language (RFC 0046).
    program: Option<crate::program::Program>,
    /// `onStart` / `onStop` of the plugins and `src/hooks.ts`, and their start.
    life: Arc<crate::plugin::Lifecycle>,
    life_started: starting::Starting,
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
    on_error: Option<JobFn>,
    audit: Option<AuditFn>,
    security_report: Option<AuditFn>,
    init: Option<InitFn>,
    folders: Vec<BuiltFolder>,
    not_found: Option<PageModule>,
    manifest: ClientManifest,
    options: AppOptions,
    store: Option<Arc<dyn CacheStore>>,
    seed: HashMap<String, CacheEntry>,
    kv: Option<Arc<dyn crate::data::KvStore>>,
    db: Option<Arc<dyn crate::data::Database>>,
    files: Option<Arc<dyn crate::data::FileStore>>,
    named: crate::data::Named,
    operations: HashMap<String, crate::schema::Operation>,
    validators: crate::schema::compiled::Rules,
    codecs: Option<Vec<Arc<dyn crate::codec::Codec>>>,
    channels: Vec<crate::realtime::Channel>,
    channel_schemas: HashMap<String, crate::realtime::ContractSchemas>,
    job_fns: HashMap<String, crate::jobs::JobFn>,
    jobs_manifest: Option<crate::spec::JobsManifest>,
    job_queue: Option<Arc<dyn crate::jobs::JobQueue>>,
    session_store: Option<Arc<dyn crate::session::SessionStore>>,
    pubsub: Option<Arc<dyn crate::pubsub::PubSub>>,
    plugins: Vec<Arc<dyn crate::plugin::Plugin>>,
    /// A plugin the generated app could not make (its options): `build` fails with it.
    plugin_error: Option<String>,
    on_start: Option<JobFn>,
    on_stop: Option<JobFn>,
    ready: Option<JobFn>,
    beside: Option<String>,
    beside_processes: Option<usize>,
    /// The program with functions of another language (RFC 0046).
    program: Option<crate::program::Program>,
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
            // Called inside the deferred task: nothing of the hook runs before the answer. An error it gives is reported.
            let run = async move {
                Ok(match f(hook_ctx).await? {
                    Before::Next(v) => v,
                    Before::Answer(_) => Value::Undefined,
                })
            };
            ctx.defer(Box::pin(run)).await;
            Ok(Before::Next(Value::Undefined))
        })
    })
}

/// Runs `before` hooks in order: the first answer is the response, and the hooks after it and the handler don't run.
async fn run_befores(hooks: &[BeforeFn], ctx: &Arc<Ctx>) -> Result<Option<Response>> {
    for hook in hooks {
        ctx.access.ask();
        if let Some(r) = before_result(hook(ctx.clone()).await?, ctx).await? {
            return Ok(Some(r));
        }
        ctx.access.pass();
    }
    Ok(None)
}

/// What a `before` hook gave: its answer, or `None` to go on, `{ locals }` added to `ctx.locals`. An error it returned
/// is thrown.
pub(crate) async fn before_result(out: Before, ctx: &Ctx) -> Result<Option<Response>> {
    let next = match out {
        Before::Answer(r) => return Ok(Some(r)),
        Before::Next(v) => match decision(v).await {
            Err(Error::Response(r)) => return Ok(Some(r)),
            v => v?,
        },
    };
    if let Value::Object(add) = next.get("locals")
        && let Ok(mut locals) = ctx.locals.lock()
    {
        locals.extend(add.iter().map(|(k, v)| (k.clone(), v.clone())));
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
            let r = match run_befores(&hooks.0, &ctx).await? {
                Some(r) => r,
                None => handler(ctx.clone()).await?,
            };
            // Data returned rather than a `Response` (`codecs`): written by `Accept` before the `after` hooks see it.
            let mut r = crate::codec::answer_for(&ctx, r)?;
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

/// A [`HeadFn`] from a `head` export (a function of `{ params, url, data }`, or a constant): an error it throws is
/// the value it gives.
pub fn head_fn<F>(f: F) -> HeadFn
where
    F: Fn(Value) -> Result<Value> + MaybeSend + crate::MaybeSync + 'static,
{
    Arc::new(move |v| f(v.clone()).unwrap_or_else(caught))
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
    pub fn on_error(self, f: ErrorFn) -> Self {
        self.on_error_ctx(Arc::new(move |_ctx, input| f(input)))
    }
    /// [`AppBuilder::on_error`] of compiled TypeScript, which reads the context itself: its stores, session and env.
    #[doc(hidden)]
    pub fn on_error_ctx(mut self, f: JobFn) -> Self {
        self.on_error = Some(f);
        self
    }
    /// `audit` in `src/hooks.ts`: where `ctx.audit` events go, instead of stdout.
    pub fn audit(mut self, f: AuditFn) -> Self {
        self.audit = Some(f);
        self
    }
    /// `securityReport` in `src/hooks.ts`: where `security.report` sends change reports, instead of the console.
    pub fn security_report(mut self, f: AuditFn) -> Self {
        self.security_report = Some(f);
        self
    }
    /// `init` in `src/hooks.ts`: runs once before the first request is answered; readiness waits for it.
    pub fn init(mut self, f: InitFn) -> Self {
        self.init = Some(f);
        self
    }
    /// `onStart` in `src/hooks.ts` (RFC 0031 §5): after the plugins' own, before the server accepts connections.
    pub fn on_start(self, f: InitFn) -> Self {
        self.on_start_ctx(Arc::new(move |_ctx, input| f(input)))
    }
    /// `onStop` in `src/hooks.ts`: once the server stops accepting, before the plugins' own.
    pub fn on_stop(self, f: InitFn) -> Self {
        self.on_stop_ctx(Arc::new(move |_ctx, input| f(input)))
    }
    /// [`AppBuilder::on_start`] of compiled TypeScript, which reaches the app's stores through the context.
    #[doc(hidden)]
    pub fn on_start_ctx(mut self, f: JobFn) -> Self {
        self.on_start = Some(f);
        self
    }
    /// [`AppBuilder::on_stop`] of compiled TypeScript, as [`AppBuilder::on_start_ctx`].
    #[doc(hidden)]
    pub fn on_stop_ctx(mut self, f: JobFn) -> Self {
        self.on_stop = Some(f);
        self
    }
    /// `ready` of `src/hooks.ts`: the server's readiness check asks it, and answers 503 while it fails.
    pub fn ready_ctx(mut self, f: JobFn) -> Self {
        self.ready = Some(f);
        self
    }
    /// Some of the app's code is JavaScript (RFC 0046 §4), which `file` runs in Bun beside the server
    /// ([`crate::beside::call`]). The file is next to the program: `beside.js` is `dist/server/beside.js`.
    pub fn beside(mut self, file: impl Into<String>) -> Self {
        self.beside = Some(file.into());
        self
    }
    /// `backend.processes`: how many processes run the file of [`beside`](Self::beside).
    pub fn beside_processes(mut self, count: usize) -> Self {
        self.beside_processes = Some(count);
        self
    }
    /// Functions of another language, in a program that runs beside the server (RFC 0046, [`crate::program::call`]).
    pub fn program(mut self, program: crate::program::Program) -> Self {
        self.program = Some(program);
        self
    }
    /// A plugin (RFC 0031), after the ones added before it: its `before` runs after theirs, its `after` before.
    pub fn plugin(mut self, p: Arc<dyn crate::plugin::Plugin>) -> Self {
        self.plugins.push(p);
        self
    }
    /// A plugin as a `#[fyrqo::plugin]` function made it from its options: an `Err` fails [`AppBuilder::build`].
    pub fn made_plugin(mut self, made: std::result::Result<Arc<dyn crate::plugin::Plugin>, String>) -> Self {
        match made {
            Ok(p) => self.plugins.push(p),
            Err(e) => {
                self.plugin_error.get_or_insert(e);
            }
        }
        self
    }
    pub fn fallback(mut self, f: Fallback) -> Self {
        self.folders.push((None, crate::spec::RouteRuleSet::default(), f));
        self
    }
    /// As [`AppBuilder::fallback`], with what the build knows of the folder: its path under `src/routes` (`/` for the
    /// root), and the rules its layouts give a page in it.
    #[doc(hidden)]
    pub fn folder(mut self, id: &str, rules: crate::spec::RouteRuleSet, f: Fallback) -> Self {
        self.folders.push((Some(id.to_string()), rules, f));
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
    /// Where the response cache keeps copies. Default: in memory.
    pub fn cache(mut self, store: Arc<dyn CacheStore>) -> Self {
        self.store = Some(store);
        self
    }

    /// The copies the build rendered of routes with `prerender` and `revalidate` (`seed.json`), by path: the cache
    /// starts with them.
    pub fn seed(mut self, seed: HashMap<String, CacheEntry>) -> Self {
        self.seed = seed;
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

    /// A named KV store: `ctx.kvs.<name>` (`data.kvs`). Any `KvStore`: a built-in one, or a driver of your own.
    pub fn named_kv(mut self, name: impl Into<String>, kv: Arc<dyn crate::data::KvStore>) -> Self {
        self.named.kvs.insert(name.into(), kv);
        self
    }

    /// A named database: `ctx.dbs.<name>` (`data.dbs`). Any `Database`: a built-in one, or a driver of your own.
    pub fn named_db(mut self, name: impl Into<String>, db: Arc<dyn crate::data::Database>) -> Self {
        self.named.dbs.insert(name.into(), db);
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

    /// A job's `run` (`src/jobs/<name>.ts`); its options come from `jobs.json` ([`AppBuilder::jobs_manifest`]).
    pub fn job(mut self, name: &str, f: crate::jobs::JobFn) -> Self {
        self.job_fns.insert(name.to_string(), f);
        self
    }

    /// The jobs' options and the schedules' zones (`jobs.json`, written by the build).
    pub fn jobs_manifest(mut self, manifest: crate::spec::JobsManifest) -> Self {
        self.jobs_manifest = Some(manifest);
        self
    }

    /// The queue jobs wait in, in place of the one `jobs.driver` names: a host's (`cloudflare-queues` on Workers) or
    /// the app's own.
    pub fn job_queue(mut self, queue: Arc<dyn crate::jobs::JobQueue>) -> Self {
        self.job_queue = Some(queue);
        self
    }

    /// Where sessions' data lives, in place of `session.store`: the app's own [`crate::session::SessionStore`]. The
    /// cookie then carries only the session's id. Sessions still need `session` in the options (keys, timeouts).
    pub fn session_store(mut self, store: Arc<dyn crate::session::SessionStore>) -> Self {
        self.session_store = Some(store);
        self
    }

    /// The broker between the app's server instances (`drivers.pubsub` in src/hooks.ts): `app` stores with
    /// `sync: true` and channel rooms reach every instance through it. None by default: each keeps its own.
    pub fn pubsub(mut self, pubsub: Arc<dyn crate::pubsub::PubSub>) -> Self {
        self.pubsub = Some(pubsub);
        self
    }

    /// Validators emitted by the compiler. Linked against the installed operation schemas at startup.
    #[doc(hidden)]
    pub fn validators(mut self, rules: crate::schema::compiled::Rules) -> Self {
        self.validators = rules;
        self
    }

    /// Input schemas for `route()` endpoints (`operations.json`): validated before the handler.
    pub fn operations(mut self, operations: HashMap<String, crate::schema::Operation>) -> Self {
        self.operations = operations;
        self
    }

    /// A body codec (RFC 0031 §6): request bodies of its type are decoded for `route()`, and the data an endpoint
    /// returns is written in its type when `Accept` asks. An app with codecs also answers 415 for a body type no
    /// one reads where a route declares a body, and 406 when `Accept` names no type it writes.
    pub fn codec(mut self, codec: Arc<dyn crate::codec::Codec>) -> Self {
        self.codecs.get_or_insert_with(Vec::new).push(codec);
        self
    }

    /// The app's codecs, all at once (`codecs` in `src/hooks.ts`): an empty list still turns them on, JSON alone.
    pub fn codecs(mut self, codecs: Vec<Arc<dyn crate::codec::Codec>>) -> Self {
        self.codecs.get_or_insert_with(Vec::new).extend(codecs);
        self
    }

    fn check_builtins(&self) -> std::result::Result<(), String> {
        #[cfg(not(feature = "renderer"))]
        if self
            .routes
            .iter()
            .any(|r| r.page.is_some() || r.error.is_some() || r.not_found.is_some() || r.loading.is_some())
            || !self.folders.is_empty()
            || self.not_found.is_some()
        {
            return Err("HTML routes require fyrqo's renderer Cargo feature".into());
        }
        if !cfg!(feature = "sessions") && self.options.session.is_some() {
            return Err("sessions() requires the sessions Cargo feature".into());
        }
        if !cfg!(feature = "idempotency")
            && self.routes.iter().any(|r| {
                r.endpoint.as_ref().is_some_and(|m| m.idempotent.is_some())
                    || r.page.as_ref().is_some_and(|m| m.idempotent.is_some())
            })
        {
            return Err("idempotent routes require the idempotency Cargo feature".into());
        }
        if self.options.builtins.iter().any(|b| !crate::builtins::serves(&b.r#type)) {
            return Err("the API document or reference page requires its openapi or api-docs Cargo feature".into());
        }
        if let Some(c) = self.options.cors_options() {
            crate::builtins::check_cors(c)?;
        }
        // A built-in the options ask for and this binary lacks (a crate built by hand): said, and off.
        for (plugin, option) in crate::builtins::missing(&self.options) {
            eprintln!(
                "[fyrqo] `{option}` is set, but this server was built without the {plugin}() plugin's Cargo feature: it is off"
            );
        }
        Ok(())
    }

    pub fn build(mut self) -> std::result::Result<App, String> {
        if let Some(e) = self.plugin_error.take() {
            return Err(e);
        }
        crate::plugin::add_routes(&self.plugins, &mut self.routes)?;
        self.check_builtins()?;
        // `server.fetch`: the limits of the app's `fetch` calls (one app per process, as `platform::set_current`).
        crate::fetch::configure(crate::fetch::Limits::from_options(self.options.fetch.as_ref()));
        let mut trusted = self.options.trusted_origins.clone();
        if let Some(c) = self.options.cors_options() {
            trusted.extend(c.origins.iter().filter(|o| *o != "*").cloned());
        }
        let channel_rules = Arc::new(channel_rules(&trusted));
        let realtime = self.options.realtime.clone();
        let max = max_entries(&self.options);
        let build = self.manifest.cache_id.as_ref().map_or_else(String::new, |id| format!("{id}:"));
        let kv = self.kv.unwrap_or_else(|| Arc::new(crate::data::MemoryKv::new()));
        let kv_sessions =
            self.options.session.as_ref().and_then(|s| s.store.as_ref()).map(|s| s.as_str()) == Some("kv");
        let session_store = self.session_store.or_else(|| {
            kv_sessions.then(|| -> Arc<dyn crate::session::SessionStore> {
                Arc::new(crate::session::KvSessionStore::new(kv.clone()))
            })
        });
        let mut named = self.named;
        if let Some(session) = &self.options.session {
            // Sessions in the memory that `ctx.kv` is in end with it.
            let outlive = session_store.as_ref().is_none_or(|store| !store.in_memory());
            named.sessions = crate::session::Life { max_age: session.max_age, outlive, dev: self.options.dev };
        }
        let named = Arc::new(named);
        let channels = opened(self.channels, self.channel_schemas, realtime, self.pubsub);
        let jobs = (!self.job_fns.is_empty()).then(|| {
            let stores = crate::jobs::Stores {
                kv: Some(kv.clone()),
                db: self.db.clone(),
                files: self.files.clone(),
                named: named.clone(),
                channels: channels.clone(),
            };
            let manifest = self.jobs_manifest.unwrap_or_default();
            let jobs =
                crate::jobs::Jobs::new(manifest, self.job_fns, self.options.jobs.as_ref(), stores, self.job_queue);
            Arc::new(jobs.with_reporting(self.on_error.clone(), self.options.dev))
        });
        #[cfg(feature = "security-headers")]
        let monitor = self
            .options
            .security_report
            .clone()
            .map(|o| Arc::new(crate::inventory::Monitor::new(o, self.security_report.clone())));
        let i18n = self.options.i18n.clone().map(|o| Arc::new(crate::i18n::I18n::new(o)));
        let queries = ruled::query_lists(&self.routes, self.options.rules.as_deref().unwrap_or(&[]));
        let index = crate::cache::Indexes { seed: self.seed, max, i18n: i18n.clone(), queries, ..Default::default() };
        Ok(App {
            inner: Arc::new(Inner {
                pages_ahead: self.options.pages_ahead() && self.routes.iter().any(|r| r.page.is_some()),
                replay: crate::idempotency::Replay::new(self.options.api.as_ref()),
                counts: Default::default(),
                #[cfg(feature = "security-headers")]
                monitor,
                matcher: Matcher::new(self.routes.into_iter().map(|r| (r.pattern.clone(), Arc::new(r)))),
                hooks: self.hooks,
                before: self.before,
                after: self.after,
                services: std::sync::OnceLock::new(),
                on_error: self.on_error,
                audit: self.audit,
                init: self.init,
                started: starting::Starting::default(),
                #[cfg(feature = "renderer")]
                folders: sorted_folders(self.folders),
                #[cfg(feature = "renderer")]
                not_found: self.not_found,
                #[cfg(feature = "renderer")]
                loaders: [loader_script(&self.manifest, false).into(), loader_script(&self.manifest, true).into()],
                #[cfg(feature = "renderer")]
                manifest: Arc::new(self.manifest),
                #[cfg(feature = "renderer")]
                image_options: Arc::new(
                    self.options.images.as_ref().map(Value::from_serde).unwrap_or_else(crate::image::default_options),
                ),
                i18n: i18n.clone(),
                // `app.cdn`, off in dev: nothing there is on the CDN.
                cdn: self.options.cdn.clone().filter(|_| !self.options.dev && cfg!(feature = "cache")).map(Arc::new),
                options: self.options,
                trusted,
                store: self.store.unwrap_or_else(|| Arc::new(MemoryCache::new(max))),
                build,
                kv,
                session_store,
                jobs,
                db: self.db,
                files: self.files,
                named,
                operations: Operations::of(crate::schema::compiled::link(self.operations, self.validators)),
                codecs: self.codecs.map(Into::into),
                channel_rules,
                channels,
                regenerating: Arc::new(Mutex::new(HashMap::new())),
                renders: std::sync::atomic::AtomicU64::new(0),
                writing: Default::default(),
                failing: Default::default(),
                index: Arc::new(Mutex::new(index)),
                timers: Mutex::new(IndexMap::new()),
                max_entries: max,
                ready: self.ready,
                beside: self.beside,
                beside_processes: self.beside_processes,
                program: self.program,
                life: Arc::new(crate::plugin::Lifecycle::new(self.plugins.clone(), self.on_start, self.on_stop)),
                plugins: self.plugins,
                life_started: starting::Starting::default(),
            }),
        })
    }
}

/// `cache.maxEntries`: how many answers the app keeps.
fn max_entries(options: &AppOptions) -> usize {
    let set = options.cache.as_ref().and_then(|cache| cache.max_entries);
    set.map_or(usize::try_from(d::CACHE_MAX_ENTRIES).unwrap_or(500), |n| usize::try_from(n).unwrap_or(usize::MAX))
}

/// The app's channels by name, each with its contract, the app's `realtime` options and its broker. `None`: it has none.
fn opened(
    channels: Vec<crate::realtime::Channel>,
    mut schemas: HashMap<String, crate::realtime::ContractSchemas>,
    options: Option<crate::spec::RealtimeOptions>,
    pubsub: Option<Arc<dyn crate::pubsub::PubSub>>,
) -> Option<crate::realtime::Channels> {
    // `sync` stores and rooms reach the other instances through the app's broker, if it has one.
    crate::store::set_pubsub(pubsub.clone());
    let open = |mut channel: crate::realtime::Channel| {
        channel.within(options.clone());
        if let Some(broker) = &pubsub {
            channel.relay_through(broker.clone());
        }
        let channel = match schemas.remove(&channel.name) {
            Some(contract) if channel.schemas.is_none() => channel.schemas(contract),
            _ => channel,
        };
        (channel.name.clone(), Arc::new(channel))
    };
    (!channels.is_empty()).then(|| Arc::new(channels.into_iter().map(open).collect()))
}

/// Channels answer the pages of the origins the app trusts, whatever its own `cors` says.
fn channel_rules(trusted: &[String]) -> crate::spec::RouteRules {
    let shared = (!trusted.is_empty()).then(|| crate::spec::CorsOptions {
        origins: trusted.to_vec(),
        credentials: true,
        ..Default::default()
    });
    crate::spec::RouteRules {
        cors: Some(shared.map_or(crate::spec::Toggle::Off, crate::spec::Toggle::On)),
        ..Default::default()
    }
}

const ENDPOINT_METHODS: [&str; 6] = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

/// The client router's requests have it.
const NAV: HeaderName = HeaderName::from_static(d::NAV_HEADER);

fn header_str(h: &HeaderMap, name: impl http::header::AsHeaderName) -> Option<&str> {
    h.get(name).and_then(|v| v.to_str().ok())
}

fn set_header(h: &mut HeaderMap, name: &str, value: &str) {
    if let (Ok(k), Ok(v)) = (HeaderName::try_from(name), HeaderValue::from_str(value)) {
        h.insert(k, v);
    }
}

fn wants_html(h: &HeaderMap) -> bool {
    header_str(h, header::ACCEPT).unwrap_or("").contains("text/html")
}

fn is_form(method: &Method, h: &HeaderMap) -> bool {
    if matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS) {
        return false;
    }
    let t = header_str(h, "content-type").unwrap_or("").split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    t.is_empty() || t == "application/x-www-form-urlencoded" || t == "multipart/form-data" || t == "text/plain"
}

/// A form post `app.csrf` refuses: from another site, unless it is turned off (`false`) or the origin is trusted.
fn refused_post(options: &AppOptions, ctx: &Ctx, trusted: &[String]) -> bool {
    options.csrf.unwrap_or(d::CSRF) && cross_site(ctx, trusted)
}

/// `app.trailingSlash` on the request's URL: the 308 to answer, or (`always`, `ignore`) the path routes see in place of
/// the one with the slash.
fn slash_redirect(url: &mut Url, mode: &str) -> Option<String> {
    match crate::paths::trailing_slash(&url.pathname, mode)? {
        crate::paths::Slash::Redirect(to) => Some(format!("{to}{}", url.search)),
        crate::paths::Slash::Path(path) => {
            url.pathname = path;
            None
        }
    }
}

/// Sent from another site. A browser that says so itself (`Sec-Fetch-Site`, which no page can set) is believed: it knows
/// the address of the site, and a server behind a proxy may not. The `Origin` of the page decides for the others.
fn cross_site(ctx: &Ctx, trusted: &[String]) -> bool {
    static TOLD: std::sync::Once = std::sync::Once::new();
    let origin = ctx.header("origin");
    if origin.is_some_and(|origin| trusted.iter().any(|t| t == origin)) {
        return false;
    }
    let own = ctx.url.origin();
    if let Some((origin, host)) = origin.zip(own.strip_prefix("http://"))
        && origin.strip_prefix("https://") == Some(host)
    {
        TOLD.call_once(|| {
            eprintln!(
                "[fyrqo] the browser is at {origin} and this server sees {own}: a proxy in front ends HTTPS. Set `server.trustProxy` to the number of proxies, and let them send `X-Forwarded-Proto`. Until then `ctx.url` has the wrong address, channels open no WebSocket, and older browsers cannot post forms."
            );
        });
    }
    match ctx.header("sec-fetch-site") {
        Some("same-origin" | "none") => false,
        Some("cross-site") => true,
        _ => origin.is_some_and(|origin| origin != own),
    }
}

/// Adds `field` to the response's `Vary` unless it's there (or `*`).
fn vary_on(mut r: Response, field: &str) -> Response {
    crate::http_rules::add_vary(r.headers_mut(), field);
    r
}

/// Copies headers set during the request (cookies...) onto an early response.
fn with_headers(mut r: Response, set: &HeaderMap) -> Response {
    if set.is_empty() {
        return r;
    }
    // What the response had before: a header set several times (`RateLimit-Policy`) keeps all its values.
    let had: Vec<http::HeaderName> = set.keys().filter(|k| r.headers().contains_key(*k)).cloned().collect();
    for (k, v) in set {
        if *k == header::SET_COOKIE || !had.contains(k) {
            r.headers_mut().append(k.clone(), v.clone());
        }
    }
    r
}

#[cfg(feature = "renderer")]
fn html_response(body: String, status: u16, mut headers: HeaderMap) -> Response {
    let mut r = html(body, status);
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    *r.headers_mut() = headers;
    r
}

#[cfg(feature = "renderer")]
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

#[cfg(feature = "renderer")]
fn loader_script(m: &ClientManifest, is_async: bool) -> String {
    format!(
        "<script type=\"module\"{}>{}</script>",
        if is_async { " async" } else { "" },
        replace_ci(&m.loader, "</script", "<\\/script")
    )
}

#[cfg(feature = "renderer")]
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
#[cfg(feature = "renderer")]
struct PageExtras {
    /// Attributes of `<html>`, with their leading space.
    html: String,
    /// Inline scripts at the top of `<head>` (prerendered pages).
    scripts: String,
    /// Alternate, canonical and `og:locale` tags, after the page's links.
    seo: String,
}

/// Keep the same document order and raw-byte accounting as server/document.ts.
#[cfg(feature = "renderer")]
fn append_shared<'a>(
    preload: &mut Vec<&'a str>,
    router: Option<&'a str>,
    shared: &'a IndexMap<String, IndexMap<String, u64>>,
    mut remaining: u64,
) {
    let mut seen = std::collections::HashSet::new();
    let mut roots = preload.clone();
    if let Some(file) = router.filter(|file| !preload.contains(file)) {
        roots.push(file);
    }
    for root in roots {
        let Some(imports) = shared.get(root) else { continue };
        for (file, &bytes) in imports {
            let href = file.as_str();
            if Some(href) == router || preload.contains(&href) || bytes > remaining || seen.insert(href) {
                continue;
            }
            preload.push(href);
            remaining -= bytes;
            if remaining == 0 {
                return;
            }
        }
    }
}

/// Everything up to and including `<body>`. `streaming`: regions will follow the shell. `own`: the route's own
/// stylesheet (`css.split`), after the shared one.
#[allow(clippy::too_many_arguments)]
#[cfg(feature = "renderer")]
fn document_start(
    o: &AppOptions,
    m: &ClientManifest,
    head: &HeadData,
    islands: &[IslandUse],
    streaming: bool,
    extras: Option<&PageExtras>,
    path: &str,
    nonce: Option<&str>,
    own: Option<&RouteCss>,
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
    for href in m.fonts.iter().chain(own.map_or(&[][..], |c| &c.fonts[..])) {
        h.push_str(&tag(
            "link",
            &[("rel", "preload"), ("href", href), ("as", "font"), ("type", "font/woff2"), ("crossorigin", "")],
        ));
    }
    let stylesheet = |href: &str| {
        let mut a = vec![("rel", "stylesheet"), ("href", href)];
        a.extend(m.integrity.get(href).map(|i| ("integrity", i.as_str())));
        tag("link", &a)
    };
    if let Some(Css::Href { href }) = &m.css {
        h.push_str(&stylesheet(href));
    }
    if let Some(route) = own {
        for sheet in route.layouts.iter().chain(std::iter::once(&route.css)) {
            match sheet {
                Css::Inline { inline } => {
                    h.push_str(&format!("<style>{}</style>", replace_ci(inline, "</style", "<\\/style")));
                }
                Css::Href { href } => h.push_str(&stylesheet(href)),
            }
        }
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
    let budget = o.islands.as_ref().and_then(|i| i.shared_preload_bytes).unwrap_or(d::ISLAND_SHARED_PRELOAD_BYTES);
    if let Some(shared) = m.shared_imports.as_ref().filter(|_| !preload.is_empty() && budget > 0) {
        append_shared(&mut preload, m.router.as_deref().filter(|_| nav.is_some()), shared, budget);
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
    if o.pages_ahead() {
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

/// `GET /_fyrqo/jobs/cron` with `Authorization: Bearer $CRON_SECRET`: an outside scheduler's tick of the schedules.
/// `None` for any other request, and when no secret is set (the path is then not there).
async fn cron(
    jobs: Option<&Arc<crate::jobs::Jobs>>,
    url: &Url,
    headers: &http::HeaderMap,
    platform: &Arc<dyn Platform>,
) -> Option<Response> {
    let jobs = jobs?;
    if url.pathname != d::JOBS_CRON_PATH {
        return None;
    }
    let secret = platform.env(d::JOBS_CRON_SECRET_ENV).filter(|s| !s.is_empty())?;
    let given = header_str(headers, "authorization").unwrap_or("");
    if !crate::random::same_secret(given, &format!("Bearer {secret}")) {
        return Some(crate::text("Unauthorized", 401));
    }
    jobs.scheduled(platform.now_ms(), platform).await;
    let mut r = crate::response::empty(204);
    r.headers_mut().insert(http::header::CACHE_CONTROL, http::HeaderValue::from_static("no-store"));
    Some(r)
}

impl App {
    /// The `realtime` app options.
    pub fn realtime_options(&self) -> Option<&crate::realtime::RealtimeOptions> {
        self.inner.options.realtime.as_ref()
    }

    /// The app's jobs (`src/jobs`): servers run them, Workers hand them queue batches and cron ticks.
    pub fn jobs(&self) -> Option<&Arc<crate::jobs::Jobs>> {
        self.inner.jobs.as_ref()
    }

    /// The server stops: ends the connections to every channel, each with its `leave`.
    pub async fn close_channels(&self) {
        let all = self.inner.channels.iter().flat_map(|channels| channels.values());
        futures_util::future::join_all(all.map(|channel| channel.close())).await;
    }

    /// A realtime channel by name (`src/channels/<name>.ts`), for in-process transports.
    pub fn channel(&self, name: &str) -> Option<Arc<crate::realtime::Channel>> {
        self.inner.channels.as_ref()?.get(name).cloned()
    }

    pub fn builder() -> AppBuilder {
        AppBuilder::default()
    }

    /// Whether this deployment serves `path`: the build's route lists, narrowed by `FYRQO_ROUTES_INCLUDE` /
    /// `FYRQO_ROUTES_EXCLUDE` as `env` has them. Servers ask it before a prerendered page.
    pub fn served_with(&self, path: &str, env: &dyn Fn(&str) -> Option<String>) -> bool {
        self.inner.served_with(path, env)
    }

    /// What the app knows of the file at `address`, a prerendered page or one of the app's own: servers ask before they
    /// send it. `None`: a page this deployment leaves out (its route lists), and the app answers.
    pub fn page_file(
        &self,
        request: &http::request::Parts,
        address: &str,
        env: &dyn Fn(&str) -> Option<String>,
    ) -> Option<crate::paths::PageFile> {
        let i18n = self.inner.i18n.as_ref().map(|i| &i.options);
        let path = i18n.map_or_else(|| address.to_string(), |o| crate::i18n::page_at(o, address).0);
        let plain = |path: String| crate::paths::PageFile { path, ..Default::default() };
        // No route has it: a file of the app's own (`public/`). The route lists are about routes, the languages about
        // pages.
        let is_page = match self.inner.matcher.find(&path) {
            Ok(None) => return Some(plain(address.to_string())),
            Ok(Some((route, _))) => route.page.is_some(),
            Err(_) => true,
        };
        if !self.inner.served_with(&path, env) {
            return None;
        }
        match i18n.filter(|_| is_page) {
            Some(o) => crate::i18n::page_file(o, request, address),
            None => Some(plain(path)),
        }
    }

    /// Whether the app has an `init` hook (servers report "starting" until it has run).
    pub fn has_init(&self) -> bool {
        self.inner.init.is_some()
    }

    /// Runs `init` from `src/hooks.ts` with `{ env }`: the first call starts it, every call awaits the same run. `Err`
    /// carries the failure's message; servers then keep the instance out of rotation, and the next call tries again.
    pub fn init(&self, env: Value) -> impl Future<Output = std::result::Result<(), String>> + use<> {
        let app = self.clone();
        self.inner.started.run(crate::platform::current(), move || app.run_init(env.clone()))
    }

    fn run_init(&self, env: Value) -> BoxFuture<'static, starting::Outcome> {
        let hook = self.inner.init.clone();
        Box::pin(async move {
            let Some(hook) = hook else { return Ok(()) };
            hook(Value::object([("env", env)])).await.and_then(unless_error).map(|_| ()).map_err(|e| e.to_string())
        })
    }

    /// The file with the app's JavaScript, if some of its code did not compile to Rust ([`AppBuilder::beside`]).
    pub fn beside(&self) -> Option<&str> {
        self.inner.beside.as_deref()
    }
    /// How many processes run it, when the app says so ([`AppBuilder::beside_processes`]).
    pub fn beside_processes(&self) -> Option<usize> {
        self.inner.beside_processes
    }
    /// The program with functions of another language ([`AppBuilder::program`]).
    pub fn program(&self) -> Option<&crate::program::Program> {
        self.inner.program.as_ref()
    }

    /// Whether the app has a `ready` hook, which readiness checks ask.
    pub fn has_ready(&self) -> bool {
        self.inner.ready.is_some()
    }

    /// Runs `ready` from `src/hooks.ts` with `{ env }` and the app's stores: `Err` while the app is not ready, with the
    /// reason, which is for the log alone.
    pub fn ready(&self, env: Value) -> BoxFuture<'static, std::result::Result<(), String>> {
        let (hook, app) = (self.inner.ready.clone(), self.running(env));
        Box::pin(async move {
            let Some(hook) = hook else { return Ok(()) };
            let ran = crate::error::unless_panic("it", async { app.run(&hook).await }).await;
            ran.and_then(unless_error).map(|_| ()).map_err(|e| e.to_string())
        })
    }

    /// Whether the app has `onStart` or `onStop` (in its plugins or `src/hooks.ts`): servers then call
    /// [`App::start`] before they accept connections, and [`App::stop`] once they stop.
    pub fn has_lifecycle(&self) -> bool {
        self.inner.life.any()
    }

    /// The app as `onStart` and `onStop` see it.
    fn running(&self, env: Value) -> crate::plugin::RunningApp {
        crate::plugin::RunningApp {
            env,
            kv: self.inner.kv.clone(),
            db: self.inner.db.clone(),
            files: self.inner.files.clone(),
            named: self.inner.named.clone(),
        }
    }

    /// Runs `onStart` of the plugins, then of `src/hooks.ts` (RFC 0031 §5), once: every call awaits the same run.
    /// `Err` names the one that failed; what had started is stopped again, and the next call tries again.
    pub fn start(&self, env: Value) -> impl Future<Output = std::result::Result<(), String>> + use<> {
        let app = self.clone();
        self.inner.life_started.run(crate::platform::current(), move || app.run_start(env.clone()))
    }

    fn run_start(&self, env: Value) -> BoxFuture<'static, starting::Outcome> {
        let (life, app) = (self.inner.life.clone(), self.running(env));
        Box::pin(async move { life.start(&app).await })
    }

    /// Runs `onStop` of `src/hooks.ts`, then of the plugins, last first: what has started stops, once.
    pub async fn stop(&self, env: Value) {
        self.inner.life.stop(&self.running(env)).await;
    }

    /// Handles one request (the WinterTC `fetch`). All of its code runs on `platform`: `platform::current()` is this
    /// one in its handlers, in the work it leaves behind and in the body it streams.
    pub async fn fetch(&self, request: Request, platform: Arc<dyn Platform>) -> Response {
        crate::platform::adopt(&platform);
        let sent = self.inner.beside.is_some().then(crate::beside::Sent::default);
        let work = std::pin::pin!(self.answer(request, platform.clone(), sent.clone()));
        // Dropped with this future as well, before the work in it: a body that is dropped then was the visitor's.
        let _sent = crate::beside::OnceSent(sent);
        let response = crate::platform::scope(platform.clone(), work).await;
        // Whoever made the answer: Workers throw at a body with such a status, and a server would send it.
        let bodiless = crate::response::null_body_status(response.status());
        let scoped = |chunks| crate::platform::scope(platform, chunks);
        response.map(|body| if bodiless { Body::Empty } else { body.through(scoped) })
    }

    async fn answer(
        &self,
        request: Request,
        platform: Arc<dyn Platform>,
        sent: Option<crate::beside::Sent>,
    ) -> Response {
        // Hosts that never called `start` or `init` (Workers, tests) run them with the first request, and again with
        // the next one after a failure.
        let (life, init) = (&self.inner.life_started, &self.inner.started);
        let on_start = || self.run_start(platform.env_value());
        let on_init = || self.run_init(platform.env_value());
        if (self.inner.life.any() && !life.before(&platform, "", on_start).await)
            || (self.inner.init.is_some() && !init.before(&platform, "[fyrqo] init failed: ", on_init).await)
        {
            let mut r = crate::schema::error_json(503, "Service Unavailable");
            r.headers_mut().insert(http::header::RETRY_AFTER, d::START_RETRY_AFTER.into());
            return r;
        }
        let inner = &self.inner;
        let (mut parts, body) = request.into_parts();
        crate::http_rules::one_line_each(&mut parts.headers);
        // A preflight gets its path's CORS, and the route's for the method it asks about.
        if is_preflight(&parts.method, &parts.headers)
            && let Some(c) = inner.preflight_cors(
                &crate::paths::canonical_path(parts.uri.path(), crate::paths::slash_mode(inner.options.trailing_slash)),
                &parts.headers,
                &*platform,
            )
        {
            return preflight(&parts.headers, &c);
        }
        let target = parts.uri.path_and_query().map_or("/", |p| p.as_str());
        let authority = parts.uri.authority().map(http::uri::Authority::as_str);
        let host = authority.or_else(|| header_str(&parts.headers, header::HOST)).unwrap_or("localhost");
        let mut url = Url::new(parts.uri.scheme_str().unwrap_or("http"), host, target);
        if url.pathname.contains('%') {
            url.pathname = crate::paths::normalized_path(&url.pathname);
        }
        if let Some(r) = cron(inner.jobs.as_ref(), &url, &parts.headers, &platform).await {
            return r;
        }
        // `app.trailingSlash`: the 308 is answered where the page would be (header rules and the session's cookie
        // apply), and routes see the path without its slash.
        let nav_origin = parts.headers.contains_key(NAV).then(|| url.origin());
        let slash = slash_redirect(&mut url, crate::paths::slash_mode(inner.options.trailing_slash));
        let asked = (target.split('?').next() != Some(url.pathname.as_str()))
            .then(|| Arc::from(Url::new(&url.protocol, &url.host, target).href()));
        let method = parts.method.clone();
        let req_headers = kept_headers(&parts.headers);
        #[cfg(feature = "security-headers")]
        let host = platform.clone();
        let lang = || inner.options.lang.clone().unwrap_or_else(|| d::LANG.to_string());
        let locale = if inner.i18n.is_some() { String::new() } else { lang() };
        let mut ctx = Ctx::in_locale(parts, url, body, platform, locale);
        ctx.asked = asked;
        ctx.sent = sent;
        // What the server in front asked to be told, or in dev `Server-Timing`: nothing made otherwise.
        let observed =
            crate::timing::Observed::new(ctx.platform.observe(), inner.dev(), || ctx.platform.now_ms()).map(Arc::new);
        let clock = observed.as_ref().map(|_| ctx.platform.clone());
        ctx.observed = observed.clone();
        // The locale, before hooks (they see `ctx.locale`); routes match the path without its prefix.
        if let Some(i18n) = &inner.i18n {
            let country = i18n.options.countries.as_ref().and_then(|_| ctx.platform.country());
            let mut loc = crate::i18n::resolve_with_country(
                &i18n.options,
                &ctx.url,
                crate::i18n::LocaleRequest::of(&ctx.headers),
                country.as_deref(),
            );
            if !matches!(method, Method::GET | Method::HEAD) {
                loc = loc.answered_here(&i18n.options);
            }
            ctx.locale.clone_from(&loc.locale);
            ctx.resolution = Some(Arc::new(loc));
        }
        ctx.services = inner.services.get_or_init(|| crate::near::Near::new(inner.services())).get().clone();
        let answered_by = ctx.answered_by.clone();
        let own = ctx.own.clone();
        // `ctx.session`: read before hooks, so they and every loader see it; written once the answer is ready.
        // A store that fails fails the request: `Err`, answered with an error in place of the route.
        let store = inner.session_store.as_deref();
        let session = match inner.options.session.as_ref().filter(|_| cfg!(feature = "sessions")) {
            Some(o) => match crate::session::config(o, inner.dev(), &*ctx.platform) {
                Ok(mut cfg) => {
                    cfg.stored = store.is_some();
                    let now = (ctx.platform.now_ms() / 1000.0).floor() as i64;
                    let raw = ctx.sent_cookie(&cfg.cookie);
                    crate::session::load_owned(raw.as_deref(), &cfg, store, now, ctx.owners()).await.map(|state| {
                        let state = Arc::new(std::sync::Mutex::new(state));
                        ctx.session = Some(state.clone());
                        Some((cfg, state))
                    })
                }
                Err(message) => {
                    ctx.session_error = Some(message.into());
                    Ok(None)
                }
            },
            None => Ok(None),
        };
        let (session, unread) = match session {
            Ok(session) => (session, None),
            Err(e) => {
                ctx.session_error = Some(crate::session::UNREAD.into());
                (None, Some(e))
            }
        };
        // `session` stores read and save themselves in the session loaded above.
        if ctx.session.is_some() {
            ctx.stores = Arc::new(crate::store::Stores::with_session(ctx.session.clone()));
        }
        let stores = ctx.stores.clone();
        let now_ms = ctx.platform.now_ms();
        // Without rules from the build (an app made by hand), no headers: security headers are sent only when asked for.
        let rules = inner.options.headers.as_deref().unwrap_or(&[]);
        // `security.cspNonce`: a nonce per request, in the policy and on Fyrqo's scripts.
        let nonce = crate::builtins::nonce_for(rules);
        ctx.nonce = nonce.clone();
        if inner.hooks.is_some() {
            inner.look_ahead(&mut ctx);
        }
        let ctx = Arc::new(ctx);
        let path = ctx.path().to_owned();
        let session = session.map(|(cfg, state)| (cfg, state, ctx.clone()));
        let mut answer = match (slash, unread) {
            (Some(to), _) => redirect(&to, 308),
            (None, Some(e)) => inner.failed(e, &ctx).await,
            (None, None) => inner.handle(ctx).await,
        };
        let mut other_session = false;
        // An answer with the session's cookie, or for the client router, is this visitor's alone: no rule lets a cache
        // keep it.
        let mut personal = false;
        let mut own = own.load(std::sync::atomic::Ordering::Relaxed);
        if let Some((cfg, state, ctx)) = session {
            {
                let state = crate::cache::locked(&state);
                other_session = state.other;
                own |= state.used && !state.is_new;
            }
            // Before the session is written: `session` stores that changed save into it.
            stores.save_sessions();
            let now = (now_ms / 1000.0).floor() as i64;
            match crate::session::save_owned(&state, &cfg, store, now, ctx.owners()).await {
                Ok(Some(line)) => {
                    if let Ok(v) = http::HeaderValue::from_str(&line) {
                        personal = true;
                        crate::headers::kept_by_nobody(answer.headers_mut());
                        answer.headers_mut().append(header::SET_COOKIE, v);
                    }
                }
                Ok(None) => {}
                // Not the answer the route gave: it may say "signed out" of a session the store still holds.
                Err(e) => {
                    if let Ok(mut headers) = ctx.out_headers.lock() {
                        headers.clear();
                    }
                    answer = inner.failed(e, &ctx).await;
                }
            }
        }
        crate::headers::own_answer(&method, &mut answer, own);
        let mut response = inner.finish(&method, &req_headers, answer);
        if nav_origin.is_some() || other_session {
            let origin = nav_origin.unwrap_or_default();
            personal |=
                crate::response::navigation_redirect(&method, &req_headers, &origin, other_session, &mut response);
        }
        // `security` and `headers` from the config; without them (an app made by hand), the default security headers.
        let defaulted =
            response.extensions().get::<crate::headers::Defaulted>().map(|d| d.0.clone()).unwrap_or_default();
        // The route's rules: its headers after the config's, its CDN tags, its CORS (else the path's).
        let answered = answered_by.get();
        let own = answered.map(|a| &*a.rules);
        if let Some(cdn) = inner.cdn.as_deref().filter(|_| method == Method::GET || method == Method::HEAD) {
            response = ruled::with_cdn_tags(response, cdn, own);
        }
        let rules = ruled::route_header_rules(rules, own);
        let paths = RequestPath { asked: &path, versioned: answered.and_then(|a| a.versioned.as_deref()) };
        crate::headers::apply_header_rules(response.headers_mut(), paths, &rules, &defaulted);
        if personal {
            crate::headers::kept_by_nobody(response.headers_mut());
        }
        if inner.pages_ahead {
            crate::response::clear_pages_ahead(&method, &mut response);
        }
        if let Some(i) = &inner.i18n {
            crate::i18n::finish_page(&i.options, &mut response);
        }
        if let Some(n) = &nonce {
            crate::builtins::apply_nonce(response.headers_mut(), n);
        }
        // `security.report`: the page compared with the inventory, after this answer.
        #[cfg(feature = "security-headers")]
        if let Some(m) = &inner.monitor {
            response = crate::inventory::watch(m, &path, response, host);
        }
        let made;
        let own = match own {
            Some(own) => own,
            None => {
                let mode = crate::paths::slash_mode(inner.options.trailing_slash);
                let canonical = crate::paths::canonical_path(&path, mode);
                made = inner.rules_at(None, true, "", canonical.as_str().into());
                &made
            }
        };
        let mut response = match own.cors.as_ref().and_then(crate::spec::Toggle::on) {
            Some(c) => with_cors(&req_headers, response, c),
            None => response,
        };
        if let (Some(o), Some(clock)) = (&observed, &clock)
            && response.status() != StatusCode::SWITCHING_PROTOCOLS
        {
            o.write(response.headers_mut(), || clock.now_ms());
        }
        response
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

    /// What each request has of the app.
    fn services(&self) -> crate::ctx::Services {
        let none = crate::ctx::Services::default();
        crate::ctx::Services {
            cdn: self.cdn.clone(),
            store: Some(self.store.clone()),
            regenerating: Some(self.regenerating.clone()),
            cache_index: Some(self.index.clone()),
            kv: Some(self.kv.clone()),
            db: self.db.clone(),
            files: self.files.clone(),
            named: self.named.clone(),
            jobs: self.jobs.clone(),
            channels: self.channels.clone(),
            audit_sink: self.audit.clone(),
            on_error: self.on_error.clone(),
            defer_max: self
                .options
                .defer_max_tasks
                .map_or(none.defer_max, |max| usize::try_from(max).unwrap_or(usize::MAX)),
        }
    }

    /// The answer to a request that failed outside its route: in the hook, or with its session.
    async fn failed(self: &Arc<Self>, e: Error, ctx: &Ctx) -> Response {
        self.from_thrown(e, &ctx.routed(Params::new(), None), None).await
    }

    /// Logs an unexpected error and tells `handleError` (in the background), which can't change the answer.
    fn report(&self, message: &str, ctx: &Arc<Ctx>, place: &'static str, status: u16, label: &str) {
        report_error(self.on_error.as_ref(), message, ctx, place, status, label);
    }

    /// Whether this deployment serves `path`: the build's lists (`backend.routes`), narrowed by the deployment's.
    fn served_with(&self, path: &str, env: &dyn Fn(&str) -> Option<String>) -> bool {
        let deployed = crate::paths::deployed(env);
        crate::paths::served(self.options.routes.as_ref(), path) && crate::paths::served(deployed.as_ref(), path)
    }

    fn served(&self, path: &str, platform: &dyn Platform) -> bool {
        crate::paths::served(self.options.routes.as_ref(), path)
            && crate::paths::served(platform.deployed_routes().as_deref(), path)
    }

    /// Whether a page is served at all: when the lists leave none, every error is JSON.
    #[cfg(feature = "renderer")]
    fn pages_served(&self, platform: &dyn Platform) -> bool {
        let deployed = platform.deployed_routes();
        if self.options.routes.is_none() && deployed.is_none() {
            return true;
        }
        self.matcher.any_selected(&[self.options.routes.as_ref(), deployed.as_deref()], |r| r.page.is_some())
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
            && !header_str(r.headers(), header::CACHE_CONTROL).is_some_and(|c| c.contains("no-store"));
        if tagged
            && let Body::Full(bytes) = r.body()
            && let Some(tag_value) = crate::builtins::etag_of(bytes)
        {
            set_header(r.headers_mut(), "etag", &tag_value);
            if none_match(header_str(req, header::IF_NONE_MATCH), &tag_value) {
                r.headers_mut().remove(header::CONTENT_LENGTH);
                *r.status_mut() = StatusCode::NOT_MODIFIED;
                *r.body_mut() = Body::Empty;
            }
        }
        if *method == Method::HEAD && !r.body().is_empty() {
            *r.body_mut() = Body::Empty;
        }
        r
    }

    async fn handle(self: &Arc<Self>, ctx: Arc<Ctx>) -> Response {
        let Some(hook) = self.hooks.clone() else { return self.run(ctx).await };
        let sent = Arc::default();
        let (given, next) = (ctx.clone(), Next { app: self.clone(), sent: Arc::clone(&sent) });
        let mut own = match unless_panic("the `handle` hook", async move { hook(given, next).await }).await {
            Ok(r) => r,
            // `ctx.route` said which route would answer: none did.
            Err(e) => self.failed(e, &ctx).await,
        };
        if own.headers().get(header::LOCATION) != crate::cache::locked(&sent).as_ref() {
            self.redirect_in_locale(&ctx, &mut own, true);
        }
        own
    }

    /// With `i18n`, a redirect within the app leads to the page in the request's locale. One of the hook that would
    /// lead to the page asked for stays as it is (`redirectTo` in TypeScript says why).
    fn redirect_in_locale(&self, ctx: &Ctx, r: &mut Response, of_hook: bool) {
        let Some(i18n) = self.i18n.as_ref().filter(|_| r.status().is_redirection()) else { return };
        let Some(location) = header_str(r.headers(), "location").filter(|l| l.starts_with('/')) else { return };
        let to = crate::i18n::localize_href(&i18n.options, location, &ctx.locale, &ctx.locale, &ctx.url.protocol);
        let mode = crate::paths::slash_mode(self.options.trailing_slash);
        let path = |address: &str| {
            let path = address.split(['?', '#']).next().unwrap_or_default();
            crate::paths::readable(&crate::paths::canonical_path(path, mode)).into_owned()
        };
        if of_hook && matches!(ctx.method, Method::GET | Method::HEAD) && path(&to) == path(&ctx.url.pathname) {
            return;
        }
        set_header(r.headers_mut(), "location", &to);
    }

    /// Routes the request; with `i18n`, redirects stay in the request's locale and pages whose
    /// locale was detected say what it depended on (`Vary`).
    async fn run(self: &Arc<Self>, ctx: Arc<Ctx>) -> Response {
        // Handed on where nothing here needs it afterwards: `dispatch` can go on with it instead of a copy.
        if ctx.resolution.is_none() {
            return self.dispatch(ctx).await;
        }
        let mut r = self.dispatch(ctx.clone()).await;
        let Some(loc) = &ctx.resolution else { return r };
        self.redirect_in_locale(&ctx, &mut r, false);
        if header_str(r.headers(), "content-type").is_some_and(|c| c.starts_with("text/html")) {
            for v in &loc.vary {
                r.headers_mut().append(header::VARY, HeaderValue::from_static(v));
            }
        }
        r
    }

    async fn dispatch(self: &Arc<Self>, base: Arc<Ctx>) -> Response {
        if let Some((name, channel)) = self.channel_at(&base.url.pathname, &*base.platform) {
            let ctx = base.routed(Params::new(), Some(routing::channel_id(&name)));
            let answer = Box::pin(self.open_channel(&ctx, &name, &channel)).await;
            hand_back(&ctx, &base);
            return answer;
        }
        if let Some(b) = self.builtin_at(&base.method, &base.url.pathname) {
            let mut r = Response::new(Body::from(b.body.clone()));
            set_header(r.headers_mut(), "content-type", &b.r#type);
            set_header(r.headers_mut(), "cache-control", crate::defaults::CACHE_BUILTIN);
            return with_headers(r, &Self::out_headers(&base));
        }
        let Found { route, params, versioned } = match self.find_route(&base) {
            Ok(Some(found)) => found,
            Ok(None) => return self.answer_elsewhere(crate::not_found(), &base).await,
            Err(_) => return self.answer_elsewhere(crate::error(400, "Malformed URL"), &base).await,
        };
        if let Some(o) = &base.observed {
            let _ = o.route.set(route.pattern.clone());
        }
        // `handle` goes on with its own. Without one nothing else has the request, and no copy is made of it.
        let before = self.hooks.is_some().then(|| base.clone());
        let ctx = base.into_routed(params, Some(route.ruled.id(&route.pattern)));
        // `timeout`: past it, the 504 error page; the route's work is dropped, and only a render for the cache goes on.
        // An endpoint picked by its version header has the rules of that version's route, and its 504 still gets the
        // operation's headers below.
        let rules = self.answer_by(&route, &ctx, versioned);
        // A page and an endpoint at one URL: `Accept` picks the answer, an error too, so caches must key on it.
        let read = ctx.method == Method::GET || ctx.method == Method::HEAD;
        let negotiated = read && route.page.is_some() && answers(&route, "GET");
        let keyed = |r: Response| if negotiated { vary_on(r, "Accept") } else { r };
        let failed = async |e: Error| keyed(self.from_thrown(e, &ctx, Some(&route)).await);
        // A panic of the app's code gets the error page, and `handleError` hears of it, as of what TypeScript throws.
        let served = {
            let serving = std::pin::pin!(unless_panic("the route", self.serve_route(&route, &ctx)));
            self.within_timeout(rules, &ctx, serving).await
        };
        let response = match served {
            Ok(r) => keyed(r),
            Err(e) => failed(e).await,
        };
        let response = self.endpoint_answer(&route, &ctx, response);
        // `after` hooks, on any answer (error pages too): the route's, the layouts' innermost first, the global ones.
        let own = Leaf::of(&route, wants_page(&route, &ctx)).after;
        let after: Vec<&AfterFn> =
            self.after.iter().chain(route.layouts.iter().flat_map(|l| l.after.iter())).chain(own).collect();
        let mut response = if after.is_empty() {
            response
        } else {
            let run = async {
                let mut r = response;
                for hook in after.into_iter().rev() {
                    r = hook(ctx.clone(), r).await?;
                }
                Ok(r)
            };
            match ctx.timed(Phase::Hooks, unless_panic("an `after` hook", run)).await {
                Ok(r) => r,
                Err(e) => failed(e).await,
            }
        };
        // The plugins' `after` hooks (RFC 0031), outside the app's: those that entered, last first.
        if !self.plugins.is_empty() {
            let leaving = self.leave_plugins(&route, &ctx, response);
            response = match unless_panic("a plugin's `after` hook", leaving).await {
                Ok(r) => r,
                Err(e) => failed(e).await,
            };
        }
        if let Some(i) = &self.i18n
            && wants_page(&route, &ctx)
        {
            crate::i18n::mark_page(&i.options, &ctx, &mut response);
        }
        // `security.report`: which route's inventory the page is compared with, on whatever response the hooks gave.
        #[cfg(feature = "security-headers")]
        if self.monitor.is_some() {
            response.extensions_mut().insert(crate::inventory::Routed(Arc::from(route.pattern.as_str())));
        }
        if let Some(before) = &before {
            hand_back(&ctx, before);
        }
        response
    }

    /// Opens a connection to a realtime channel, after the origin check and the hooks.
    async fn open_channel(
        self: &Arc<Self>,
        ctx: &Arc<Ctx>,
        name: &str,
        channel: &Arc<crate::realtime::Channel>,
    ) -> Response {
        // The pages of the origins it trusts read its answers, whatever its path's CORS says.
        let _ = ctx.answered_by.set(ruled::AnsweredBy { rules: self.channel_rules.clone(), versioned: None });
        // Browsers send cookies with cross-site WebSockets and EventSources: refuse those.
        if cross_site(ctx, &self.trusted) {
            return text("Cross-site channel connection", 403);
        }
        // Opening a connection runs the hooks a route would: the global `before`, then the channel's own. An
        // SSE session's frames (POST) belong to a connection they let through.
        if ctx.method == Method::GET {
            let hooks: Vec<BeforeFn> = self.before.iter().chain(channel.before.iter()).cloned().collect();
            if !hooks.is_empty() {
                let run = unless_panic("a `before` hook", run_befores(&hooks, ctx));
                match ctx.timed(Phase::Hooks, run).await {
                    Ok(None) => {}
                    Ok(Some(r)) => return with_headers(r, &Self::out_headers(ctx)),
                    Err(e) => return self.from_thrown(e, ctx, None).await,
                }
            }
        }
        // Whom the channel's limits count, also where another place holds the connection. Only the one who opens it is
        // asked for: its messages count as that visitor's.
        if ctx.method == Method::GET
            && let Some(visitor) = channel.visitor(ctx)
            && let Ok(mut all) = ctx.extensions.lock()
        {
            all.insert(visitor);
        }
        if let Some(forwarded) = ctx.platform.forward_channel(name, ctx) {
            return forwarded.await;
        }
        let can_upgrade = ctx.platform.can_upgrade();
        let options = self.options.realtime.as_ref();
        crate::realtime::serve_app(channel, ctx, options, can_upgrade, self.on_error.as_ref()).await
    }

    /// The plugins (RFC 0031) for a routed request, just before the app's hooks and the guards: `derive` and `before`
    /// in order. What answers on the request's headers alone (429, 401, the CSRF 403, 413) comes first, so a refused
    /// request runs nothing of theirs. The answer of a `before` that answered has the headers the hooks set.
    async fn enter_plugins(&self, rules: &crate::spec::RouteRules, ctx: &Arc<Ctx>) -> Result<crate::plugin::Entered> {
        if self.plugins.is_empty() {
            return Ok(crate::plugin::Entered::default());
        }
        let values = crate::plugin::rule_values(&self.plugins, rules);
        let mut entered = crate::plugin::enter(&self.plugins, &values, ctx).await?;
        entered.answer = entered.answer.map(|r| with_headers(r, &Self::out_headers(ctx)));
        Ok(entered)
    }

    /// The `after` hooks of the plugins that entered this request, last first; a throw answers with the error page.
    async fn leave_plugins(&self, route: &Route, ctx: &Arc<Ctx>, response: Response) -> Result<Response> {
        let entered = ctx.plugins_entered.lock().map(|mut e| std::mem::take(&mut *e)).unwrap_or_default();
        if entered.is_empty() {
            return Ok(response);
        }
        let values = crate::plugin::rule_values(&self.plugins, self.rules_of(route, ctx));
        crate::plugin::leave(&self.plugins, &values, ctx, &entered, response).await
    }

    /// An endpoint's answer, whatever gave it (the handler, a hook, a guard, an error): its operation's
    /// `Deprecation` and `Sunset` where it set none, and `Vary` on the version header when `api.version` picks
    /// endpoints by it. A page's answer gets neither.
    fn endpoint_answer(&self, route: &Route, ctx: &Ctx, mut r: Response) -> Response {
        if route.endpoint.is_none() || wants_page(route, ctx) {
            return r;
        }
        if let Some(op) = self.operation(route, ctx).and_then(|(_, op)| op) {
            for (name, value) in [
                (header::HeaderName::from_static("deprecation"), &op.deprecation),
                (header::HeaderName::from_static("sunset"), &op.sunset),
            ] {
                if let Some(v) = value
                    && !r.headers().contains_key(&name)
                    && let Ok(v) = HeaderValue::from_str(v)
                {
                    r.headers_mut().insert(name, v);
                }
            }
        }
        match self.options.api.as_ref().and_then(|a| a.version.as_ref()) {
            Some(rule) => vary_on(r, &rule.header),
            None => r,
        }
    }

    /// The endpoint's method for this request (`HEAD` is `GET`'s), and its `operations.json` entry; `None` when the
    /// endpoint has no handler for it.
    fn operation<'a>(&'a self, route: &Route, ctx: &'a Ctx) -> Option<(&'a str, Option<&'a crate::schema::Operation>)> {
        let method = asked_method(ctx);
        if !route.endpoint.as_ref()?.handlers.contains_key(method) {
            return None;
        }
        let op = self.operations.get(method, route);
        Some((method, op.map(|v| &v.op)))
    }

    /// The credentials an endpoint's method names, whoever checks them (`security`, else `api.defaultSecurity`); `None`
    /// when it names none.
    fn credentials<'a>(&'a self, route: &Route, ctx: &'a Ctx) -> Option<&'a [String]> {
        let (_, op) = self.operation(route, ctx)?;
        let by_app = || self.options.api.as_ref().and_then(|a| a.default_security.as_ref());
        op.and_then(|o| o.security.as_ref()).or_else(by_app).map(Vec::as_slice).filter(|names| !names.is_empty())
    }

    /// The 401 of an endpoint method when the request has none of the credentials it `names`: an RFC 9457 problem with
    /// the `WWW-Authenticate` challenges of their schemes.
    fn unauthorized(&self, names: &[String], route: &Route, ctx: &Ctx) -> Option<Response> {
        let api = self.options.api.as_ref();
        // `api.securityCheck: 'document'`: the schemes are the document's and the client's, and the app checks alone.
        let document = match api.and_then(|a| a.security_check) {
            Some(check) => check == crate::spec::ApiOptionsSecurityCheck::Document,
            None => d::API_SECURITY_CHECK == "document",
        };
        if document {
            return None;
        }
        let challenge =
            crate::api_rules::missing_credential(names, api.and_then(|a| a.security.as_ref()), &CtxCredentials(ctx))?;
        ctx.audit("security.missing", Value::object([("route", Value::str(route.id.as_str()))]));
        let mut r = crate::schema::typed_problem(
            crate::api_rules::MISSING_CREDENTIAL_TYPE,
            401,
            crate::http_rules::status_title(401),
            Some(crate::api_rules::MISSING_CREDENTIAL),
            None,
        );
        if !challenge.is_empty() {
            set_header(r.headers_mut(), "www-authenticate", &challenge);
        }
        Some(r)
    }

    /// The answer for a page that is at another URL in the request's locale (a redirect), or that the locale does not
    /// have: then the 404 of an address without a route.
    async fn locale_response(self: &Arc<Self>, ctx: &Arc<Ctx>) -> Option<Response> {
        let loc = ctx.resolution.as_ref()?;
        if loc.not_found
            && self.i18n.as_ref().is_some_and(|i| {
                i.options.pages.is_some()
                    && (loc.path != ctx.url.pathname || !i.options.routing.as_str().starts_with("prefix"))
            })
        {
            return Some(self.answer_elsewhere(crate::not_found(), ctx).await);
        }
        loc.redirect.as_ref().map(|to| {
            let mut response = crate::response::redirect(to, loc.status.unwrap_or(302));
            set_header(response.headers_mut(), "cache-control", "no-store");
            for v in &loc.vary {
                response.headers_mut().append(header::VARY, HeaderValue::from_static(v));
            }
            response
        })
    }

    async fn serve_route(self: &Arc<Self>, route: &Arc<Route>, ctx: &Arc<Ctx>) -> Result<Response> {
        if let Some(r) = self.parse_search(route, ctx) {
            return Ok(r);
        }
        let wants_page = wants_page(route, ctx);
        if wants_page && let Some(response) = self.locale_response(ctx).await {
            return Ok(response);
        }
        if route.endpoint.is_none() && ctx.method != Method::GET && ctx.method != Method::HEAD {
            let action = route.page.as_ref().is_some_and(|p| p.action.is_some());
            if !action || ctx.method != Method::POST {
                let allow = if action { "GET, HEAD, POST" } else { "GET, HEAD" };
                return Err(ctx.refusal(405, "Method Not Allowed", &[("allow", allow)]));
            }
        }
        let Leaf { guard, idempotent, before, .. } = Leaf::of(route, wants_page);
        let rules = self.rules_of(route, ctx);
        // `export const idempotent`: a repeated `Idempotency-Key` gets the first answer.
        let scope = || {
            let who = ctx.known_session_id().or_else(|| ctx.platform.client_address()).unwrap_or_default();
            format!("{}:{who}", route.id)
        };
        // Rate limits first: a refused request runs nothing of the app.
        if let Some(limited) = self.rate_limited(&self.limits_of(ctx, rules), &route.id, ctx).await? {
            if let Ok(mut h) = ctx.out_headers.lock() {
                crate::builtins::append(&mut h, &limited);
            }
            let wait = limited.retry_after.unwrap_or(1).to_string();
            return Err(ctx.refusal(429, "Too Many Requests", &[("retry-after", &wait)]));
        }
        // A missing credential is a 401 before the guards and hooks that would verify it, and before `bodyLimit`:
        // both read headers only, and a client that may not call the operation learns nothing of its limits (as
        // Fastify, whose auth runs in `onRequest`, before the body is parsed and its limit checked).
        let credentials = if wants_page { None } else { self.credentials(route, ctx) };
        if let Some(r) = credentials.and_then(|names| self.unauthorized(names, route, ctx)) {
            return Ok(with_headers(r, &Self::out_headers(ctx)));
        }
        // A form posted to an endpoint from another site (CSRF; JSON can't be sent cross-site without CORS) next: it
        // carries the visitor's cookies, so it passes the 401 when the scheme is a cookie. Like the 401 it reads
        // headers only, so it is refused before its body is read and before any guard or hook of the app runs.
        if !wants_page
            && route.endpoint.is_some()
            && is_form(&ctx.method, &ctx.headers)
            && refused_post(&self.options, ctx, &self.trusted)
        {
            ctx.audit("csrf.refused", Value::object([("path", Value::str(ctx.url.pathname.as_str()))]));
            return Err(ctx.refusal(403, "Cross-site form submission", &[]));
        }
        if Self::over_body_limit(rules, ctx) {
            return Err(ctx.too_large());
        }
        let entered = self.enter_plugins(rules, ctx).await?;
        if let Some(r) = entered.answer {
            return Ok(r);
        }
        let checks = checks_of(&self.before, &route.layouts, guard, before);
        if checks.iter().any(|check| matches!(check, Check::Guard(_))) {
            ctx.guarded();
        }
        ctx.access.enter();
        if let Some(r) = self.ask(route, &checks, ctx).await? {
            return Ok(with_headers(r, &Self::out_headers(ctx)));
        }
        // What may refuse a request comes before the cache, and a cache in front of the app asks none of it.
        let gated = entered.asked || credentials.is_some() || !checks.is_empty();
        if let Some(endpoint) = route.endpoint.as_ref().filter(|_| !wants_page) {
            let method = asked_method(ctx);
            if endpoint.handlers.contains_key(method) {
                // An endpoint `api.version` picked is answered for this request alone: the cache keys on the URL.
                let by_url = ctx.paths().versioned.is_none();
                if by_url && let Some(cached) = self.cached_route(route, ctx, rules, true, gated) {
                    return Box::pin(self.from_cache(cached)).await;
                }
                // Headers the hooks set (a rotated session cookie…) go on the endpoint's answer too.
                let r = match (idempotent, &ctx.kv) {
                    (Some(ttl), Some(kv)) => {
                        let run = || self.call_endpoint(route, ctx, method);
                        Box::pin(self.replay.once(ctx, kv.as_ref(), &scope(), ttl, run)).await?
                    }
                    _ => self.call_endpoint(route, ctx, method).await?,
                };
                return Ok(with_headers(self.watched(r, ctx), &Self::out_headers(ctx)));
            }
            // A page beside it answers what the endpoint does not.
            let by_page =
                |m: &str| route.page.as_ref().is_some_and(|p| m == "GET" || (m == "POST" && p.action.is_some()));
            let answered = |m: &&str| endpoint.handlers.contains_key(*m) || by_page(m);
            let allow: Vec<&str> = ENDPOINT_METHODS.iter().copied().filter(answered).collect();
            return Err(ctx.refusal(405, "Method Not Allowed", &[("allow", &allow.join(", "))]));
        }
        if route.page.is_some() {
            if let Some(cached) = self.cached_route(route, ctx, rules, false, gated) {
                return Box::pin(self.from_cache(cached)).await;
            }
            if let (Some(ttl), Some(kv)) = (idempotent, &ctx.kv) {
                let run = || self.render_page(route, ctx, HeaderMap::new());
                return Box::pin(self.replay.once(ctx, kv.as_ref(), &scope(), ttl, run)).await;
            }
            return self.render_page(route, ctx, HeaderMap::new()).await;
        }
        Err(ctx.refusal(405, "Method Not Allowed", &[]))
    }

    /// The route's `search` schema (the page's, else the endpoint's), from operations.json: sets `ctx.search`, or
    /// the 400 of a search that does not match it.
    fn parse_search(&self, route: &Route, ctx: &Arc<Ctx>) -> Option<Response> {
        let op = self.operations.get("SEARCH", route)?;
        let strict = matches!(self.options.invalid_search, Some(crate::spec::AppOptionsInvalidSearch::Status400));
        match crate::schema::search_with(&op.op, ctx, strict, op.program.query) {
            Ok(v) => {
                let _ = ctx.search.set(v);
                None
            }
            Err(issues) => Some(with_headers(crate::schema::invalid(&issues), &Self::out_headers(ctx))),
        }
    }

    /// What the route asks, in order: the first check that refuses, or answers itself, ends it.
    async fn ask(&self, route: &Route, checks: &[Check], ctx: &Arc<Ctx>) -> Result<Option<Response>> {
        for check in checks {
            ctx.access.ask();
            let answer = match check {
                Check::Guard(guard) => ctx.timed(Phase::Guard, Self::ask_guard(guard, route, ctx)).await?,
                Check::Before(hook) => {
                    let asking = async { before_result(hook(ctx.clone()).await?, ctx).await };
                    ctx.timed(Phase::Hooks, asking).await?
                }
            };
            if answer.is_some() {
                return Ok(answer);
            }
            ctx.access.pass();
        }
        Ok(None)
    }

    /// `false` is a 403. An answer counts the same returned or thrown: an error renders the error page.
    async fn ask_guard(guard: &LoadFn, route: &Route, ctx: &Arc<Ctx>) -> Result<Option<Response>> {
        let refusal = match async { decision(guard(ctx.clone()).await?).await }.await {
            Ok(Value::Bool(false)) => crate::error(403, "Forbidden"),
            Ok(_) => return Ok(None),
            Err(e) => e,
        };
        if let Some(status) = refusal.status() {
            ctx.audit(
                "guard.denied",
                Value::object([("route", Value::str(route.id.as_str())), ("status", Value::from(status))]),
            );
        }
        match refusal {
            Error::Response(r) => Ok(Some(r)),
            e => Err(e),
        }
    }

    /// `response`, whose stream tells `handleError` when it breaks half-way: its status has gone out by then, and the
    /// server closes the connection without a word to the app.
    fn watched(self: &Arc<Self>, response: Response, ctx: &Arc<Ctx>) -> Response {
        let (app, ctx, status) = (self.clone(), ctx.clone(), response.status().as_u16());
        let told = move |e: &crate::body::BoxError| {
            app.report(&e.to_string(), &ctx, "stream", status, "an answer broke off half-way");
        };
        response.map(|body| body.through(|chunks| chunks.inspect_err(told)))
    }

    /// An endpoint's handler for `method`, after its `route()` input is validated; with its `cache` when the
    /// handler set no `Cache-Control`.
    async fn call_endpoint(self: &Arc<Self>, route: &Route, ctx: &Arc<Ctx>, method: &str) -> Result<Response> {
        let endpoint = route.endpoint.as_ref().ok_or_else(crate::not_found)?;
        let f = endpoint.handlers.get(method).ok_or_else(crate::not_found)?;
        let op = self.operations.get(method, route);
        let codecs = self.codecs.as_deref();
        if let Some(c) = &self.codecs {
            let _ = ctx.codecs.set(c.clone());
        }
        if let Some(op) = op {
            let (input, issues, _) = crate::schema::read_input_coded(&op.op, ctx, codecs, &op.program).await?;
            if !issues.is_empty() {
                return Ok(with_headers(crate::schema::invalid(&issues), &Self::out_headers(ctx)));
            }
            let _ = ctx.input.set(input);
        }
        let mut r = ctx.timed(Phase::Handler, f(ctx.clone())).await?;
        // Data rather than a `Response` (`codecs`): written by `Accept`.
        if let Some(codecs) = codecs {
            r = crate::codec::answer(codecs, ctx.header("accept"), r)?;
        }
        // One the handler or a hook set through `ctx` counts as well.
        if let Some(cache) = &self.rules_of(route, ctx).cache
            && !r.headers().contains_key(header::CACHE_CONTROL)
            && !ctx.out_headers.lock().is_ok_and(|h| h.contains_key(header::CACHE_CONTROL))
        {
            set_header(r.headers_mut(), "cache-control", cache);
        }
        // Response validation: `operations.json` has response schemas only when the build checks responses.
        if let Some(op) = op.filter(|o| o.op.responses.is_some())
            && ctx.method != Method::HEAD
        {
            let operation = format!("{method} {}", route.pattern);
            r = crate::schema::response_with(&op.op, &operation, r, &op.program).await;
        }
        Ok(r)
    }

    fn out_headers(ctx: &Ctx) -> HeaderMap {
        ctx.out_headers.lock().map(|h| h.clone()).unwrap_or_default()
    }

    /// Whether response headers say the answer is one visitor's: it sets a cookie, or is `private` or `no-store`.
    fn personal(headers: &HeaderMap) -> bool {
        headers.contains_key(header::SET_COOKIE)
            || crate::cache::not_shared(headers.get(header::CACHE_CONTROL).and_then(|v| v.to_str().ok()))
    }

    #[cfg(feature = "renderer")]
    async fn render_page(self: &Arc<Self>, route: &Arc<Route>, ctx: &Arc<Ctx>, _h: HeaderMap) -> Result<Response> {
        let page = route.page.as_ref().ok_or_else(crate::not_found)?;
        let mut form = Value::Undefined;
        let mut status = 200;
        if ctx.method != Method::GET && ctx.method != Method::HEAD {
            let Some(action) = &page.action else {
                return Err(ctx.refusal(405, "Method Not Allowed", &[("allow", "GET, HEAD")]));
            };
            if refused_post(&self.options, ctx, &self.trusted) {
                ctx.audit("csrf.refused", Value::object([("path", Value::str(ctx.url.pathname.as_str()))]));
                return Err(ctx.refusal(403, "Cross-site form submission", &[]));
            }
            // An action that implements a contract (`ACTION <pattern>` in operations.json) validates the post:
            // invalid input renders the page again, with the values and field errors as `form`, and a 400.
            form = match self.operations.get("ACTION", route) {
                Some(op) => {
                    let (input, issues, raw) = crate::schema::read_input_coded(&op.op, ctx, None, &op.program).await?;
                    if issues.is_empty() {
                        let _ = ctx.input.set(input);
                        settled_data(action(ctx.clone()).await?).await?
                    } else {
                        status = 400;
                        crate::schema::form_state(&raw, &issues)
                    }
                }
                None => settled_data(action(ctx.clone()).await?).await?,
            };
        }
        let loading = route.loading.clone();
        let p = page.clone();
        let (params, url) = (ctx.params_value(), ctx.url.to_value());
        // `search` only for pages with a schema: page islands serialize their props.
        let search = page.search.then(|| ctx.search());
        let view = move |r: Render, data: Value| -> BoxFuture<'static, Result<Value>> {
            let mut entries = vec![("params", params), ("url", url), ("data", data), ("form", form)];
            if let Some(s) = search {
                entries.push(("search", s));
            }
            // A page that is an island is the page itself, on screen from the start: it comes to life at load.
            entries.push((if p.ssr { "client:load" } else { "client:only" }, Value::Bool(true)));
            let props = Value::object(entries);
            Box::pin(async move {
                if !p.ssr {
                    let (id, name) = p.client.clone().unwrap_or_default();
                    let fb: Option<BoxFuture<'static, Result<Value>>> =
                        loading.map(|l| l(r.clone(), Value::object(Vec::<(String, Value)>::new())));
                    let render = p.render.clone();
                    return r.island(&id, &name, props, move |r2| render(r2, Value::Undefined), fb).await;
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
                status,
                move || match leaf_load {
                    Some(f) => f(ctx2),
                    None => Box::pin(async { Ok(Value::Undefined) }),
                },
                page.load.is_some(),
                view,
            )
            .await?;
        if !response.headers().contains_key(header::CACHE_CONTROL) {
            let cache = self.rules_of(route, ctx).cache.clone();
            // While the page still renders, something may ask for the session after the headers are gone: such a page
            // is the visitor's as soon as they have one.
            let late = matches!(response.body(), Body::Stream(_))
                && ctx.session.as_ref().is_some_and(|s| !crate::cache::locked(s).is_new);
            let default = if late { d::CACHE_GUARDED } else { d::CACHE_PAGE };
            set_header(response.headers_mut(), "cache-control", cache.as_deref().unwrap_or(default));
            // Only the framework's default: a `headers` rule in the config may replace it (`page.cache` too).
            response.extensions_mut().insert(crate::headers::Defaulted(vec!["cache-control"]));
        }
        Ok(response)
    }

    /// Runs layout loaders and the leaf's in parallel, then renders the document. `leaf_loads`: the leaf has a
    /// loader of its own (an error page's data is its props), so that `load` is timed only when a loader ran.
    #[allow(clippy::too_many_arguments)]
    #[cfg(feature = "renderer")]
    async fn render_tree<L, V>(
        self: &Arc<Self>,
        leaf_head: Option<HeadFn>,
        layouts: &[Arc<LayoutModule>],
        ctx: &Arc<Ctx>,
        status: u16,
        load_leaf: L,
        leaf_loads: bool,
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
        // The first that fails answers at once, as `Promise.all` does on TypeScript: nobody waits for the others.
        let load =
            futures_util::future::try_join_all(loads.into_iter().map(|load| async { settled_data(load.await?).await }));
        let loading = race(load, ctx.platform.sleep(timeout));
        let results = if leaf_loads || layouts.iter().any(|l| l.load.is_some()) {
            ctx.timed(Phase::Load, loading).await
        } else {
            loading.await
        };
        let results: Vec<Value> = results.ok_or(Error::Timeout)??;
        ctx.timed(Phase::Render, self.render_document(leaf_head, layouts, ctx, status, view, results, deadline)).await
    }

    /// The document of a page whose loaders have run (`results`: the layouts' data, then the leaf's).
    #[allow(clippy::too_many_arguments)]
    #[cfg(feature = "renderer")]
    async fn render_document<V>(
        self: &Arc<Self>,
        leaf_head: Option<HeadFn>,
        layouts: &[Arc<LayoutModule>],
        ctx: &Arc<Ctx>,
        status: u16,
        view: V,
        results: Vec<Value>,
        deadline: f64,
    ) -> Result<Response>
    where
        V: FnOnce(Render, Value) -> BoxFuture<'static, Result<Value>>,
    {
        let cv = ctx.to_value();
        let mut head = HeadData::default();
        for (i, l) in layouts.iter().enumerate() {
            if let Some(h) = &l.head {
                head.merge(h(&with_data(&cv, &results[i])))?;
            }
        }
        let leaf_data = results.last().cloned().unwrap_or_default();
        if let Some(h) = &leaf_head {
            head.merge(h(&with_data(&cv, &leaf_data)))?;
        }
        let prerender = ctx.header(crate::defaults::PRERENDER_HEADER) == Some("1");
        let (extras, page, prefs) = self.page_extras(ctx, &mut head, prerender, status);
        let render = Render::new(self.manifest.clone(), self.dev(), !prerender)
            .with_props_warn(self.options.islands.as_ref().and_then(|i| i.props_warn))
            .with_image_options(self.image_options.clone())
            .with_page(page, prefs)
            .with_lang(self.options.lang.as_deref())
            .with_stores(ctx.stores());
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
        let mut shell = crate::html::esc(&node);
        let id = format!(":elements:{}", ctx.route_id().unwrap_or(ANY_ROUTE));
        if self.manifest.islands.contains_key(&id) {
            let props = Value::object([("client:load", Value::Bool(true))]);
            let marker = render.island(&id, "Elements", props, |_| async { Ok(Value::Null) }, None).await?;
            shell.push_str(&crate::html::esc(&marker));
        }
        let islands = render.islands();
        let pending = render.take_deferred();
        let headers = Self::out_headers(ctx);
        if pending.is_empty() {
            let nonce = ctx.nonce.as_deref();
            // The stores the render used go to the browser before the loader wakes its islands.
            let tail = if islands.is_empty() {
                std::borrow::Cow::Borrowed("")
            } else {
                let state = render.state_script(true).map_err(|e| Error::Other(e.to_string()))?;
                // The inline module can capture the first click while the router is still downloading.
                let early = outlet && self.manifest.router.is_some();
                let loader = &self.loaders[usize::from(early)];
                std::borrow::Cow::Owned(format!("{state}{}", with_nonce(loader, nonce)))
            };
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
                    nonce,
                    self.route_css(ctx),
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
            self.route_css(ctx),
            {
                let (me, c) = (self.clone(), ctx.clone());
                let f: StreamErrorFn =
                    Arc::new(move |m: String| me.report(&m, &c, "stream", status, "streaming failed"));
                f
            },
        ))
    }

    /// `css.split`: the stylesheet of the route the request matched (an error page under a route links it too).
    #[cfg(feature = "renderer")]
    fn route_css(&self, ctx: &Ctx) -> Option<&RouteCss> {
        ctx.route_id().and_then(|id| self.manifest.route_css.get(id))
    }

    /// What a page adds to the document for its locale and the reader's preferences (`None`:
    /// neither, and the document is what it always was), its head translated.
    #[cfg(feature = "renderer")]
    fn page_extras(
        &self,
        ctx: &Ctx,
        head: &mut HeadData,
        prerender: bool,
        status: u16,
    ) -> (Option<PageExtras>, Option<crate::i18n::Page>, Vec<(String, String)>) {
        // `trailingSlash: 'ignore'`: `/about/` serves the page too, so it names `/about` as the one to index (with
        // `i18n`, its own canonical link does).
        if status < 400
            && self.i18n.is_none()
            && crate::paths::slash_mode(self.options.trailing_slash) == "ignore"
            && !head.links.iter().any(|l| l.iter().any(|(k, v)| k == "rel" && v == "canonical"))
        {
            let origin = if prerender { String::new() } else { ctx.url.origin() };
            let href = format!("{origin}{}{}", ctx.url.pathname, ctx.url.search);
            head.links.push(vec![("rel".into(), "canonical".into()), ("href".into(), href)]);
        }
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
            if status < 400 {
                let prefixed = matches!(
                    o.routing,
                    crate::spec::I18nRouting::Prefix | crate::spec::I18nRouting::PrefixExceptSource
                );
                let path =
                    if prefixed { crate::i18n::split_prefix(o, &ctx.url.pathname).1 } else { ctx.url.pathname.clone() };
                let path = crate::i18n::spelling(o, &path, locale, true);
                let origin = ctx.url.origin();
                let canonical = head.links.iter().any(|l| l.iter().any(|(k, v)| k == "rel" && v == "canonical"));
                x.seo = i18n.seo_tags(
                    &crate::i18n::SeoPage {
                        locale,
                        path: &path,
                        search: &ctx.url.search,
                        origin: (!prerender).then_some(origin.as_str()),
                        protocol: &ctx.url.protocol,
                        slashes: crate::paths::slash_mode(self.options.trailing_slash),
                    },
                    canonical,
                );
            }
            if prerender
                && status == 200
                && let Some(s) = &o.script
            {
                x.scripts = format!("<script>{s}</script>");
                let mode = crate::paths::slash_mode(self.options.trailing_slash);
                x.html.push_str(&crate::i18n::page_mark(&ctx.url.pathname, mode));
            }
            page = Some(crate::i18n::Page {
                i18n: i18n.clone(),
                locale: locale.to_string(),
                protocol: ctx.url.protocol.clone(),
                report: prerender || self.dev(),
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
    #[cfg(feature = "renderer")]
    fn stream_response(
        &self,
        head: &HeadData,
        shell: String,
        islands: &[IslandUse],
        pending: Vec<Region>,
        render: Render,
        status: u16,
        mut headers: HeaderMap,
        platform: Arc<dyn Platform>,
        deadline: f64,
        extras: Option<&PageExtras>,
        path: &str,
        nonce: Option<&str>,
        own: Option<&RouteCss>,
        on_error: StreamErrorFn,
    ) -> Response {
        // The island loader goes out once, after the first HTML that holds an island: a page without one sends no
        // code for them. `async`: islands wake up without waiting for the rest of the stream.
        let mut loader = Some(match with_nonce(&self.loaders[1], nonce) {
            std::borrow::Cow::Borrowed(_) => self.loaders[1].clone(),
            std::borrow::Cow::Owned(script) => Arc::from(script),
        });
        // Stores used so far go with the shell (`id="fyrqo-state"`), those a region uses first with it.
        fn state_chunk(render: &Render, first: bool, on_error: &StreamErrorFn) -> String {
            render.state_script(first).unwrap_or_else(|e| {
                on_error(format!("store state: {e}"));
                String::new()
            })
        }
        let first = format!(
            "{}{shell}{}{}",
            document_start(&self.options, &self.manifest, head, islands, true, extras, path, nonce, own),
            state_chunk(&render, true, &on_error),
            if islands.is_empty() { None } else { loader.take() }.as_deref().unwrap_or("")
        );
        let running: FuturesUnordered<BoxFuture<'static, (u32, Option<String>)>> = FuturesUnordered::new();
        let wrap = move |platform: Arc<dyn Platform>,
                         region: Region,
                         on_error: StreamErrorFn|
              -> BoxFuture<'static, (u32, Option<String>)> {
            Box::pin(async move {
                let id = region.id;
                match region.finish(&*platform, deadline).await {
                    Ok(v) => (id, Some(crate::html::esc(&v))),
                    Err(e) => {
                        on_error(format!("region {id}: {e}"));
                        (id, None)
                    }
                }
            })
        };
        for region in pending {
            running.push(wrap(platform.clone(), region, on_error.clone()));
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
                for region in s.render.take_deferred() {
                    s.running.push(wrap(s.platform.clone(), region, s.on_error.clone()));
                }
                if let Some(h) = html {
                    let fresh = state_chunk(&s.render, false, &s.on_error);
                    let wake = if s.render.islands().is_empty() { None } else { s.loader.take() };
                    return Some((
                        Ok(Bytes::from(format!(
                            "<template data-fq=\"{id}\">{h}</template><fyrqo-swap></fyrqo-swap>{fresh}{}",
                            wake.as_deref().unwrap_or("")
                        ))),
                        s,
                    ));
                }
            }
        });
        set_header(&mut headers, "content-type", "text/html; charset=utf-8");
        set_header(&mut headers, "x-accel-buffering", "no");
        let mut r = http::Response::new(Body::stream(stream));
        *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        *r.headers_mut() = headers;
        r
    }

    /// The error page for a status with the layouts it is drawn in, and the context these get. For a request that was
    /// let in, the route's nearest one. Else the nearest whose layouts would let it in to a page in that folder, with
    /// what such a page would get: one of the route's own folders, or at an address without a route of those it falls
    /// under.
    #[cfg(feature = "renderer")]
    async fn boundary_for(
        &self,
        status: u16,
        ctx: &Arc<Ctx>,
        route: Option<&Route>,
    ) -> (Option<Arc<Boundary>>, Arc<Ctx>) {
        let pick = |e: &Option<Arc<Boundary>>, n: &Option<Arc<Boundary>>| {
            if status == 404 { n.clone().or_else(|| e.clone()) } else { e.clone() }
        };
        let picked = |f: &Fallback| pick(&f.error, &f.not_found);
        let admission = Admission::of(self, status, ctx, route);
        let own = route.and_then(|r| pick(&r.error, &r.not_found));
        if let Some(b) = own.as_ref().filter(|_| admission.admitted)
            && admission.may_show(&b.layouts, None, &mut ctx.clone()).await
        {
            return (own, ctx.clone());
        }
        let folders = match route {
            // A route without an error page has none around it either.
            Some(r) => own.as_ref().map(|_| Folder::of(r, &self.folders)).unwrap_or_default(),
            None => Folder::at(ctx.path(), &self.folders),
        };
        // One copy after the other: the body goes along.
        let mut at = ctx.clone();
        for (page, home) in pages_of(own.as_ref(), &folders, picked) {
            at = at_home(&at, ctx, home);
            if admission.may_show(&page.layouts, home, &mut at).await {
                let params = at.params.clone();
                return (Some(page), drawn_with(ctx, &at, params));
            }
        }
        // None of them lets the request in: the page at the root, on its own.
        let page = match root_of(&folders, picked) {
            Some(b) => Some(b.page.clone()),
            None => self.not_found.clone().filter(|_| status == 404),
        };
        let alone = page.map(|page| Arc::new(Boundary { page, layouts: Vec::new() }));
        (alone, drawn_with(ctx, &at, ctx.params.clone()))
    }

    #[cfg(feature = "renderer")]
    async fn render_error(
        self: &Arc<Self>,
        status: u16,
        message: &str,
        ctx: &Arc<Ctx>,
        route: Option<&Route>,
        stack: Option<String>,
    ) -> Response {
        let (boundary, at) = self.boundary_for(status, ctx, route).await;
        let Some(boundary) = boundary else {
            return plain_error(status, message, Self::out_headers(&at));
        };
        let mut props = vec![
            ("status", Value::from(status)),
            ("message", Value::str(message)),
            ("params", if route.is_some() { ctx } else { &at }.params_value()),
            ("url", ctx.url.to_value()),
            ("requestId", Value::str(ctx.request_id())),
        ];
        if let Some(s) = stack {
            props.push(("stack", Value::str(s)));
        }
        let data = Value::object(props.clone());
        // An error page that is an island comes to life at load, as a page does.
        props.push(("client:load", Value::Bool(true)));
        let props = Value::object(props);
        for layouts in [boundary.layouts.clone(), Vec::new()] {
            let page = boundary.page.clone();
            let p1 = data.clone();
            let p2 = props.clone();
            let empty = layouts.is_empty();
            match self
                .render_tree(
                    page.head.clone(),
                    &layouts,
                    &at,
                    status,
                    move || Box::pin(async move { Ok(p1) }),
                    false,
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
        plain_error(status, message, Self::out_headers(&at))
    }

    // Endpoint caching shares the revalidation path with pages. No page passes build() without the renderer.
    #[cfg(not(feature = "renderer"))]
    async fn render_page(self: &Arc<Self>, _: &Arc<Route>, _: &Arc<Ctx>, _: HeaderMap) -> Result<Response> {
        Err(crate::not_found())
    }

    /// Reports what a request's code threw, unless that is an answer (a redirect, `error(404)`, a timeout).
    fn report_thrown(&self, e: &Error, ctx: &Arc<Ctx>, route: Option<&Route>) {
        if matches!(e, Error::Response(_) | Error::Timeout | Error::Http { .. }) {
            return;
        }
        let label = route.map_or_else(|| ctx.url.pathname.clone(), |r| format!("route {}", r.id));
        report_failure(self.on_error.as_ref(), e, ctx, "request", 500, &label);
    }

    fn from_thrown<'a>(
        self: &'a Arc<Self>,
        e: Error,
        ctx: &'a Arc<Ctx>,
        route: Option<&'a Route>,
    ) -> BoxFuture<'a, Response> {
        Box::pin(async move {
            // Nobody reads the answer.
            if ctx.ended_with_visitor(&e) {
                if self.dev() {
                    println!("[fyrqo] {} {}: the client disconnected", ctx.method, ctx.url.pathname);
                }
                return crate::response::empty(499);
            }
            let e = e.answerable();
            self.report_thrown(&e, ctx, route);
            let (status, message) = match e {
                Error::Response(r) => return with_headers(r, &Self::out_headers(ctx)),
                Error::Timeout => (504, "The page took too long to load".to_string()),
                Error::Http { status, message } => (status, message),
                Error::Other(message) | Error::Thrown { message, .. } => {
                    (500, if self.dev() { message } else { "Something went wrong".into() })
                }
            };
            #[cfg(feature = "renderer")]
            if route.is_some_and(|r| r.page.is_some()) || self.pages_served(&*ctx.platform) {
                if !wants_html(&ctx.headers) {
                    let answer = with_headers(crate::schema::error_json(status, &message), &Self::out_headers(ctx));
                    // A browser gets the error page: a cache that keeps a 404 must not give it this JSON.
                    return vary_on(answer, "Accept");
                }
                let mut page = if StatusCode::from_u16(status).is_ok_and(crate::response::null_body_status) {
                    with_headers(crate::response::empty(status), &Self::out_headers(ctx))
                } else {
                    self.render_error(status, &message, ctx, route, None).await
                };
                // Whatever the hooks and the loaders around the page set: nobody keeps an error page.
                page.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                return page;
            }
            with_headers(crate::schema::error_json(status, &message), &Self::out_headers(ctx))
        })
    }
}

/// The data a loader or an action gave, once settled: an answer it returned is thrown, never rendered.
#[cfg(feature = "renderer")]
async fn settled_data(v: Value) -> Result<Value> {
    data_of(crate::js::settle(v).await?)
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

#[cfg(feature = "renderer")]
fn with_data(ctx: &Value, data: &Value) -> Value {
    let mut entries = ctx.entries();
    entries.push(("data".into(), data.clone()));
    Value::object(entries)
}

/// The first of two futures to finish: `Some(a)` or `None` if `b` (a timer) won.
pub(crate) async fn race<A: Future, B: Future>(a: A, b: B) -> Option<A::Output> {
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
    uuid()
}

/// A random UUID (version 4), as `crypto.randomUUID()` gives.
pub(crate) fn uuid() -> String {
    let mut b = [0u8; 16];
    crate::random::fill(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

/// Logs an unexpected error and tells `handleError` (in the background), which can't change the answer.
pub(crate) fn report_error(
    on_error: Option<&JobFn>,
    message: &str,
    ctx: &Arc<Ctx>,
    place: &'static str,
    status: u16,
    label: &str,
) {
    report_failure(on_error, &crate::other(message), ctx, place, status, label);
}

fn report_failure(
    on_error: Option<&JobFn>,
    error: &Error,
    ctx: &Arc<Ctx>,
    place: &'static str,
    status: u16,
    label: &str,
) {
    let (name, message, cause) = match error {
        Error::Thrown { name, message, cause } => (*name, message.clone(), cause.as_deref()),
        error => ("Error", error.to_string(), None),
    };
    let text = cause.map_or_else(|| error.to_string(), |cause| format!("{error} ({cause})"));
    if ctx.platform.json_log() {
        let mut entry = vec![
            ("at", Value::str(crate::js::iso_string(ctx.platform.now_ms()))),
            ("what", Value::str(label)),
            ("requestId", Value::str(ctx.request_id())),
        ];
        entry.extend(ctx.platform.trace_id().map(|id| ("traceId", Value::from(id))));
        entry.extend(ctx.route_id.as_deref().map(|id| ("route", Value::str(id))));
        entry.extend([("where", Value::str(place)), ("status", Value::from(status))]);
        entry.extend([("name", Value::str(name)), ("message", Value::from(message))]);
        entry.extend(cause.map(|cause| ("cause", Value::object([("message", Value::str(cause))]))));
        eprintln!("{}", Value::object([("error", Value::object(entry))]).to_json().unwrap_or_default());
    } else {
        eprintln!("[fyrqo] {label} (request {}): {}", ctx.request_id(), crate::log::one_line(&text));
    }
    let Some(hook) = on_error.filter(|_| !crate::platform::is_telling()) else { return };
    let input = Value::object([
        ("error", crate::answers::caught(crate::other(text))),
        (
            "ctx",
            Value::object([
                ("requestId", Value::str(ctx.request_id())),
                ("url", ctx.url.to_value()),
                ("path", Value::str(ctx.path())),
                ("request", Value::object([("method", Value::str(ctx.method.as_str()))])),
                ("params", ctx.params_value()),
            ]),
        ),
        ("status", Value::from(status)),
        ("where", Value::str(place)),
    ]);
    crate::background::tell(hook, ctx, input);
}

/// Whether the route has an endpoint that answers `method`.
fn answers(route: &Route, method: &str) -> bool {
    route.endpoint.as_ref().is_some_and(|e| e.handlers.contains_key(method))
}

/// Whether a request gets the route's page rather than its endpoint: a GET or HEAD that asks for HTML. Beside an
/// endpoint that answers no GET, the page is the one answer there is, whatever `Accept` says.
/// The headers of a request that its answer is finished with, once the app has the request: all of them for the client
/// router, whose redirects ask for more, else those of a copy that is still good and of CORS.
fn kept_headers(all: &HeaderMap) -> HeaderMap {
    if all.contains_key(NAV) {
        return all.clone();
    }
    let mut kept = HeaderMap::new();
    for name in [header::IF_NONE_MATCH, header::ORIGIN] {
        for value in all.get_all(&name) {
            kept.append(name.clone(), value.clone());
        }
    }
    kept
}

/// The endpoint method that answers a request: `HEAD` is `GET`'s.
fn asked_method(ctx: &Ctx) -> &str {
    if ctx.method == Method::HEAD { "GET" } else { ctx.method.as_str() }
}

/// `operations.json` by route, then by method (`SEARCH` and `ACTION` among them): every request asks a few times.
struct Operations(HashMap<String, HashMap<String, crate::schema::compiled::Prepared>>);

impl Operations {
    fn of(all: HashMap<String, crate::schema::compiled::Prepared>) -> Operations {
        let mut by_route: HashMap<String, HashMap<String, _>> = HashMap::new();
        for (name, operation) in all {
            if let Some((method, pattern)) = name.split_once(' ') {
                by_route.entry(pattern.to_string()).or_default().insert(method.to_string(), operation);
            }
        }
        Operations(by_route)
    }

    fn get(&self, method: &str, route: &Route) -> Option<&crate::schema::compiled::Prepared> {
        self.0.get(&route.pattern)?.get(method)
    }
}

fn wants_page(route: &Route, ctx: &Ctx) -> bool {
    let get = ctx.method == Method::GET || ctx.method == Method::HEAD;
    route.page.as_ref().is_some_and(|page| {
        (get && (wants_html(&ctx.headers) || (route.endpoint.is_some() && !answers(route, "GET"))))
            || (ctx.method == Method::POST && page.action.is_some() && !answers(route, "POST"))
    })
}

/// A request's headers, query and cookies, where `api.security` looks for a credential.
struct CtxCredentials<'a>(&'a Ctx);

impl crate::api_rules::CredentialSource for CtxCredentials<'_> {
    fn header(&self, name: &str) -> Option<String> {
        self.0.header(name).map(str::to_string)
    }
    fn query(&self, name: &str) -> Option<String> {
        self.0.query(name)
    }
    fn cookie(&self, name: &str) -> Option<String> {
        self.0.sent_cookie(name)
    }
}

/// What the module that answers (the page, or the endpoint) adds around its handler.
struct Leaf<'a> {
    guard: Option<&'a LoadFn>,
    idempotent: Option<u64>,
    before: &'a [BeforeFn],
    after: &'a [AfterFn],
}

impl<'a> Leaf<'a> {
    fn of(route: &'a Route, page: bool) -> Self {
        match (route.endpoint.as_ref().filter(|_| !page), route.page.as_ref()) {
            (Some(e), _) => {
                Leaf { guard: e.guard.as_ref(), idempotent: e.idempotent, before: &e.before, after: &e.after }
            }
            (None, Some(p)) => {
                Leaf { guard: p.guard.as_ref(), idempotent: p.idempotent, before: &p.before, after: &p.after }
            }
            (None, None) => Leaf { guard: None, idempotent: None, before: &[], after: &[] },
        }
    }
}

#[cfg(all(test, feature = "renderer"))]
#[test]
fn shared_module_preloads_require_distinct_active_roots_and_keep_integrity() {
    let manifest = ClientManifest::from_json(
        r#"{
        "islands": {}, "loader": "", "router": "/router.js",
        "integrity": {"/shared.js": "sha384-ABC"},
        "sharedImports": {
            "/first.js": {"/big.js": 24, "/shared.js": 16, "/tail.js": 4, "/deferred.js": 1},
            "/router.js": {"/big.js": 24, "/shared.js": 16, "/tail.js": 4},
            "/later.js": {"/deferred.js": 1}
        }
    }"#,
    )
    .unwrap();
    let render = |budget: u64, preload: bool, navigation: &str| {
        let options: AppOptions = serde_json::from_value(serde_json::json!({
            "navigation": navigation, "islands": {"sharedPreloadBytes": budget, "preload": preload}
        }))
        .unwrap();
        let first = || IslandUse {
            id: "first".into(),
            strategy: "load".into(),
            url: "/first.js".into(),
            catalog: Some("/en.js".into()),
        };
        let later = IslandUse { id: "lazy".into(), strategy: "visible".into(), url: "/later.js".into(), catalog: None };
        document_start(
            &options,
            &manifest,
            &HeadData::default(),
            &[first(), first(), later],
            false,
            None,
            "/",
            None,
            None,
        )
    };
    let shared = r#"<link rel="modulepreload" href="/shared.js" integrity="sha384-ABC">"#;
    let initial = r#"<link rel="modulepreload" href="/first.js"><link rel="modulepreload" href="/en.js">"#;
    let html = render(16, true, "client");
    assert!(html.contains(&format!("{initial}{shared}")));
    assert_eq!(html.matches("modulepreload").count(), 3);
    assert!(render(4, true, "client").contains(r#"href="/tail.js""#));
    assert!(!render(100, true, "client").contains(r#"href="/deferred.js""#));
    assert!(!render(0, true, "client").contains(shared));
    assert!(!render(16, false, "client").contains("modulepreload"));
    assert!(!render(16, true, "document").contains(shared));
}
