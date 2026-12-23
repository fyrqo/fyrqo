//! The response cache of pages and GET endpoints with `revalidate`, like `@fyrqo/server` `response-cache.ts`: HIT
//! while fresh; past `after`, STALE (served at once, refreshed behind) within `stale`, else MISS (rendered fresh for
//! the request, once however many requests wait). With `every`, a timer the host keeps refreshes each copy.

use super::{Inner, Route, set_header};
use crate::cache::{CacheEntry, Rule, cache_key};
use crate::defaults as d;
use crate::platform::SharedRun;
use crate::response::html;
use crate::{Body, BoxFuture, Ctx, Platform, Response, Result};
use futures_util::future::FutureExt;
use http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use std::sync::Arc;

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

    /// The rule and `cache` of the page or GET endpoint answering `ctx`, when its rules have `revalidate`.
    pub(super) fn cached_rule(&self, route: &Route, ctx: &Ctx) -> Option<(Rule, Option<String>)> {
        let rules = self.rules_of(route, ctx);
        let revalidate = rules.revalidate.as_ref()?;
        // A route that says its answer is personal (`private`, `no-store`) is never in the shared cache.
        if crate::cache::not_shared(rules.cache.as_deref()) {
            return None;
        }
        Some((crate::rules::revalidate_of(revalidate).rule(self.default_stale()), rules.cache.clone()))
    }

    /// The copy an endpoint's answer to `ctx` is kept as, with codecs (RFC 0031 §6): `Some(None)` for the plain key
    /// (no codecs, or JSON), `Some(Some(type))` for a codec's type, rendered in it; `None` when `Accept` names no type
    /// the app writes, so the request is answered alone (its 406), never from a copy.
    pub(super) fn cache_variant(&self, ctx: &Ctx) -> Option<Option<String>> {
        let Some(codecs) = &self.codecs else { return Some(None) };
        let ty = crate::codec::response_type(codecs, ctx.header("accept"))?;
        Some((ty != "application/json").then_some(ty))
    }

    /// Serves a cached page or GET endpoint answer from the cache, rendering it when there is no copy to serve.
    pub(super) async fn from_cache(
        self: &Arc<Self>,
        route: &Arc<Route>,
        ctx: &Arc<Ctx>,
        endpoint: bool,
        (rule, cache): (Rule, Option<String>),
    ) -> Result<Response> {
        // Translated: one entry per locale (`query` and `none` routing serve them at one URL).
        let url =
            if self.i18n.is_some() { format!("{}#{}", cache_key(&ctx.url), ctx.locale) } else { cache_key(&ctx.url) };
        let typed = if endpoint { self.cache_variant(ctx).flatten() } else { None };
        let key = if endpoint { crate::cache::variant_key(format!("GET {url}"), typed.as_deref()) } else { url };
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
            set_header(headers, d::CACHE_STATE_HEADER, state);
            #[allow(clippy::cast_possible_truncation)]
            // A copy rendered for this request is newer than `now`: its age is 0, never negative.
            set_header(headers, "age", &(((now - entry.time) / 1000.0).floor().max(0.0) as i64).to_string());
            // CDNs (Vercel, Netlify, Cloudflare...) keep a copy at the edge with the same rules.
            set_header(headers, "cache-control", &cache.clone().unwrap_or_else(|| rule.cache_control()));
            super::with_headers(r, &Self::out_headers(ctx))
        };
        let stored = match self.store.get(&key).await {
            Some(e) => Some(e),
            // The build's copy is JSON's: a copy in a codec's type is rendered for the first request asking for it.
            None if typed.is_none() => self.seeded(&key, ctx, endpoint, &rule).await,
            None => None,
        };
        let bypass = stored.is_none()
            && self.index.lock().is_ok_and(|i| i.uncacheable.get(&key).is_some_and(|until| *until > now));
        if let Some(entry) = stored {
            self.remember_tags(&key, &rule.tags);
            let age = now - entry.time;
            if age < rule.fresh * 1000.0 {
                // A copy the build made, or another instance stored: this instance's timer takes it over.
                self.arm(&key, route, ctx, endpoint);
                return Ok(send(&entry, "HIT"));
            }
            if age < (rule.fresh + rule.stale) * 1000.0 {
                let task = self.regenerate(key.clone(), route.clone(), ctx.clone(), endpoint);
                ctx.platform.wait_until(Box::pin(async move {
                    let _ = task.await;
                }));
                return Ok(send(&entry, "STALE"));
            }
        }
        if !bypass && let Some(fresh) = self.regenerate(key, route.clone(), ctx.clone(), endpoint).await {
            return Ok(send(&fresh, "MISS"));
        }
        // Not cacheable (an error, a cookie was set, a binary body): answered for this visitor alone.
        if endpoint {
            let r = self.call_endpoint(route, ctx, "GET").await?;
            return Ok(super::with_headers(r, &Self::out_headers(ctx)));
        }
        self.render_page(route, ctx, HeaderMap::new()).await
    }

    /// The build's copy of this URL, once: the store keeps it from then on, and an invalidation drops it.
    fn remember_tags(&self, key: &str, tags: &[String]) {
        if !tags.is_empty()
            && let Ok(mut index) = self.index.lock()
        {
            index.tagged.shift_remove(key);
            index.tagged.insert(key.to_owned(), tags.to_vec());
            while index.tagged.len() > self.max_entries {
                index.tagged.shift_remove_index(0);
            }
        }
    }

    async fn seeded(&self, key: &str, ctx: &Ctx, endpoint: bool, rule: &Rule) -> Option<CacheEntry> {
        if !ctx.url.search.is_empty() {
            return None;
        }
        let path = if endpoint { format!("GET {}", ctx.url.pathname) } else { ctx.url.pathname.clone() };
        let entry = self.index.lock().ok()?.seed.remove(&path)?;
        let left = rule.fresh + rule.stale - (ctx.platform.now_ms() - entry.time) / 1000.0;
        if left > 0.0 {
            self.store.set(key, entry.clone()).await;
        }
        Some(entry)
    }

    /// Refreshes `key` on the host's timer, `every` seconds from now; nothing on a host that keeps no time.
    pub(super) fn arm(self: &Arc<Self>, key: &str, route: &Arc<Route>, ctx: &Arc<Ctx>, endpoint: bool) {
        let Some(every) = self.cached_rule(route, ctx).and_then(|(r, _)| r.every) else { return };
        let id = self.renders.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        {
            let mut timers = self.timers.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            if timers.contains_key(key) {
                return;
            }
            timers.insert(key.to_string(), (id, None));
            while timers.len() > self.max_entries {
                if let Some((_, (_, Some(cancel)))) = timers.shift_remove_index(0) {
                    cancel();
                }
            }
        }
        let (this, k, r, c) = (self.clone(), key.to_string(), route.clone(), ctx.clone());
        let task: BoxFuture<'static, ()> = Box::pin(async move {
            // Only the timer still armed for `k` runs: one replaced does nothing.
            let armed = this.timers.lock().is_ok_and(|mut t| {
                let mine = t.get(&k).is_some_and(|(n, _)| *n == id);
                if mine {
                    t.shift_remove(&k);
                }
                mine
            });
            if armed {
                let _ = this.regenerate(k, r, c, endpoint).await;
            }
        });
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let ms = (every * 1000.0).max(0.0) as u64;
        let cancel = ctx.platform.timer(ms, task);
        let mut timers = self.timers.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        match (timers.get_mut(key), cancel) {
            // Still this timer's entry: it keeps the way to cancel it.
            (Some(entry), Some(cancel)) if entry.0 == id => entry.1 = Some(cancel),
            // Dropped past the bound while it was being armed: cancelled at once.
            (_, Some(cancel)) => cancel(),
            // A host without timers: nothing is armed.
            (Some(entry), None) if entry.0 == id => {
                timers.shift_remove(key);
            }
            (_, None) => {}
        }
    }

    /// Renders a page or GET endpoint answer into the cache, once however many requests ask at the same time.
    pub(super) fn regenerate(
        self: &Arc<Self>,
        key: String,
        route: Arc<Route>,
        ctx: Arc<Ctx>,
        endpoint: bool,
    ) -> SharedRun<Option<CacheEntry>> {
        let mut map = self.regenerating.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some((_, r)) = map.get(&key) {
            return r.clone();
        }
        let id = self.renders.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let ttl = self.cached_rule(&route, &ctx).map_or(0.0, |(rule, _)| {
            self.remember_tags(&key, &rule.tags);
            rule.fresh * 1000.0
        });
        let this = self.clone();
        let k = key.clone();
        // The host of the request that caused it, without its visitor: the copy is for everyone.
        let host = crate::platform::unvisited(&ctx.platform);
        let platform = host.clone();
        let fut: BoxFuture<'static, Option<CacheEntry>> = Box::pin(async move {
            let typed = if endpoint { this.cache_variant(&ctx).flatten() } else { None };
            let fresh = shared_ctx(&ctx, platform, endpoint, typed.as_deref());
            let res = if endpoint {
                this.call_endpoint(&route, &fresh, "GET").await
            } else {
                this.render_page(&route, &fresh, HeaderMap::new()).await
            };
            let out = match res {
                Ok(r) => this.keep(&k, id, r, fresh.platform.now_ms(), ttl).await,
                Err(error) => {
                    this.report(&error.to_string(), &ctx, "regenerate", 200, "regenerating page failed");
                    None
                }
            };
            if out.is_some() {
                this.arm(&k, &route, &ctx, endpoint);
            }
            // Not the render a later request started for the same copy after an invalidation.
            if let Ok(mut m) = this.regenerating.lock()
                && m.get(&k).is_some_and(|(n, _)| *n == id)
            {
                m.remove(&k);
            }
            out
        });
        let shared = crate::platform::scope(host, fut).shared();
        map.insert(key, (id, shared.clone()));
        shared
    }

    /// The copy of a render, stored while render `id` is still the one on its way for `key`; `None` when it must
    /// not be shared between visitors (not a 200, a cookie, `private` or `no-store`, a binary body).
    async fn keep(self: &Arc<Self>, key: &str, id: u64, r: Response, now: f64, ttl: f64) -> Option<CacheEntry> {
        let h = r.headers();
        let text = |name: header::HeaderName| h.get(name).and_then(|v| v.to_str().ok());
        if r.status() != StatusCode::OK
            || h.contains_key(header::SET_COOKIE)
            || crate::cache::not_shared(text(header::CACHE_CONTROL))
            || !crate::cache::textual(text(header::CONTENT_TYPE))
        {
            if r.status() == StatusCode::OK
                && self.renders_still(key, id)
                && let Ok(mut index) = self.index.lock()
            {
                index.uncacheable.shift_remove(key);
                index.uncacheable.insert(key.to_owned(), now + ttl);
                while index.uncacheable.len() > self.max_entries {
                    index.uncacheable.shift_remove_index(0);
                }
            }
            return None;
        }
        if let Ok(mut index) = self.index.lock() {
            index.uncacheable.shift_remove(key);
        }
        let headers: Vec<(String, String)> = h
            .iter()
            .filter(|(k, _)| *k != header::CACHE_CONTROL)
            .map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string()))
            .collect();
        let status = r.status().as_u16();
        let body = r.into_body().bytes(None).await.ok().map(|b| String::from_utf8_lossy(&b).into_owned())?;
        let entry = CacheEntry { body, status, headers, time: now };
        // Invalidated while it rendered: its visitors asked before the change and get this copy, the cache does not.
        if self.renders_still(key, id) {
            self.write(key, id, entry.clone()).await;
        }
        Some(entry)
    }
}

