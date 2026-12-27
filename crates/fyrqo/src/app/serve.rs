//! A request past the hooks of the app: the route that answers it, what that route asks, its handler, and what is done
//! with the answer. Most routes ask for little of it, and [`Way`] says for each what: the rest is passed by.

use super::routing::{self, Found};
use super::{
    AfterFn, Check, CtxCredentials, ENDPOINT_METHODS, Inner, Leaf, LoadFn, Route, answers, asked_method, before_result,
    checks_of, hand_back, is_form, refused_post, set_header, vary_on, wants_page,
};
use crate::answers::decision;
use crate::defaults as d;
use crate::error::unless_panic;
use crate::js::Value;
use crate::router::Params;
use crate::spec::RouteRules;
use crate::timing::Phase;
use crate::{Body, Ctx, Error, Response, Result};
use futures_util::TryStreamExt;
use http::{HeaderMap, HeaderValue, Method, header};
use std::sync::Arc;

/// Which steps have work for a route's page or method. What the build and the config know of it decides, so it is found
/// once: a request goes past the others without a look.
#[derive(Clone, Copy, Default)]
pub(crate) struct Way {
    /// Its query has a schema.
    search: bool,
    /// Something may refuse the request before the handler: a rate limit, a credential to show, a size, a plugin, a
    /// guard, a `before` hook.
    asks: bool,
    /// The handler's input or answer is looked at: a schema, codecs, `cache`.
    checks: bool,
    /// Something is done with the answer: an `after` hook, a plugin, a header that says what it depends on.
    ends: bool,
}

/// What a route's checks said.
enum Asked {
    /// One of them answered.
    Answer(Response),
    /// The request may go on. `gated`: something could have refused it.
    In { gated: bool },
}

impl Inner {
    /// The [`Way`] of a route's page (`page`), or of one of its methods, with these rules.
    pub(super) fn way(&self, route: &Route, page: bool, method: &str, rules: &RouteRules) -> Way {
        let op = self.operations.get(method, route).filter(|_| answers(route, method));
        let limits = rules.rate_limit.is_some() || self.options.rate_limit.as_ref().is_some_and(|all| !all.is_empty());
        let asked = |page: bool| {
            let Leaf { guard, before, .. } = Leaf::of(route, page);
            !checks_of(&self.before, &route.layouts, guard, before).is_empty()
        };
        let after = |page: bool| !Leaf::of(route, page).after.is_empty();
        let both = |has: &dyn Fn(bool) -> bool| has(true) || has(false);
        #[cfg(feature = "security-headers")]
        let watched = self.monitor.is_some();
        #[cfg(not(feature = "security-headers"))]
        let watched = false;
        Way {
            search: self.operations.get("SEARCH", route).is_some(),
            asks: limits
                || rules.body_limit.is_some()
                || !self.plugins.is_empty()
                || (!page && self.credentials_of(route, method).is_some())
                || both(&asked),
            checks: op.is_some() || self.codecs.is_some() || rules.cache.is_some(),
            ends: !self.after.is_empty()
                || route.layouts.iter().any(|l| !l.after.is_empty())
                || both(&after)
                || !self.plugins.is_empty()
                || op.is_some_and(|op| op.op.deprecation.is_some() || op.op.sunset.is_some())
                || self.options.api.as_ref().is_some_and(|api| api.version.is_some())
                || (route.page.is_some() && (self.i18n.is_some() || answers(route, "GET")))
                || watched,
        }
    }

