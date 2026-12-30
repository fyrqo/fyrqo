//! The response cache of pages and GET endpoints with `revalidate`, like `server/response-cache.ts` and
//! `server/route-cache.ts`: HIT while fresh; past `after`, STALE (served at once, refreshed behind) within `stale`,
//! else MISS (rendered fresh for the request, once however many requests wait). With `every`, a timer the host keeps
//! refreshes each copy.

use super::{Inner, Route, set_header};
use crate::cache::{CacheEntry, Rule, Unshared, bound, cache_key, locked, not_shared, variant_key};
use crate::defaults as d;
use crate::error::unless_panic;
use crate::platform::Joint;
use crate::response::{header_value, html, latin1};
use crate::{Body, BoxFuture, Ctx, Error, Response, Result};
use futures_util::FutureExt;
use http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

/// Why `ctx.session` can't be used in the render everybody gets.
const NOBODYS_SESSION: &str = "[fyrqo] ctx.session: a route with `revalidate` is rendered for everybody, so it has \
                               no session (read it in an island, or remove `revalidate`)";

/// Pages regenerating right now, by cache key: one render per page however many requests arrive. The request context
/// shares it, so `revalidate_path` takes a page's render out: that render began before the change and is not stored,
/// and the next request renders anew. A page is in it only while it renders, so it is as large as the renders running
/// at once, never as the traffic so far.
pub(crate) type Regenerating = Arc<Mutex<HashMap<String, Render>>>;

/// What a render for the cache gave everybody who waited for it: a copy, `None` when it must not be shared, or its
/// error.
type Rendered = std::result::Result<Option<CacheEntry>, Arc<Mutex<Error>>>;

/// A render on its way into the cache.
pub(crate) struct Render {
    run: Joint<Rendered>,
    /// Later renders have higher numbers.
    id: u64,
    /// The first render of this copy since it was last invalidated: this one, or one that took so long that another was
    /// begun beside it. Each from here on may store what it gives.
    pub(super) since: u64,
    tags: Vec<String>,
}

impl Render {
    pub(crate) fn has_tag(&self, tag: &str) -> bool {
        self.tags.iter().any(|t| t == tag)
    }
}

/// What the server itself tells each visitor beside the copy: where they stand with the rate limits.
const OWN_HEADERS: [&str; 2] = ["ratelimit-policy", "ratelimit"];

/// A request answered from the cache: the copy it gets, how that is rendered, and how long it is kept.
pub(super) struct Cached {
    route: Arc<Route>,
    pub(super) ctx: Arc<Ctx>,
    /// The address that names the copy, where it has other parameters than the request's (`rule.query`).
    named: Option<crate::Url>,
    pub(super) rule: Rule,
    /// What its answers say to the caches in front of the app.
    control: Cow<'static, str>,
    /// An endpoint's answer, keyed apart from a page at the same URL.
    endpoint: bool,
    /// The codec's type an endpoint's copy is written in (its `Accept`), besides JSON.
    typed: Option<String>,
    /// The build the copies belong to, then what tells them apart.
    pub(super) key: String,
}

impl Cached {
    /// The address that names the copy: the request's, with the parameters of `rule.query` alone.
    fn url(&self) -> &crate::Url {
        self.named.as_ref().unwrap_or(&self.ctx.url)
    }

    /// Where the build's copy of this URL is (`GET <path>` for an endpoint); nowhere with a query, or in a codec's type.
    pub(super) fn built(&self) -> Option<Cow<'_, str>> {
        if !self.url().search.is_empty() || self.typed.is_some() {
            return None;
        }
        let path = self.url().pathname.as_str();
        Some(if self.endpoint { Cow::Owned(format!("GET {path}")) } else { Cow::Borrowed(path) })
    }
}

impl Inner {
    /// The app's default `stale`: `revalidate.stale` in the options (0 for `false`), else the framework's.
    fn default_stale(&self) -> f64 {
        #[allow(clippy::cast_precision_loss)]
        match self.options.revalidate.as_ref().and_then(|r| r.stale.as_ref()) {
            Some(crate::spec::Toggle::On(s)) => *s as f64,
            Some(crate::spec::Toggle::Off) => 0.0,
            None => d::REVALIDATE_STALE as f64,
        }
    }

