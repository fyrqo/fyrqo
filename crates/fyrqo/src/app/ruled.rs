//! Route rules (RFC 0019 §7) on a request, like `packages/fyrqo/src/server/rules.ts`: which rules answer it, its body
//! limit and timeout, and what they put on the answer (the route's headers, CORS, the CDN's tags).

use super::way::Way;
use super::{Inner, Route, wants_page};
use crate::paths::RequestPath;
use crate::spec::{
    HeaderRule, NamedRateLimit, RateLimitKey, RateLimitRule, RouteRules, RuleRevalidate, RulesByPath, Toggle,
};
use crate::{Ctx, Platform, Response, Result, Value};
use http::HeaderMap;
use std::sync::Arc;

/// What answers a request, once routed.
pub(crate) struct AnsweredBy {
    pub rules: Arc<RouteRules>,
    /// The path of the version that answers it (`/v2/users`), when `api.version` picked it.
    pub versioned: Option<String>,
    /// The steps that these rules and the route have work for.
    pub way: Way,
}

impl AnsweredBy {
    /// By rules that no route has.
    pub fn with(rules: Arc<RouteRules>) -> AnsweredBy {
        AnsweredBy { rules, versioned: None, way: Way::default() }
    }
}

/// The `cache` of rules, where it keeps answers out of shared caches: that holds for an error as well.
pub(super) fn kept_from_caches(rules: &RouteRules) -> Option<&str> {
    rules.cache.as_deref().filter(|cache| crate::cache::not_shared(Some(cache)))
}

impl Ctx {
    /// What answers this request, once routed.
    pub(super) fn answered_by(&self) -> Option<&AnsweredBy> {
        self.answered_as.as_deref().or_else(|| self.shared.made()?.answered_by.get())
    }

    /// The paths that the config's rules match this request by.
    pub(super) fn paths(&self) -> RequestPath<'_> {
        let versioned = self.answered_by().and_then(|a| a.versioned.as_deref());
        RequestPath { asked: self.path(), versioned }
    }

    /// `bodyLimit` of the rules that answer this request.
    pub(crate) fn body_limit(&self) -> Option<usize> {
        self.answered_by().and_then(|a| a.rules.body_limit).and_then(|n| usize::try_from(n).ok())
    }
}

/// A route's rules as its page and its methods have them, for an app whose config has none by path: the same for every
/// request. A copy of a route starts without: it can get other rules.
#[derive(Default)]
pub struct Ruled {
    rules: [std::sync::OnceLock<(Arc<RouteRules>, Way)>; 2 + super::ENDPOINT_METHODS.len()],
    /// The route's name, as every request of it has it.
    id: std::sync::OnceLock<Arc<str>>,
    operations: std::sync::OnceLock<ByMethod>,
    /// How long its answers compute.
    pub(super) long: super::long::Long,
}

/// What the build knows of a route's methods (`operations.json`).
pub(super) type ByMethod = Arc<[(String, crate::schema::compiled::Prepared)]>;

impl Clone for Ruled {
    fn clone(&self) -> Ruled {
        Ruled::default()
    }
}

impl Ruled {
    pub(super) fn id(&self, pattern: &str) -> Arc<str> {
        self.id.get_or_init(|| Arc::from(pattern)).clone()
    }

    pub(super) fn operations(&self, find: impl FnOnce() -> Option<ByMethod>) -> &ByMethod {
        self.operations.get_or_init(|| find().unwrap_or_else(|| Arc::new([])))
    }

    fn of(&self, page: bool, method: &str) -> Option<&std::sync::OnceLock<(Arc<RouteRules>, Way)>> {
        let place = match (page, method) {
            (true, "POST") => 0,
            (true, _) => 1,
            _ => 2 + super::ENDPOINT_METHODS.iter().position(|m| *m == method)?,
        };
        self.rules.get(place)
    }
}

/// Builds a route's rules from the JSON the build wrote (`r.rules = fyrqo::app::rule_set(…)`).
#[must_use]
pub fn rule_set(json: &str) -> crate::spec::RouteRuleSet {
    serde_json::from_str(json).unwrap_or_default()
}

