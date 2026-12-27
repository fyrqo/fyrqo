//! One request, from its parts to its answer: its address and context, its session, and what goes on every answer. What
//! the app does in between is `Inner::handle`'s.
//!
//! The future of a request is as large as what may be kept at any one of its waits, and each request makes and moves all
//! of it. So plain functions make what is kept, and what most requests never wait for has a box of its own.

use super::{App, Inner, NAV, cron, header_str, kept_headers, ruled, slash_redirect};
use crate::builtins::{is_preflight, preflight, with_cors};
use crate::defaults as d;
use crate::paths::RequestPath;
use crate::response::redirect;
use crate::session::{SessionConfig, State};
use crate::{Body, Ctx, Error, Platform, Request, Response, Url};
use http::request::Parts;
use http::{HeaderMap, Method, StatusCode, header};
use std::sync::atomic::Ordering::Relaxed;
use std::sync::{Arc, Mutex};

/// What the answer is finished with. The app has the context by then.
struct Kept {
    method: Method,
    /// The request's headers that its answer goes by.
    headers: HeaderMap,
    /// The origin asked, for a request of the client router.
    nav_origin: Option<String>,
    path: String,
    shared: Arc<crate::ctx::Common>,
    nonce: Option<Arc<str>>,
    observed: Option<Arc<crate::timing::Observed>>,
    /// For what is measured, and for what goes on after the answer.
    platform: Option<Arc<dyn Platform>>,
}

/// A request's session, until its answer is there.
struct Session {
    config: SessionConfig,
    state: Arc<Mutex<State>>,
    /// In seconds: when it was read.
    now: i64,
}

/// What the session says of an answer.
#[derive(Default)]
struct Visitor {
    /// The answer has the session's cookie: it is this visitor's alone, and no rule lets a cache keep it.
    personal: bool,
    /// The visitor has another session than before.
    other: bool,
    own: bool,
}

impl App {
    pub(super) async fn answer(
        &self,
        request: Request,
        platform: Arc<dyn Platform>,
        sent: Option<crate::beside::Sent>,
    ) -> Response {
        if (self.inner.life.any() || self.inner.init.is_some())
            && let Some(unavailable) = Box::pin(self.begin(&platform)).await
        {
            return unavailable;
        }
        let inner = &self.inner;
        let (mut parts, body) = request.into_parts();
        crate::http_rules::one_line_each(&mut parts.headers);
        if let Some(answer) = inner.preflight(&parts, &*platform) {
            return answer;
        }
        let mut url = address(&parts);
        if inner.jobs.is_some()
            && url.pathname == d::JOBS_CRON_PATH
            && let Some(r) = Box::pin(cron(inner.jobs.as_ref(), &url, &parts.headers, &platform)).await
        {
            return r;
        }
        // `app.trailingSlash`: the 308 is answered where the page would be (header rules and the session's cookie
        // apply), and routes see the path without its slash.
        let nav_origin = parts.headers.contains_key(&NAV).then(|| url.origin());
        let slash = slash_redirect(&mut url, crate::paths::slash_mode(inner.options.trailing_slash));
        let mut ctx = inner.context(parts, url, body, platform, sent);
        let options = inner.options.session.as_ref().filter(|_| cfg!(feature = "sessions"));
        let session = match (options, Arc::get_mut(&mut ctx)) {
            (Some(options), Some(ctx)) => Box::pin(inner.open_session(options, ctx)).await,
            _ => Ok(None),
        };
        let kept = inner.kept(&ctx, nav_origin);
        let (session, unread) = match session {
            Ok(session) => (session.map(|session| (session, ctx.clone())), None),
            Err(e) => (None, Some(e)),
        };
        let mut answer = match (slash, unread) {
            (Some(to), _) => redirect(&to, 308),
            (None, Some(e)) => Box::pin(inner.failed(e, &ctx)).await,
            (None, None) => inner.handle(ctx).await,
        };
        let mut visitor = Visitor { own: kept.shared.own.load(Relaxed), ..Visitor::default() };
        if let Some((session, ctx)) = session {
            (answer, visitor) = Box::pin(inner.close_session(&session, &ctx, answer, visitor)).await;
        }
        inner.finished(kept, answer, &visitor)
    }

    /// Hosts that never called `start` or `init` (Workers, tests) run them with the first request, and again with the
    /// next one after a failure: `Some` is the answer to a request that found them failing.
    async fn begin(&self, platform: &Arc<dyn Platform>) -> Option<Response> {
        let (life, init) = (&self.inner.life_started, &self.inner.started);
        let on_start = || self.run_start(platform.env_value());
        let on_init = || self.run_init(platform.env_value());
        if (self.inner.life.any() && !life.before(platform, "", on_start).await)
            || (self.inner.init.is_some() && !init.before(platform, "[fyrqo] init failed: ", on_init).await)
        {
            let mut r = crate::schema::error_json(503, "Service Unavailable");
            r.headers_mut().insert(header::RETRY_AFTER, d::START_RETRY_AFTER.into());
            return Some(r);
        }
        None
    }
}