    /// The cache entry of the page or GET endpoint answering `ctx`, when its rules have `revalidate` and this request
    /// may be answered from it: a GET or HEAD, not a build render, and not marked personal by the route's `cache` or
    /// by what the hooks set (a cookie, `private`, `no-store`; decided before the lookup, so such a request gets a
    /// render of its own whatever copy the cache holds).
    ///
    /// `gated`: something may refuse a request for this route (a guard, a `before` hook, a credential to show). Its
    /// copies are for the server's own cache only: another cache would give them to everybody without asking. Only
    /// the route's own `cache` says otherwise.
    pub(super) fn cached_route(
        &self,
        route: &Arc<Route>,
        ctx: &Arc<Ctx>,
        rules: &crate::spec::RouteRules,
        endpoint: bool,
        gated: bool,
    ) -> Option<Cached> {
        let revalidate = rules.revalidate.as_ref()?;
        if !matches!(ctx.method, Method::GET | Method::HEAD)
            || ctx.prerenders()
            || not_shared(rules.cache.as_deref())
            || Self::personal(&Self::out_headers(ctx))
        {
            return None;
        }
        let typed = if endpoint { self.cache_variant(ctx)? } else { None };
        let rule = crate::rules::revalidate_of(revalidate).rule(self.default_stale());
        let control = match &rules.cache {
            Some(own) => Cow::Owned(own.clone()),
            None if self.dev() => Cow::Borrowed(d::CACHE_PAGE),
            None if gated => Cow::Borrowed(d::CACHE_GUARDED),
            // CDNs (Vercel, Netlify, Cloudflare...) keep a copy at the edge with the same rules.
            None => Cow::Owned(rule.cache_control()),
        };
        let named = rule.query.as_ref().map(|names| ctx.url.named(names));
        let address = cache_key(named.as_ref().unwrap_or(&ctx.url));
        let mut key = format!("{}{}{address}", self.build, if endpoint { "GET " } else { "" });
        // Translated: one entry per locale (`query` and `none` routing serve them at one URL).
        if self.i18n.is_some() {
            key.push('#');
            key.push_str(&ctx.locale);
        }
        let key = variant_key(key, typed.as_deref());
        Some(Cached { route: route.clone(), ctx: ctx.clone(), named, rule, control, endpoint, typed, key })
    }

    /// The copy an endpoint's answer to `ctx` is kept as, with codecs (RFC 0031 §6): `Some(None)` for the plain key
    /// (no codecs, or JSON), `Some(Some(type))` for a codec's type, rendered in it; `None` when `Accept` names no type
    /// the app writes, so the request is answered alone (its 406), never from a copy.
    fn cache_variant(&self, ctx: &Ctx) -> Option<Option<String>> {
        let Some(codecs) = &self.codecs else { return Some(None) };
        let ty = crate::codec::response_type(codecs, ctx.header("accept"))?;
        Some((ty != "application/json").then_some(ty))
    }

    /// Serves a cached page or GET endpoint answer from the cache, rendering it when there is no copy to serve. In dev
    /// every request gets the render production would keep, and nothing is kept.
    pub(super) async fn from_cache(self: &Arc<Self>, cached: Cached) -> Result<Response> {
        let c = Arc::new(cached);
        let mut now = 0.0;
        if c.rule.every.is_some() && !self.dev() {
            let asked = &mut locked(&self.index).asked;
            asked.insert(c.key.clone(), ());
            bound(asked, self.max_entries);
        }
        // Again when another request's render is lost, or takes too long: there may be a copy by now, else this request
        // renders it.
        let made = loop {
            if !self.dev() {
                let entry = match self.stored(&c).await {
                    Some(entry) => Some(entry),
                    None => c.built().and_then(|path| locked(&self.index).seed.get(path.as_ref()).cloned()),
                };
                now = c.ctx.platform.now_ms();
                let entry = entry.filter(|copy| !locked(&self.index).changed_since(copy, &c.rule.tags));
                if let Some(entry) = entry {
                    let age = (now - entry.time) / 1000.0;
                    if age < c.rule.fresh + c.rule.stale {
                        self.remember_tags(&c);
                        if age < c.rule.fresh {
                            // A copy the build made, or another instance stored: this instance's timer takes it over.
                            self.arm(&c);
                            return Ok(Self::send(&c, entry, Some("HIT"), now));
                        }
                        c.ctx.platform.wait_until(self.refresh(&c));
                        return Ok(Self::send(&c, entry, Some("STALE"), now));
                    }
                }
                if locked(&self.index).uncacheable.get(&c.key).is_some_and(|wait| wait.until > now) {
                    break None;
                }
            }
            if let Some(made) = self.copy(&c).await {
                break made.map_err(|e| again(&e))?;
            }
        };
        match made {
            Some(made) => Ok(Self::send(&c, made, (!self.dev()).then_some("MISS"), now)),
            // Not cacheable (a cookie was set, a binary body): answered for this visitor alone. The first such answer
            // that could be shared ends the wait for the next try, once: where only the answer for nobody can't be
            // shared (it sets a new visitor's cookie), each visitor would cost two renders.
            None => {
                let own = self.rendered(&c, &c.ctx).await?;
                if let Some(wait) = locked(&self.index).uncacheable.get_mut(&c.key)
                    && !wait.tried
                    && shareable(&own)
                {
                    *wait = Unshared { until: 0.0, tried: true };
                }
                Ok(own)
            }
        }
    }