/// A route's own rules for its page (`page`; its `action` for a POST) or one method: the build's, else those of its
/// module's fields (an app made by hand: `rate_limit`, `revalidate`, `cache`).
fn own_rules(route: &Route, page: bool, method: &str) -> Option<RouteRules> {
    let built = match (page, method) {
        (true, "POST") => route.rules.action.as_ref().or(route.rules.page.as_ref()),
        (true, _) => route.rules.page.as_ref(),
        (false, _) => route.rules.methods.get(method),
    };
    if let Some(r) = built {
        return Some(r.clone());
    }
    let (rate_limit, revalidate, cache) = match (&route.endpoint, &route.page) {
        (Some(e), _) if !page => (&e.rate_limit, &e.revalidate, &e.cache),
        (_, Some(p)) => (&p.rate_limit, &p.revalidate, &p.cache),
        _ => return None,
    };
    let mut out = RouteRules::default();
    let mut from = |key: &str| out.from.insert(key.to_string(), route.id.clone());
    if rate_limit.is_some() {
        from("rateLimit");
    }
    if revalidate.is_some() {
        from("revalidate");
    }
    if cache.is_some() {
        from("cache");
    }
    out.rate_limit = rate_limit.clone().map(|rule| NamedRateLimit { name: route.id.clone(), rule });
    out.revalidate = revalidate.as_ref().map(|r| RuleRevalidate {
        after: r.after,
        every: r.every,
        stale: r.stale.map(Toggle::On),
        tags: r.tags.clone(),
        query: r.query.clone(),
    });
    out.cache.clone_from(cache);
    Some(out)
}

/// The `revalidate.query` lists of an app's rules: what its cached copies can be counted by.
pub(super) fn query_lists(routes: &[Route], paths: &[RulesByPath]) -> Vec<Vec<String>> {
    let own = routes.iter().flat_map(|r| [own_rules(r, true, "GET"), own_rules(r, false, "GET")]).flatten();
    paths.iter().map(|p| p.rules.clone()).chain(own).filter_map(|rules| rules.revalidate?.query).collect()
}

impl Inner {
    /// What every request's rules start from: `backend.cors`.
    fn base_rules(&self) -> RouteRules {
        let mut base = RouteRules::default();
        if let Some(c) = self.options.cors_options() {
            base.cors = Some(Toggle::On(c.clone()));
            base.from.insert("cors".into(), "backend.cors".into());
        }
        base
    }

    /// The rules at `path` for `route`'s page or `method` (none: the path's alone).
    pub(super) fn rules_at(
        &self,
        route: Option<&Route>,
        page: bool,
        method: &str,
        path: RequestPath<'_>,
    ) -> RouteRules {
        self.rules_in(route.and_then(|r| own_rules(r, page, method)).as_ref(), path)
    }

    /// The rules of an answer that no route gave: the same at every path when the config has none by path.
    pub(super) fn rules_elsewhere(&self, path: &str) -> Arc<RouteRules> {
        let make = || {
            let mode = crate::paths::slash_mode(self.options.trailing_slash);
            let canonical = crate::paths::canonical_path(path, mode);
            Arc::new(self.rules_at(None, true, "", canonical.as_str().into()))
        };
        if self.options.rules.as_ref().is_none_or(Vec::is_empty) {
            self.elsewhere.get_or_init(make).clone()
        } else {
            make()
        }
    }

    /// The rules at `path` of a route or a folder with these of its own.
    pub(super) fn rules_in(&self, own: Option<&RouteRules>, path: RequestPath<'_>) -> RouteRules {
        crate::rules::effective(&self.base_rules(), self.options.rules.as_deref().unwrap_or(&[]), path, own)
    }

    /// The rate limits a request counts against: the app's for its path, then the one of its own rules.
    pub(super) fn limits_of(&self, ctx: &Ctx, rules: &RouteRules) -> Vec<(String, RateLimitRule)> {
        let mut limits = crate::builtins::matching_rules(self.options.rate_limit.as_ref(), ctx.paths());
        limits.extend(rules.rate_limit.iter().map(|r| (r.name.clone(), r.rule.clone())));
        limits
    }