/// The address a request asks for.
fn address(parts: &Parts) -> Url {
    let authority = parts.uri.authority().map(http::uri::Authority::as_str);
    let host = authority.or_else(|| header_str(&parts.headers, header::HOST)).unwrap_or("localhost");
    let mut url = Url::new(parts.uri.scheme_str().unwrap_or("http"), host, target(parts));
    if url.pathname.contains('%') {
        url.pathname = crate::paths::normalized_path(&url.pathname);
    }
    url
}

fn target(parts: &Parts) -> &str {
    parts.uri.path_and_query().map_or("/", |p| p.as_str())
}

impl Inner {
    /// The answer to a preflight: it gets its path's CORS, and the route's for the method it asks about.
    fn preflight(&self, parts: &Parts, platform: &dyn Platform) -> Option<Response> {
        if !is_preflight(&parts.method, &parts.headers) {
            return None;
        }
        let mode = crate::paths::slash_mode(self.options.trailing_slash);
        let path = crate::paths::canonical_path(parts.uri.path(), mode);
        self.preflight_cors(&path, &parts.headers, platform).map(|c| preflight(&parts.headers, &c))
    }

    /// The context of a request, before its session is known. It is made where it stays: nothing moves it after.
    fn context(
        &self,
        parts: Parts,
        url: Url,
        body: Body,
        platform: Arc<dyn Platform>,
        sent: Option<crate::beside::Sent>,
    ) -> Arc<Ctx> {
        let target = target(&parts);
        let asked = (target.split('?').next() != Some(url.pathname.as_str()))
            .then(|| Arc::from(Url::new(&url.protocol, &url.host, target).href()));
        let lang = || self.options.lang.clone().unwrap_or_else(|| d::LANG.to_string());
        let locale = if self.i18n.is_some() { String::new() } else { lang() };
        let mut made = Arc::new(Ctx::in_locale(parts, url, body, platform, locale));
        let Some(ctx) = Arc::get_mut(&mut made) else { return made };
        ctx.asked = asked;
        ctx.sent = sent;
        // What the server in front asked to be told, or in dev `Server-Timing`: nothing made otherwise.
        ctx.observed =
            crate::timing::Observed::new(ctx.platform.observe(), self.dev(), || ctx.platform.now_ms()).map(Arc::new);
        // The locale, before hooks (they see `ctx.locale`); routes match the path without its prefix.
        if let Some(i18n) = &self.i18n {
            let country = i18n.options.countries.as_ref().and_then(|_| ctx.platform.country());
            let mut loc = crate::i18n::resolve_with_country(
                &i18n.options,
                &ctx.url,
                crate::i18n::LocaleRequest::of(&ctx.headers),
                country.as_deref(),
            );
            if !matches!(ctx.method, Method::GET | Method::HEAD) {
                loc = loc.answered_here(&i18n.options);
            }
            ctx.locale.clone_from(&loc.locale);
            ctx.resolution = Some(Arc::new(loc));
        }
        ctx.services = self.services.get_or_init(|| crate::near::Near::new(self.services())).get().clone();
        // `security.cspNonce`: a nonce per request, in the policy and on Fyrqo's scripts.
        ctx.nonce = self.headers.get().nonce();
        if self.hooks.is_some() {
            self.look_ahead(ctx);
        }
        made
    }

    /// `ctx.session`: read before hooks, so they and every loader see it; written once the answer is ready.
    /// A store that fails fails the request: `Err`, answered with an error in place of the route.
    async fn open_session(
        &self,
        options: &crate::spec::SessionOptions,
        ctx: &mut Ctx,
    ) -> Result<Option<Session>, Error> {
        let mut config = match crate::session::config(options, self.dev(), &*ctx.platform) {
            Ok(config) => config,
            Err(message) => {
                ctx.session_error = Some(message.into());
                return Ok(None);
            }
        };
        let store = self.session_store.as_deref();
        config.stored = store.is_some();
        let now = seconds(ctx.platform.now_ms());
        let raw = ctx.sent_cookie(&config.cookie);
        match crate::session::load_owned(raw.as_deref(), &config, store, now, ctx.owners()).await {
            Ok(state) => {
                let state = Arc::new(Mutex::new(state));
                ctx.session = Some(state.clone());
                // `session` stores read and save themselves in the session loaded above.
                let _ = ctx.shared.stores.set(Arc::new(crate::store::Stores::with_session(ctx.session.clone())));
                let now = seconds(ctx.platform.now_ms());
                Ok(Some(Session { config, state, now }))
            }
            Err(e) => {
                ctx.session_error = Some(crate::session::UNREAD.into());
                Err(e)
            }
        }
    }