    /// The answer made of a copy; `state` and its age where a cache keeps it.
    fn send(c: &Cached, entry: CacheEntry, state: Option<&str>, now: f64) -> Response {
        let mut r = html(entry.body, entry.status);
        let headers = r.headers_mut();
        headers.clear();
        for (k, v) in &entry.headers {
            if let (Ok(name), Some(v)) = (HeaderName::try_from(k.as_str()), header_value(v)) {
                headers.append(name, v);
            }
        }
        if let Some(state) = state {
            set_header(headers, d::CACHE_STATE_HEADER, state);
            #[allow(clippy::cast_possible_truncation)]
            // A copy rendered for this request is newer than `now`: its age is 0, never negative.
            let age = ((now - entry.time) / 1000.0).floor().max(0.0) as i64;
            set_header(headers, "age", &age.to_string());
        }
        set_header(headers, "cache-control", &c.control);
        // What the hooks set for this visitor stays off: caches in front of the app give the copy to others.
        let own = Self::out_headers(&c.ctx);
        for name in OWN_HEADERS.map(HeaderName::from_static) {
            if !headers.contains_key(&name) {
                for v in own.get_all(&name) {
                    headers.append(&name, v.clone());
                }
            }
        }
        r
    }

    /// The route's answer in `ctx`: the one everybody gets, or this visitor's alone when there is no copy to share.
    /// With what an endpoint's handler set through `ctx`: a cookie or `private` there makes it personal too.
    async fn rendered(self: &Arc<Self>, c: &Cached, ctx: &Arc<Ctx>) -> Result<Response> {
        if c.endpoint {
            let r = self.call_endpoint(&c.route, ctx, "GET", self.answer_by(&c.route, ctx, None).way).await?;
            return Ok(super::with_headers(r, &Self::out_headers(ctx)));
        }
        self.render_page(&c.route, ctx, HeaderMap::new()).await
    }

    fn remember_tags(&self, c: &Cached) {
        if !c.rule.tags.is_empty() {
            let tagged = &mut locked(&self.index).tagged;
            tagged.shift_remove(&c.key);
            tagged.insert(c.key.clone(), c.rule.tags.clone());
            bound(tagged, self.max_entries);
        }
    }