    /// Counts a request against these limits. Their headers go on its answer; for one past any of them they are given,
    /// with the time to wait.
    pub(super) async fn rate_limited(
        &self,
        limits: &[(String, RateLimitRule)],
        route: &str,
        ctx: &Ctx,
    ) -> Result<Option<crate::builtins::Limited>> {
        let Some(kv) = ctx.kv.as_ref().filter(|_| !limits.is_empty()) else { return Ok(None) };
        let who = |key: &RateLimitKey| crate::visitor::limited_by(ctx, key);
        let limited = crate::builtins::check_in(&self.counts, limits, kv.as_ref(), who, ctx.platform.now_ms()).await?;
        if limited.retry_after.is_some() {
            ctx.audit("rate.limited", Value::object([("route", Value::str(route))]));
            return Ok(Some(limited));
        }
        if let Ok(mut h) = ctx.shared.out_headers.lock() {
            crate::builtins::append(&mut h, &limited);
        }
        Ok(None)
    }

    /// The rules of this routed request, kept on it (its copies share them) for its body and its answer.
    pub(super) fn rules_of<'a>(&self, route: &Route, ctx: &'a Ctx) -> &'a RouteRules {
        &self.answer_by(route, ctx, None).rules
    }

    /// What answers a request that `route` answers, at `versioned` when `api.version` picked it.
    pub(super) fn answer_by<'a>(&self, route: &Route, ctx: &'a Ctx, versioned: Option<String>) -> &'a AnsweredBy {
        if let Some(by) = ctx.answered_by() {
            return by;
        }
        ctx.shared.answered_by.get_or_init(|| {
            let page = wants_page(route, ctx) || route.endpoint.is_none();
            let method = super::asked_method(ctx);
            let path = RequestPath { asked: ctx.path(), versioned: versioned.as_deref() };
            let make = || {
                let rules = self.rules_at(Some(route), page, method, path);
                let way = self.way(route, page, method, &rules);
                (Arc::new(rules), way)
            };
            let same = route.ruled.of(page, method).filter(|_| self.options.rules.as_ref().is_none_or(Vec::is_empty));
            let (rules, way) = same.map_or_else(make, |known| known.get_or_init(make).clone());
            AnsweredBy { rules, versioned, way }
        })
    }

    /// Whether the host may name the origins that read this answer (`cors.originsEnv`).
    pub(super) fn asks_host(&self, ctx: &Ctx) -> bool {
        let named = |cors: Option<&crate::spec::CorsOptions>| cors.is_some_and(|c| c.origins_env.is_some());
        named(self.options.cors_options())
            || self.options.rules.as_ref().is_some_and(|rules| !rules.is_empty())
            || ctx.answered_by().is_some_and(|a| named(a.rules.cors.as_ref().and_then(Toggle::on)))
    }

    /// The origins of other sites that may post forms and open channels on this host (`cors.originsEnv`).
    pub(super) fn trusted_on(&self, platform: &dyn Platform) -> std::borrow::Cow<'_, [String]> {
        match self.options.cors_options().filter(|c| c.origins_env.is_some()) {
            Some(cors) => super::trusted_with(&self.options, Some(&crate::builtins::origins_on(cors, platform))).into(),
            None => (&*self.trusted).into(),
        }
    }

    /// The rules of a channel's address on this host.
    pub(super) fn channel_rules_on(&self, platform: &dyn Platform) -> Arc<RouteRules> {
        match self.options.cors_options().filter(|c| c.origins_env.is_some()) {
            Some(_) => Arc::new(super::channel_rules(&self.trusted_on(platform))),
            None => self.channel_rules.clone(),
        }
    }

    /// A form post `app.csrf` refuses: from another site, unless it is turned off (`false`) or the origin is trusted.
    pub(super) fn refused_post(&self, ctx: &Ctx) -> bool {
        self.options.csrf.unwrap_or(crate::defaults::CSRF) && super::cross_site(ctx, &self.trusted_on(&*ctx.platform))
    }

    /// The CORS a preflight gets: its path's, and the route's for the method it asks about. Under `api.version`, the
    /// route a request with these headers gets: a browser's preflight has no version header, so the default version's.
    pub(super) fn preflight_cors(
        &self,
        path: &str,
        headers: &HeaderMap,
        platform: &dyn Platform,
    ) -> Option<crate::spec::CorsOptions> {
        if self.channel_at(path, platform).is_some() {
            return self.channel_rules_on(platform).cors.as_ref().and_then(Toggle::on).cloned();
        }
        let unprefixed = self
            .i18n
            .as_ref()
            .filter(|i| i.options.routing.as_str().starts_with("prefix"))
            .map(|i| crate::i18n::split_prefix(&i.options, path).1);
        let path = unprefixed.as_deref().unwrap_or(path);
        let asked = headers.get("access-control-request-method").and_then(|v| v.to_str().ok()).unwrap_or("");
        let asked = asked.to_ascii_uppercase();
        let found = self.route_at(path, |h| headers.get(h).and_then(|v| v.to_str().ok()), platform).ok().flatten();
        let route = found.as_ref().map(|f| &*f.route);
        let page = route.is_none_or(|r| r.endpoint.as_ref().is_none_or(|e| !e.handlers.contains_key(&asked)));
        let path = RequestPath { asked: path, versioned: found.as_ref().and_then(|f| f.versioned.as_deref()) };
        let rules = self.rules_at(route, page, &asked, path);
        rules.cors.as_ref().and_then(Toggle::on).cloned()
    }

    /// `bodyLimit`: a request whose `Content-Length` is over it gets the 413 before anything of the app reads it (a
    /// body without one is cut at the limit when read, `ctx.bytes()`).
    pub(super) fn over_body_limit(rules: &RouteRules, ctx: &Ctx) -> bool {
        let length = || ctx.header("content-length")?.trim().parse::<u64>().ok();
        rules.body_limit.is_some_and(|limit| length().is_some_and(|length| length > limit))
    }

    /// `run`, or the 504 past the route's `timeout`. Pinned by its caller: it is kept once (`unless_panic` says why).
    pub(super) async fn within_timeout(
        &self,
        rules: &RouteRules,
        ctx: &Ctx,
        run: std::pin::Pin<&mut impl Future<Output = Result<Response>>>,
    ) -> Result<Response> {
        let Some(ms) = rules.timeout else { return run.await };
        match Box::pin(super::race(run, ctx.platform.sleep(ms))).await {
            Some(answer) => answer,
            None => {
                ctx.access.end();
                Err(crate::error(504, "Gateway Timeout"))
            }
        }
    }
}