    pub(super) async fn dispatch(self: &Arc<Self>, base: Arc<Ctx>) -> Response {
        if let Some((name, channel)) = self.channel_at(&base.url.pathname, &*base.platform) {
            let ctx = base.routed(Params::new(), Some(routing::channel_id(&name)));
            let answer = Box::pin(self.open_channel(&ctx, &name, &channel)).await;
            hand_back(&ctx, &base);
            return answer;
        }
        if let Some(b) = self.builtin_at(&base.method, &base.url.pathname) {
            return Self::with_set(super::builtin(b), &base);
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
        let by = self.answer_by(&route, &ctx, versioned);
        // A panic of the app's code gets the error page, and `handleError` hears of it, as of what TypeScript throws.
        let served = {
            let serving = std::pin::pin!(unless_panic("the route", self.serve_route(&route, &ctx, by.way)));
            self.within_timeout(&by.rules, &ctx, serving).await
        };
        let response = match served {
            Ok(response) if !by.way.ends => response,
            served => Box::pin(self.ended(&route, &ctx, served)).await,
        };
        if let Some(before) = &before {
            hand_back(&ctx, before);
        }
        response
    }

    /// A route's answer, or the error page in its place, past everything that is done with it.
    async fn ended(self: &Arc<Self>, route: &Arc<Route>, ctx: &Arc<Ctx>, served: Result<Response>) -> Response {
        // A page and an endpoint at one URL: `Accept` picks the answer, an error too, so caches must key on it.
        let read = matches!(ctx.method, Method::GET | Method::HEAD);
        let negotiated = read && route.page.is_some() && answers(route, "GET");
        let keyed = |r: Response| if negotiated { vary_on(r, "Accept") } else { r };
        let failed = async |e: Error| keyed(self.from_thrown(e, ctx, Some(route)).await);
        let response = match served {
            Ok(r) => keyed(r),
            Err(e) => failed(e).await,
        };
        let response = self.endpoint_answer(route, ctx, response);
        // `after` hooks, on any answer (error pages too): the route's, the layouts' innermost first, the global ones.
        let own = Leaf::of(route, wants_page(route, ctx)).after;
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
            let leaving = self.leave_plugins(route, ctx, response);
            response = match unless_panic("a plugin's `after` hook", leaving).await {
                Ok(r) => r,
                Err(e) => failed(e).await,
            };
        }
        if let Some(i) = &self.i18n
            && wants_page(route, ctx)
        {
            crate::i18n::mark_page(&i.options, ctx, &mut response);
        }
        // `security.report`: which route's inventory the page is compared with, on whatever response the hooks gave.
        #[cfg(feature = "security-headers")]
        if self.monitor.is_some() {
            response.extensions_mut().insert(crate::inventory::Routed(Arc::from(route.pattern.as_str())));
        }
        response
    }