    /// Refreshes a copy on the host's timer, `every` seconds from now; nothing on a host that keeps no time. A copy
    /// nobody asked for meanwhile goes stale: the next request refreshes it, and has the timer run again.
    fn arm(self: &Arc<Self>, c: &Arc<Cached>) {
        let Some(every) = c.rule.every else { return };
        let id = self.renders.fetch_add(1, Relaxed);
        {
            let mut timers = locked(&self.timers);
            if timers.contains_key(&c.key) {
                return;
            }
            timers.insert(c.key.clone(), (id, None));
            while timers.len() > self.max_entries {
                if let Some((_, (_, Some(cancel)))) = timers.shift_remove_index(0) {
                    cancel();
                }
            }
        }
        let (this, copy) = (self.clone(), c.clone());
        let task: BoxFuture<'static, ()> = Box::pin(async move {
            // Only the timer still armed for the copy runs: one replaced does nothing.
            let armed = {
                let mut timers = locked(&this.timers);
                let mine = timers.get(&copy.key).is_some_and(|(n, _)| *n == id);
                if mine {
                    timers.shift_remove(&copy.key);
                }
                mine
            };
            if armed && locked(&this.index).asked.shift_remove(&copy.key).is_some() {
                this.refresh(&copy).await;
            }
        });
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let ms = (every * 1000.0).max(0.0) as u64;
        let cancel = c.ctx.platform.timer(ms, task);
        let mut timers = locked(&self.timers);
        match (timers.get_mut(&c.key), cancel) {
            // Still this timer's entry: it keeps the way to cancel it.
            (Some(entry), Some(cancel)) if entry.0 == id => entry.1 = Some(cancel),
            // Dropped past the bound while it was being armed: cancelled at once.
            (_, Some(cancel)) => cancel(),
            // A host without timers: nothing is armed.
            (Some(entry), None) if entry.0 == id => {
                timers.shift_remove(&c.key);
            }
            (_, None) => {}
        }
    }

    /// Renders a copy nobody waits for. When that fails, the copy there is stays, and who began the render reports it.
    fn refresh(self: &Arc<Self>, c: &Arc<Cached>) -> BoxFuture<'static, ()> {
        let (this, copy, mut begun) = (self.clone(), c.clone(), self.regenerate(c, true));
        Box::pin(async move {
            let platform = &*copy.ctx.platform;
            loop {
                let (render, first) = begun;
                // Where a request's I/O is its own, the one that began the render ends it.
                if !first && render.goes_on(platform) {
                    return;
                }
                match render.wait(platform, first).await {
                    Some(Err(e)) if first && !gone(locked(&e).status()) => {
                        // Without the query: what a visitor sent there may be a secret, and this log is not redacted.
                        let label = format!("regenerating {}{} failed", copy.ctx.url.host, copy.ctx.url.pathname);
                        let message = locked(&e).to_string();
                        return this.report(&message, &copy.ctx, "regenerate", 200, &label);
                    }
                    Some(_) => return,
                    None => begun = this.regenerate(&copy, true),
                }
            }
        })
    }

    /// What one render gives everybody who asks while it runs; `None` when it is lost, or takes too long.
    async fn copy(self: &Arc<Self>, c: &Arc<Cached>) -> Option<Rendered> {
        let platform = &c.ctx.platform;
        let (render, first) = self.regenerate(c, false);
        let got = Arc::new(AtomicBool::new(false));
        if first && render.work().now_or_never().is_none() {
            platform.wait_until(self.behind(c, &render, got.clone()));
        }
        let made = render.wait(&**platform, first).await?;
        got.store(true, Relaxed);
        Some(made)
    }

    /// A render goes on for the others and the cache when its request is answered before, by the route's `timeout`.
    /// `got`: the request has what the render gave. One that went without it can't report an error any more.
    fn behind(
        self: &Arc<Self>,
        c: &Arc<Cached>,
        render: &Joint<Rendered>,
        got: Arc<AtomicBool>,
    ) -> BoxFuture<'static, ()> {
        let (this, copy, render) = (self.clone(), c.clone(), render.work());
        Box::pin(async move {
            if let Some(Err(e)) = render.await
                && Arc::into_inner(got).is_some_and(|got| !got.into_inner())
            {
                this.report_thrown(&locked(&e), &copy.ctx, Some(&copy.route));
            }
        })
    }

    /// Renders a copy into the cache, once however many requests ask at the same time; `None` when it must not be
    /// stored. With whether this call began the render. `behind`: an older copy is there.
    fn regenerate(self: &Arc<Self>, c: &Arc<Cached>, behind: bool) -> (Joint<Rendered>, bool) {
        let platform = &*c.ctx.platform;
        let mut renders = locked(&self.regenerating);
        if let Some(render) = renders.get(&c.key).filter(|render| !render.run.over(platform)) {
            return (render.run.clone(), false);
        }
        let id = self.renders.fetch_add(1, Relaxed);
        let since = renders.get(&c.key).map_or(id, |overtaken| overtaken.since);
        if renders.len() >= self.max_entries {
            // Those lost when the host ended their requests, and asked for by nobody since.
            renders.retain(|_, render| !render.run.over(platform));
        }
        self.remember_tags(c);
        let (this, copy) = (self.clone(), c.clone());
        let run: BoxFuture<'static, Rendered> = Box::pin(async move {
            let work = async {
                let answer = this.render_shared(&copy).await;
                let status = match &answer {
                    Ok(answer) => answer.as_ref().map(|r| r.status().as_u16()),
                    Err(e) => e.status(),
                };
                // The page is gone: its copy goes too, and the next request gets what the route answers now.
                if behind && gone(status) && this.renders_still(&copy.key, id) {
                    this.drop_copy(&copy, id).await;
                }
                Ok(this.keep(&copy, id, answer?).await)
            };
            // A panic fails this render alone: an error to all who wait for it, and the next request renders anew.
            let work = copy.route.ruled.long.run(&copy.ctx.platform, work);
            let made = unless_panic("the route", work).await.map_err(|e| Arc::new(Mutex::new(e)));
            let mut renders = locked(&this.regenerating);
            // Not the render a later request started for the same copy.
            if renders.get(&copy.key).is_some_and(|render| render.id == id) {
                renders.remove(&copy.key);
            }
            made
        });
        // On the host of the request that caused it, without its visitor: the copy is for everyone.
        let host = crate::platform::unvisited(&c.ctx.platform);
        let run = Joint::new(Some(host.clone()), crate::platform::scope(host, run));
        let run = run.within(platform, d::SHARED_RUN_TIMEOUT);
        renders.insert(c.key.clone(), Render { run: run.clone(), id, since, tags: c.rule.tags.clone() });
        (run, true)
    }

    /// Whether render `id` may store its copy: no invalidation has come since it began.
    fn renders_still(&self, key: &str, id: u64) -> bool {
        locked(&self.regenerating).get(key).is_some_and(|render| id >= render.since)
    }

    /// The answer everybody gets, with what the plugins derive in its context, as loaders and handlers expect. None
    /// when a plugin can't do that without a visitor: each visitor then gets a render of their own.
    async fn render_shared(self: &Arc<Self>, c: &Cached) -> Result<Option<Response>> {
        let ctx = shared_ctx(c, self.dev());
        // What the schema makes of the parameters that name the copy.
        if c.named.is_some()
            && let Some(refused) = self.parse_search(&c.route, &ctx)
        {
            return Ok(Some(refused));
        }
        let (derived, route) = (crate::plugin::derive(&self.plugins, &ctx).await, &c.route.pattern);
        if let Err(e) = derived {
            if locked(&self.index).underived.insert(route.clone()) {
                let path = &c.ctx.url.pathname;
                let why = format!("a plugin's `derive` failed without a visitor, so {path} is not cached");
                self.report(&e.to_string(), &c.ctx, "regenerate", 200, &why);
            }
            return Ok(None);
        }
        if !self.plugins.is_empty() {
            locked(&self.index).underived.remove(route);
        }
        self.rendered(c, &ctx).await.map(Some)
    }

    /// The copy of render `id`, stored when it is still the one on its way; `None` when it must not be shared between
    /// visitors (not a 200, a cookie, `private` or `no-store`, a binary body).
    async fn keep(self: &Arc<Self>, c: &Arc<Cached>, id: u64, answer: Option<Response>) -> Option<CacheEntry> {
        let personal = answer.as_ref().is_none_or(|r| r.status() == StatusCode::OK);
        let Some((headers, status, body)) = kept(answer).await else {
            if personal && self.renders_still(&c.key, id) {
                #[allow(clippy::cast_precision_loss)]
                let until = c.ctx.platform.now_ms() + (c.rule.fresh * 1000.0).min(d::CACHE_UNSHARED_TIME as f64);
                let uncacheable = &mut locked(&self.index).uncacheable;
                let tried = uncacheable.shift_remove(&c.key).is_some_and(|wait| wait.tried);
                uncacheable.insert(c.key.clone(), Unshared { until, tried });
                bound(uncacheable, self.max_entries);
            }
            return None;
        };
        locked(&self.index).uncacheable.shift_remove(&c.key);
        let entry = CacheEntry { body, status, headers, time: c.ctx.platform.now_ms() };
        // Invalidated while it rendered: its visitors asked before the change and get this copy, the cache does not.
        if !self.dev() && self.write(c, id, &entry).await {
            self.arm(c);
        }
        Some(entry)
    }
}

