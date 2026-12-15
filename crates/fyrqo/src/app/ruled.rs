//! Route rules (RFC 0019 §7) on a request, like `packages/fyrqo/src/server/rules.ts`: which rules answer it, its body
//! limit and timeout, and what they put on the answer (the route's headers, CORS, the CDN's tags).

use super::{Inner, Route, wants_page};
use crate::spec::{HeaderRule, NamedRateLimit, RouteRules, RuleRevalidate, Toggle};
use crate::{Ctx, Platform, Response, Result};
use http::{HeaderMap, HeaderValue, Method};
use std::sync::Arc;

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
    });
    out.cache.clone_from(cache);
    Some(out)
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
    pub(super) fn rules_at(&self, route: Option<&Route>, page: bool, method: &str, path: &str) -> RouteRules {
        let own = route.and_then(|r| own_rules(r, page, method));
        crate::rules::effective(&self.base_rules(), self.options.rules.as_deref().unwrap_or(&[]), path, own.as_ref())
    }

    /// The rules of this routed request, kept on it (its copies share them) for its body and its answer.
    pub(super) fn rules_of(&self, route: &Route, ctx: &Ctx) -> Arc<RouteRules> {
        if let Some(r) = ctx.rules.get() {
            return r.clone();
        }
        let page = wants_page(route, ctx) || route.endpoint.is_none();
        let method = if ctx.method == Method::HEAD { "GET".to_string() } else { ctx.method.to_string() };
        let rules = Arc::new(self.rules_at(Some(route), page, &method, &ctx.url.pathname));
        let _ = ctx.rules.set(rules.clone());
        ctx.rules.get().cloned().unwrap_or(rules)
    }

    /// The CORS a preflight gets: its path's, and the route's for the method it asks about. Under `api.version`, the
    /// route a request with these headers gets: a browser's preflight has no version header, so the default version's.
    pub(super) fn preflight_cors(
        &self,
        path: &str,
        headers: &HeaderMap,
        platform: &dyn Platform,
    ) -> Option<crate::spec::CorsOptions> {
        let asked = headers.get("access-control-request-method").and_then(|v| v.to_str().ok()).unwrap_or("");
        let asked = asked.to_ascii_uppercase();
        let found = self
            .version_pick(path, |h| headers.get(h).and_then(|v| v.to_str().ok()), platform)
            .or_else(|| self.matcher.find(path).ok().flatten());
        let route = found.map(|(r, _)| r.clone());
        let page = route.as_ref().is_none_or(|r| r.endpoint.as_ref().is_none_or(|e| !e.handlers.contains_key(&asked)));
        let rules = self.rules_at(route.as_deref(), page, &asked, path);
        rules.cors.as_ref().and_then(Toggle::on).cloned()
    }

    /// `bodyLimit`: a request whose `Content-Length` is over it gets the 413 before anything of the app reads it (a
    /// body without one is cut at the limit when read, `ctx.bytes()`).
    pub(super) fn over_body_limit(rules: &RouteRules, ctx: &Ctx) -> Option<Response> {
        let limit = rules.body_limit?;
        let length = ctx.header("content-length")?.trim().parse::<u64>().ok()?;
        (length > limit).then(|| {
            let mut r = crate::text("Payload Too Large", 413);
            let h = r.headers_mut();
            h.insert(http::header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
            h.insert(http::header::CONNECTION, HeaderValue::from_static("close"));
            r
        })
    }

    /// `run`, or the 504 error page past the route's `timeout`.
    pub(super) async fn within_timeout(
        self: &Arc<Self>,
        rules: &RouteRules,
        ctx: &Arc<Ctx>,
        route: &Route,
        run: impl Future<Output = Result<Response>>,
    ) -> Result<Response> {
        let Some(ms) = rules.timeout else { return run.await };
        match super::race(run, ctx.platform.sleep(ms)).await {
            Some(answer) => answer,
            None => Ok(self.from_thrown(crate::error(504, "Gateway Timeout"), ctx, Some(route)).await),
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
    let name = crate::cdn::tag_header(cdn);
    if tags.is_empty() || r.status() == http::StatusCode::SWITCHING_PROTOCOLS || r.headers().contains_key(name) {
        return r;
    }
    if let (Ok(k), Ok(v)) = (http::HeaderName::try_from(name), HeaderValue::from_str(&tags)) {
        r.headers_mut().insert(k, v);
    }
    r
}