    /// An endpoint's answer, whatever gave it (the handler, a hook, a guard, an error): its operation's
    /// `Deprecation` and `Sunset` where it set none, and `Vary` on the version header when `api.version` picks
    /// endpoints by it. A page's answer gets neither.
    fn endpoint_answer(&self, route: &Route, ctx: &Ctx, mut r: Response) -> Response {
        if route.endpoint.is_none() || wants_page(route, ctx) {
            return r;
        }
        let method = asked_method(ctx);
        if let Some(op) = self.operations.get(method, route).filter(|_| answers(route, method)).map(|v| &v.op) {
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

    /// The credentials an endpoint's method names, whoever checks them (`security`, else `api.defaultSecurity`); `None`
    /// when it names none.
    fn credentials_of<'a>(&'a self, route: &'a Route, method: &str) -> Option<&'a [String]> {
        if !answers(route, method) {
            return None;
        }
        let op = self.operations.get(method, route).map(|v| &v.op);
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

    async fn serve_route(self: &Arc<Self>, route: &Arc<Route>, ctx: &Arc<Ctx>, way: Way) -> Result<Response> {
        if way.search
            && let Some(r) = self.parse_search(route, ctx)
        {
            return Ok(r);
        }
        let wants_page = wants_page(route, ctx);
        if wants_page
            && ctx.resolution.is_some()
            && let Some(response) = Box::pin(self.locale_response(ctx)).await
        {
            return Ok(response);
        }
        if route.endpoint.is_none() && ctx.method != Method::GET && ctx.method != Method::HEAD {
            let action = route.page.as_ref().is_some_and(|p| p.action.is_some());
            if !action || ctx.method != Method::POST {
                let allow = if action { "GET, HEAD, POST" } else { "GET, HEAD" };
                return Err(ctx.refusal(405, "Method Not Allowed", &[("allow", allow)]));
            }
        }
        // A form posted to an endpoint is asked where it comes from.
        let form = !wants_page && route.endpoint.is_some() && is_form(&ctx.method, &ctx.headers);
        let gated = if way.asks || form {
            match Box::pin(self.asked(route, ctx, wants_page, form)).await? {
                Asked::Answer(r) => return Ok(r),
                Asked::In { gated } => gated,
            }
        } else {
            ctx.access.enter();
            false
        };
        let rules = self.rules_of(route, ctx);
        // `export const idempotent`: a repeated `Idempotency-Key` gets the first answer.
        let idempotent = Leaf::of(route, wants_page).idempotent;
        let scope = || {
            let who = ctx.known_session_id().or_else(|| ctx.platform.client_address()).unwrap_or_default();
            format!("{}:{who}", route.id)
        };
        if let Some(endpoint) = route.endpoint.as_ref().filter(|_| !wants_page) {
            let method = asked_method(ctx);
            if endpoint.handlers.contains_key(method) {
                // An endpoint `api.version` picked is answered for this request alone: the cache keys on the URL.
                let by_url = rules.revalidate.is_some() && ctx.paths().versioned.is_none();
                if by_url && let Some(cached) = self.cached_route(route, ctx, rules, true, gated) {
                    return Box::pin(self.from_cache(cached)).await;
                }
                // Headers the hooks set (a rotated session cookie…) go on the endpoint's answer too.
                let r = match (idempotent, &ctx.kv) {
                    (Some(ttl), Some(kv)) => {
                        let run = || self.call_endpoint(route, ctx, method, way);
                        Box::pin(self.replay.once(ctx, kv.as_ref(), &scope(), ttl, run)).await?
                    }
                    _ => self.call_endpoint(route, ctx, method, way).await?,
                };
                return Ok(Self::with_set(self.watched(r, ctx), ctx));
            }
            return Err(no_method(route, ctx));
        }
        if route.page.is_some() {
            if let Some(cached) = self.cached_route(route, ctx, rules, false, gated) {
                return Box::pin(self.from_cache(cached)).await;
            }
            if let (Some(ttl), Some(kv)) = (idempotent, &ctx.kv) {
                let run = || self.render_page(route, ctx, HeaderMap::new());
                return Box::pin(self.replay.once(ctx, kv.as_ref(), &scope(), ttl, run)).await;
            }
            // Its future is far larger than an endpoint's (`answer.rs`).
            return Box::pin(self.render_page(route, ctx, HeaderMap::new())).await;
        }
        Err(ctx.refusal(405, "Method Not Allowed", &[]))
    }

    /// What a route asks before its page or handler, in the order in which a request meets it. `form`: a form was
    /// posted to an endpoint.
    async fn asked(&self, route: &Arc<Route>, ctx: &Arc<Ctx>, wants_page: bool, form: bool) -> Result<Asked> {
        let rules = self.rules_of(route, ctx);
        // Rate limits first: a refused request runs nothing of the app.
        if let Some(limited) = self.rate_limited(&self.limits_of(ctx, rules), &route.id, ctx).await? {
            if let Ok(mut h) = ctx.shared.out_headers.lock() {
                crate::builtins::append(&mut h, &limited);
            }
            let wait = limited.retry_after.unwrap_or(1).to_string();
            return Err(ctx.refusal(429, "Too Many Requests", &[("retry-after", &wait)]));
        }
        // A missing credential is a 401 before the guards and hooks that would verify it, and before `bodyLimit`:
        // both read headers only, and a client that may not call the operation learns nothing of its limits (as
        // Fastify, whose auth runs in `onRequest`, before the body is parsed and its limit checked).
        let credentials = if wants_page { None } else { self.credentials_of(route, asked_method(ctx)) };
        if let Some(r) = credentials.and_then(|names| self.unauthorized(names, route, ctx)) {
            return Ok(Asked::Answer(Self::with_set(r, ctx)));
        }
        // A form posted to an endpoint from another site (CSRF; JSON can't be sent cross-site without CORS) next: it
        // carries the visitor's cookies, so it passes the 401 when the scheme is a cookie. Like the 401 it reads
        // headers only, so it is refused before its body is read and before any guard or hook of the app runs.
        if form && refused_post(&self.options, ctx, &self.trusted) {
            ctx.audit("csrf.refused", Value::object([("path", Value::str(ctx.url.pathname.as_str()))]));
            return Err(ctx.refusal(403, "Cross-site form submission", &[]));
        }
        if Self::over_body_limit(rules, ctx) {
            return Err(ctx.too_large());
        }
        let entered = self.enter_plugins(rules, ctx).await?;
        if let Some(r) = entered.answer {
            return Ok(Asked::Answer(r));
        }
        let Leaf { guard, before, .. } = Leaf::of(route, wants_page);
        let checks = checks_of(&self.before, &route.layouts, guard, before);
        if checks.iter().any(|check| matches!(check, Check::Guard(_))) {
            ctx.guarded();
        }
        ctx.access.enter();
        if let Some(r) = self.ask(route, &checks, ctx).await? {
            return Ok(Asked::Answer(Self::with_set(r, ctx)));
        }
        // What may refuse a request comes before the cache, and a cache in front of the app asks none of it.
        Ok(Asked::In { gated: entered.asked || credentials.is_some() || !checks.is_empty() })
    }

    /// The route's `search` schema (the page's, else the endpoint's), from operations.json: sets `ctx.search`, or
    /// the 400 of a search that does not match it.
    pub(super) fn parse_search(&self, route: &Route, ctx: &Arc<Ctx>) -> Option<Response> {
        let op = self.operations.get("SEARCH", route)?;
        let strict = matches!(self.options.invalid_search, Some(crate::spec::AppOptionsInvalidSearch::Status400));
        match crate::schema::search_with(&op.op, ctx, strict, op.program.query) {
            Ok(v) => {
                let _ = ctx.search.set(v);
                None
            }
            Err(issues) => Some(Self::with_set(crate::schema::invalid(&issues), ctx)),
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
        if !matches!(response.body(), Body::Stream(_)) {
            return response;
        }
        let (app, ctx, status) = (self.clone(), ctx.clone(), response.status().as_u16());
        let told = move |e: &crate::body::BoxError| {
            app.report(&e.to_string(), &ctx, "stream", status, "an answer broke off half-way");
        };
        response.map(|body| body.through(|chunks| chunks.inspect_err(told)))
    }

    /// An endpoint's handler for `method`, after its `route()` input is validated; with its `cache` when the
    /// handler set no `Cache-Control`.
    pub(super) async fn call_endpoint(
        self: &Arc<Self>,
        route: &Route,
        ctx: &Arc<Ctx>,
        method: &str,
        way: Way,
    ) -> Result<Response> {
        let endpoint = route.endpoint.as_ref().ok_or_else(crate::not_found)?;
        let f = endpoint.handlers.get(method).ok_or_else(crate::not_found)?;
        if way.checks
            && let Some(refused) = Box::pin(self.read_input(route, ctx, method)).await?
        {
            return Ok(refused);
        }
        let r = ctx.timed(Phase::Handler, f(ctx.clone())).await?;
        if way.checks { Box::pin(self.looked_over(route, ctx, method, r)).await } else { Ok(r) }
    }

    /// `ctx.input`, when the method has a schema: `Some` answers a request that does not match it.
    async fn read_input(&self, route: &Route, ctx: &Arc<Ctx>, method: &str) -> Result<Option<Response>> {
        if let Some(c) = &self.codecs {
            let _ = ctx.codecs.set(c.clone());
        }
        let Some(op) = self.operations.get(method, route) else { return Ok(None) };
        let read = crate::schema::read_input_coded(&op.op, ctx, self.codecs.as_deref(), &op.program);
        let (input, issues, _) = Box::pin(read).await?;
        if !issues.is_empty() {
            return Ok(Some(Self::with_set(crate::schema::invalid(&issues), ctx)));
        }
        let _ = ctx.input.set(input);
        Ok(None)
    }

    /// What a handler gave, as it goes out.
    async fn looked_over(&self, route: &Route, ctx: &Arc<Ctx>, method: &str, mut r: Response) -> Result<Response> {
        // Data rather than a `Response` (`codecs`): written by `Accept`.
        if let Some(codecs) = self.codecs.as_deref() {
            r = crate::codec::answer(codecs, ctx.header("accept"), r)?;
        }
        // One the handler or a hook set through `ctx` counts as well.
        if let Some(cache) = &self.rules_of(route, ctx).cache
            && !r.headers().contains_key(header::CACHE_CONTROL)
            && !ctx.shared.out_headers.lock().is_ok_and(|h| h.contains_key(header::CACHE_CONTROL))
        {
            set_header(r.headers_mut(), "cache-control", cache);
        }
        // Response validation: `operations.json` has response schemas only when the build checks responses.
        if let Some(op) = self.operations.get(method, route).filter(|o| o.op.responses.is_some())
            && ctx.method != Method::HEAD
        {
            let operation = format!("{method} {}", route.pattern);
            r = Box::pin(crate::schema::response_with(&op.op, &operation, r, &op.program)).await;
        }
        Ok(r)
    }
}

/// The 405 of an endpoint without a handler for the method asked, and what it does answer.
fn no_method(route: &Route, ctx: &Ctx) -> Error {
    // A page beside it answers what the endpoint does not.
    let by_page = |m: &str| route.page.as_ref().is_some_and(|p| m == "GET" || (m == "POST" && p.action.is_some()));
    let answered = |m: &&str| answers(route, m) || by_page(m);
    let allow: Vec<&str> = ENDPOINT_METHODS.iter().copied().filter(answered).collect();
    ctx.refusal(405, "Method Not Allowed", &[("allow", &allow.join(", "))])
}