/// Whether a refresh found that the page is gone (404, 410) or has moved (a redirect): an answer, and no failure. Any
/// other error may be passed on from a service that is away for a moment.
fn gone(status: Option<u16>) -> bool {
    matches!(status, Some(404 | 410 | 300..=399))
}

/// What a copy keeps of an answer: its headers but for `Cache-Control`, which each answer gets from its route, its status
/// and its body. `None` for one that is not shared, or whose body is no text: made one, it would come back damaged.
async fn kept(answer: Option<Response>) -> Option<(Vec<(String, String)>, u16, String)> {
    let r = answer.filter(shareable)?;
    let headers = r.headers().iter().filter(|(k, _)| *k != header::CACHE_CONTROL);
    let headers = headers.map(|(k, v)| (k.to_string(), latin1(v.as_bytes()))).collect();
    let status = r.status().as_u16();
    let body = String::from_utf8(r.into_body().bytes(None).await.ok()?.to_vec()).ok()?;
    Some((headers, status, body))
}

/// Only successful, non-personal answers are shared between visitors: no cookie, and no `private` or `no-store` from
/// the route or its loaders; and text, which is how a copy is kept.
fn shareable(r: &Response) -> bool {
    let h = r.headers();
    let text = |name: HeaderName| h.get(name).and_then(|v| v.to_str().ok());
    r.status() == StatusCode::OK
        && !h.contains_key(header::SET_COOKIE)
        && !not_shared(text(header::CACHE_CONTROL))
        && crate::cache::textual(text(header::CONTENT_TYPE))
}