/// A context for a shared copy: nothing of the visitor who caused it gets in. A new context has no cookie or other
/// header of theirs, and no `locals` (the hooks filled those for that visitor), and `platform` names no visitor; it
/// keeps the request's public routing inputs, as TS does: the URL and params, its locale and typed query.
/// `ty`: the codec type an endpoint's copy is written in (its `Accept`).
fn shared_ctx(ctx: &Arc<Ctx>, platform: Arc<dyn Platform>, endpoint: bool, ty: Option<&str>) -> Arc<Ctx> {
    let mut parts = http::Request::new(()).into_parts().0;
    if let Some(v) = ty.and_then(|t| HeaderValue::from_str(t).ok()) {
        parts.headers.insert(header::ACCEPT, v);
    }
    if !endpoint {
        parts.headers.insert(header::ACCEPT, HeaderValue::from_static("text/html"));
        parts.headers.insert(d::PRERENDER_HEADER, HeaderValue::from_static("1"));
    }
    let mut fresh = Ctx::new(parts, ctx.url.clone(), Body::Empty, platform);
    fresh.store = ctx.store.clone();
    fresh.regenerating.clone_from(&ctx.regenerating);
    fresh.cache_index.clone_from(&ctx.cache_index);
    fresh.kv = ctx.kv.clone();
    fresh.db = ctx.db.clone();
    fresh.files = ctx.files.clone();
    fresh.named = ctx.named.clone();
    fresh.jobs = ctx.jobs.clone();
    fresh.route_id = ctx.route_id.clone();
    fresh.locale.clone_from(&ctx.locale);
    fresh.resolution.clone_from(&ctx.resolution);
    fresh.search = ctx.search.clone();
    Arc::new(fresh).with_params(ctx.params.clone())
}