    /// What the answer to `ctx` is finished with.
    fn kept(&self, ctx: &Ctx, nav_origin: Option<String>) -> Kept {
        #[cfg(feature = "security-headers")]
        let watched = self.monitor.is_some();
        #[cfg(not(feature = "security-headers"))]
        let watched = false;
        let tags = self.options.etag.unwrap_or(d::ETAG);
        Kept {
            method: ctx.method.clone(),
            headers: kept_headers(&ctx.headers, nav_origin.is_some(), tags),
            nav_origin,
            path: ctx.path().to_owned(),
            shared: ctx.shared.clone(),
            nonce: ctx.nonce.clone(),
            observed: ctx.observed.clone(),
            platform: (watched || ctx.observed.is_some()).then(|| ctx.platform.clone()),
        }
    }

    /// Writes the session back, and says what it makes of the answer.
    async fn close_session(
        self: &Arc<Self>,
        Session { config, state, now }: &Session,
        ctx: &Arc<Ctx>,
        mut answer: Response,
        mut visitor: Visitor,
    ) -> (Response, Visitor) {
        {
            let state = crate::cache::locked(state);
            visitor.other = state.other;
            visitor.own |= state.used && !state.is_new;
        }
        // Before the session is written: `session` stores that changed save into it.
        ctx.stores().save_sessions();
        let store = self.session_store.as_deref();
        match crate::session::save_owned(state, config, store, *now, ctx.owners()).await {
            Ok(Some(line)) => {
                if let Ok(v) = http::HeaderValue::from_str(&line) {
                    visitor.personal = true;
                    crate::headers::kept_by_nobody(answer.headers_mut());
                    answer.headers_mut().append(header::SET_COOKIE, v);
                }
            }
            Ok(None) => {}
            // Not the answer the route gave: it may say "signed out" of a session the store still holds.
            Err(e) => {
                if let Ok(mut headers) = ctx.shared.out_headers.lock() {
                    headers.clear();
                }
                answer = self.failed(e, ctx).await;
            }
        }
        (answer, visitor)
    }

    /// What goes on every answer, whoever gave it.
    fn finished(&self, kept: Kept, mut answer: Response, visitor: &Visitor) -> Response {
        let Kept { method, path, .. } = &kept;
        crate::headers::own_answer(method, &mut answer, visitor.own);
        let mut response = self.finish(method, &kept.headers, answer);
        let mut personal = visitor.personal;
        if kept.nav_origin.is_some() || visitor.other {
            let origin = kept.nav_origin.as_deref().unwrap_or_default();
            // An answer for the client router is the visitor's as well.
            personal |=
                crate::response::navigation_redirect(method, &kept.headers, origin, visitor.other, &mut response);
        }
        // `security` and `headers` from the config; without them (an app made by hand), the default security headers.
        let defaulted =
            response.extensions().get::<crate::headers::Defaulted>().map(|d| d.0.clone()).unwrap_or_default();
        // The route's rules: its headers after the config's, its CDN tags, its CORS (else the path's).
        let answered = kept.shared.answered_by.get();
        let own = answered.map(|a| &*a.rules);
        if let Some(cdn) = self.cdn.as_deref().filter(|_| method == Method::GET || method == Method::HEAD) {
            response = ruled::with_cdn_tags(response, cdn, own);
        }
        // Without rules from the build (an app made by hand), no headers: security headers are sent only when asked for.
        let rules = ruled::route_header_rules(self.options.headers.as_deref().unwrap_or(&[]), own);
        match (&self.headers.get().everywhere, &rules) {
            (Some(ready), std::borrow::Cow::Borrowed(_)) => ready.put(response.headers_mut(), &defaulted),
            _ => {
                let paths = RequestPath { asked: path, versioned: answered.and_then(|a| a.versioned.as_deref()) };
                crate::headers::apply_header_rules(response.headers_mut(), paths, &rules, &defaulted);
            }
        }
        if personal {
            crate::headers::kept_by_nobody(response.headers_mut());
        }
        if self.pages_ahead {
            crate::response::clear_pages_ahead(method, &mut response);
        }
        if let Some(i) = &self.i18n {
            crate::i18n::finish_page(&i.options, &mut response);
        }
        if let Some(n) = &kept.nonce {
            crate::builtins::apply_nonce(response.headers_mut(), n);
        }
        // `security.report`: the page compared with the inventory, after this answer.
        #[cfg(feature = "security-headers")]
        if let (Some(m), Some(host)) = (&self.monitor, &kept.platform) {
            response = crate::inventory::watch(m, path, response, host.clone());
        }
        let elsewhere;
        let own = match own {
            Some(own) => own,
            None => {
                elsewhere = self.rules_elsewhere(path);
                &elsewhere
            }
        };
        let mut response = match own.cors.as_ref().and_then(crate::spec::Toggle::on) {
            Some(c) => with_cors(&kept.headers, response, c),
            None => response,
        };
        if let (Some(o), Some(clock)) = (&kept.observed, &kept.platform)
            && response.status() != StatusCode::SWITCHING_PROTOCOLS
        {
            o.write(response.headers_mut(), || clock.now_ms());
        }
        response
    }
}

/// The whole seconds of a time in milliseconds.
#[allow(clippy::cast_possible_truncation)]
fn seconds(ms: f64) -> i64 {
    (ms / 1000.0).floor() as i64
}