/// The error of a shared render, for each request that waited for it.
fn again(e: &Mutex<Error>) -> Error {
    match &mut *locked(e) {
        Error::Http { status, message } => Error::Http { status: *status, message: message.clone() },
        Error::Timeout => Error::Timeout,
        Error::Other(message) => Error::Other(message.clone()),
        Error::Thrown { name, message, cause } => {
            Error::Thrown { name, message: message.clone(), cause: cause.clone() }
        }
        Error::Own(own) => Error::Own(own.clone()),
        // A thrown response (a redirect). A streamed body is there once: the first request gets it.
        Error::Response(r) => {
            let body = if let Body::Full(b) = r.body() { Body::Full(b.clone()) } else { std::mem::take(r.body_mut()) };
            let mut copy = Response::new(body);
            *copy.status_mut() = r.status();
            copy.headers_mut().clone_from(r.headers());
            copy.extensions_mut().clone_from(r.extensions());
            Error::Response(copy)
        }
    }
}

/// A context for a shared copy: the copy is for everyone, so nothing of the visitor who caused it gets in. The request
/// has no cookie or other header of theirs, its platform does not know them, and `locals` is empty (the hooks filled it
/// for that visitor). What remains is what the cache key names (the URL, its params and typed query, the locale) and
/// what is the host's or the app's.
fn shared_ctx(c: &Cached, dev: bool) -> Arc<Ctx> {
    let ctx = &c.ctx;
    let mut parts = http::Request::new(()).into_parts().0;
    if let Some(v) = c.typed.as_deref().and_then(|t| HeaderValue::from_str(t).ok()) {
        parts.headers.insert(header::ACCEPT, v);
    }
    if !c.endpoint {
        // Complete HTML (no streaming): it's stored and replayed.
        parts.headers.insert(header::ACCEPT, HeaderValue::from_static("text/html"));
        parts.extensions.insert(crate::ctx::Prerender);
    }
    let mut fresh = Ctx::new(parts, c.url().clone(), Body::Empty, crate::platform::unvisited(&ctx.platform));
    fresh.params.clone_from(&ctx.params);
    fresh.route_id.clone_from(&ctx.route_id);
    fresh.locale.clone_from(&ctx.locale);
    fresh.resolution.clone_from(&ctx.resolution);
    if c.named.is_none() {
        fresh.search = ctx.search.clone();
    }
    fresh.store.clone_from(&ctx.store);
    fresh.regenerating.clone_from(&ctx.regenerating);
    fresh.cache_index.clone_from(&ctx.cache_index);
    fresh.cdn.clone_from(&ctx.cdn);
    fresh.kv.clone_from(&ctx.kv);
    fresh.db.clone_from(&ctx.db);
    fresh.files.clone_from(&ctx.files);
    fresh.named = ctx.named.clone();
    fresh.jobs.clone_from(&ctx.jobs);
    fresh.channels.clone_from(&ctx.channels);
    fresh.audit_sink.clone_from(&ctx.audit_sink);
    fresh.on_error.clone_from(&ctx.on_error);
    fresh.defer_max = ctx.defer_max;
    fresh.session_error = Some(NOBODYS_SESSION.into());
    if dev {
        // `Server-Timing` of the request that asked for it.
        fresh.observed.clone_from(&ctx.observed);
    }
    Arc::new(fresh)
}