/// The header rules of an answer: the config's, then the route's own `headers`, which win for the names they set.
pub(super) fn route_header_rules<'a>(
    rules: &'a [HeaderRule],
    own: Option<&RouteRules>,
) -> std::borrow::Cow<'a, [HeaderRule]> {
    let Some(h) = own.and_then(|o| o.headers.as_ref()).filter(|h| !h.set.is_empty() || !h.remove.is_empty()) else {
        return std::borrow::Cow::Borrowed(rules);
    };
    let mut all = rules.to_vec();
    all.push(HeaderRule { path: "/*".into(), set: h.set.clone(), remove: h.remove.clone() });
    std::borrow::Cow::Owned(all)
}

/// The CDN's tag header on a GET answer of a route with `revalidate.tags`, unless the answer has one.
pub(super) fn with_cdn_tags(mut r: Response, cdn: &crate::spec::CdnOptions, own: Option<&RouteRules>) -> Response {
    let tags = own.and_then(|o| o.revalidate.as_ref()).map(|r| r.tags.join(",")).unwrap_or_default();
    let name = crate::builtins::tag_header(cdn);
    if tags.is_empty() || r.status() == http::StatusCode::SWITCHING_PROTOCOLS || r.headers().contains_key(name) {
        return r;
    }
    if let (Ok(k), Some(v)) = (http::HeaderName::try_from(name), crate::response::header_value(&tags)) {
        r.headers_mut().insert(k, v);
    }
    r
}
