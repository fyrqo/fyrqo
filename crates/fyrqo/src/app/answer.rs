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

/// A request, read.
pub(super) struct Received {
    ctx: Arc<Ctx>,
    /// The origin asked, for a request of the client router.
    nav_origin: Option<String>,
    /// Where `app.trailingSlash` leads it.
    slash: Option<String>,
    /// It may be an outside scheduler's tick.
    cron: bool,
}

/// What the answer is finished with. The app has the context by then.
pub(super) struct Kept {
    method: Method,
    /// The request's headers that its answer goes by, if there are any.
    headers: Option<Box<HeaderMap>>,
    /// The origin asked, for a request of the client router.
    nav_origin: Option<String>,
    /// Empty where neither the config nor a report goes by it.
    path: String,
    shared: crate::ctx::Commons,
    nonce: Option<Arc<str>>,
    observed: Option<Arc<crate::timing::Observed>>,
    /// For what is measured, for what goes on after the answer, and for origins that the host names.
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
pub(super) struct Visitor {
    /// The answer has the session's cookie: it is this visitor's alone, and no rule lets a cache keep it.
    personal: bool,
    /// The visitor has another session than before.
    other: bool,
    own: bool,
}

impl App {
    /// The answer to a request: the app's, with what goes on every one.
    pub(super) async fn answer(&self, received: Received) -> Response {
        let inner = &self.inner;
        let Received { ctx, nav_origin, slash, cron: ticks } = received;
        if ticks && let Some(r) = Box::pin(cron(inner.jobs.as_ref(), &ctx)).await {
            return r;
        }
        if let Some(options) = inner.options.session.as_ref().filter(|_| cfg!(feature = "sessions")) {
            return Box::pin(self.answer_in_session(options, ctx, nav_origin, slash)).await;
        }
        let kept = inner.kept(&ctx, nav_origin);
        let answer = match slash {
            Some(to) => redirect(&to, 308),
            None => inner.handle(ctx).await,
        };
        inner.finished_by_visitor(kept, answer)
    }

    /// The same for an app with sessions: the visitor's is read before, and written back with the answer.
    async fn answer_in_session(
        &self,
        options: &crate::spec::SessionOptions,
        mut ctx: Arc<Ctx>,
        nav_origin: Option<String>,
        slash: Option<String>,
    ) -> Response {
        let inner = &self.inner;
        let session = match Arc::get_mut(&mut ctx) {
            Some(ctx) => inner.open_session(options, ctx).await,
            // Nobody else has the context yet. Were it ever otherwise, a route must not take its visitor for one who
            // is not signed in.
            None => Err(Error::Other("the session can't be put on a request that is under way".into())),
        };
        let kept = inner.kept(&ctx, nav_origin);
        let (session, unread) = match session {
            Ok(session) => (session, None),
            Err(e) => (None, Some(e)),
        };
        let mut answer = match (slash, unread) {
            (Some(to), _) => redirect(&to, 308),
            (None, Some(e)) => inner.failed(e, &ctx).await,
            (None, None) => inner.handle(ctx.clone()).await,
        };
        let mut visitor = Visitor { own: kept.shared.own.load(Relaxed), ..Visitor::default() };
        if let Some(session) = session {
            (answer, visitor) = inner.close_session(&session, &ctx, answer, visitor).await;
        }
        inner.finished(kept, answer, &visitor)
    }

    /// [`App::begin`], and the request read after it.
    async fn begin_and_receive(
        &self,
        request: Request,
        platform: &Arc<dyn Platform>,
        sent: Option<crate::beside::Sent>,
    ) -> Result<Received, Response> {
        if let Some(unavailable) = crate::platform::scope(platform.clone(), Box::pin(self.begin(platform))).await {
            return Err(unavailable);
        }
        self.receive(request, platform, sent)
    }

    /// Reads a request on its platform.
    fn receive(
        &self,
        request: Request,
        platform: &Arc<dyn Platform>,
        sent: Option<crate::beside::Sent>,
    ) -> Result<Received, Response> {
        crate::platform::within(platform, || self.inner.receive(request, platform.clone(), sent))
    }

    /// [`App::fetch`] for a host that keeps the future without the app, of a request that it has read already: with one
    /// line for each header (`http_rules::one_line_each`).
    // The request is read before there is a future, which would have to have room for it. It goes to the app on the way.
    #[doc(hidden)]
    pub fn fetch_owned(self, request: Request, platform: Arc<dyn Platform>) -> impl Future<Output = Response> {
        crate::platform::adopt(&platform);
        let sent = self.inner.beside.is_some().then(crate::beside::Sent::default);
        let read = if self.inner.begins() {
            Err(Box::new(request))
        } else {
            Ok(self.receive(request, &platform, sent.clone()))
        };
        async move {
            let received = match read {
                Ok(received) => received,
                Err(request) => Box::pin(self.begin_and_receive(*request, &platform, sent.clone())).await,
            };
            let response = match received {
                Err(answer) => answer,
                Ok(received) => {
                    let work = std::pin::pin!(self.answer(received));
                    // Dropped with this future as well, before the work in it: a body that is dropped then was the
                    // visitor's.
                    let _sent = crate::beside::OnceSent(sent);
                    crate::platform::scope(platform.clone(), work).await
                }
            };
            on(platform, response)
        }
    }

    /// Hosts that never called `start` or `init` (Workers, tests) run them with the first request, and again with the
    /// next one after a failure: `Some` is the answer to a request that found them failing.
    pub(super) async fn begin(&self, platform: &Arc<dyn Platform>) -> Option<Response> {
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

/// An answer whose body streams on the platform of its request.
// Whoever made it: Workers throw at a body with a status that has none, and a server would send it.
pub(super) fn on(platform: Arc<dyn Platform>, response: Response) -> Response {
    let bodiless = crate::response::null_body_status(response.status());
    let scoped = |chunks| crate::platform::scope(platform, chunks);
    response.map(|body| if bodiless { Body::Empty } else { body.through(scoped) })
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

pub(super) fn target(parts: &Parts) -> &str {
    parts.uri.path_and_query().map_or("/", |p| p.as_str())
}

impl Inner {
    /// Reads a request. `Err` is the answer to one that asks nothing of the app.
    pub(super) fn receive(
        &self,
        request: Request,
        platform: Arc<dyn Platform>,
        sent: Option<crate::beside::Sent>,
    ) -> Result<Received, Response> {
        let (parts, body) = request.into_parts();
        if let Some(answer) = self.preflight(&parts, &*platform) {
            return Err(answer);
        }
        let mut url = address(&parts);
        let cron = self.jobs.is_some() && url.pathname == d::JOBS_CRON_PATH;
        // `app.trailingSlash`: the 308 is answered where the page would be (header rules and the session's cookie
        // apply), and routes see the path without its slash.
        let nav_origin = parts.headers.contains_key(&NAV).then(|| url.origin());
        let slash = slash_redirect(&mut url, crate::paths::slash_mode(self.options.trailing_slash));
        Ok(Received { ctx: self.context(parts, url, body, platform, sent), nav_origin, slash, cron })
    }

    /// The answer to a preflight: it gets its path's CORS, and the route's for the method it asks about.
    fn preflight(&self, parts: &Parts, platform: &dyn Platform) -> Option<Response> {
        if !is_preflight(&parts.method, &parts.headers) {
            return None;
        }
        let mode = crate::paths::slash_mode(self.options.trailing_slash);
        let path = crate::paths::canonical_path(parts.uri.path(), mode);
        self.preflight_cors(&path, &parts.headers, platform).map(|c| preflight(&parts.headers, &c, Some(platform)))
    }

    /// The context of a request whose locale is the app's one language, or not known yet.
    pub(super) fn context_in(
        &self,
        parts: Parts,
        url: Url,
        body: Body,
        platform: Arc<dyn Platform>,
        services: Arc<crate::ctx::Services>,
    ) -> Ctx {
        let lang = || self.options.lang.clone().unwrap_or_else(|| d::LANG.to_string());
        let locale = if self.i18n.is_some() { String::new() } else { lang() };
        Ctx::in_locale(parts, url, body, platform, locale, services)
    }

    /// The context of a request, before its session is known.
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
        let mut ctx = self.context_in(parts, url, body, platform, self.services_here().clone());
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
        // `security.cspNonce`: a nonce per request, in the policy and on Fyrqo's scripts.
        ctx.nonce = self.headers.get().nonce();
        if self.hooks.is_some() {
            self.look_ahead(&mut ctx);
        }
        Arc::new(ctx)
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
    pub(super) fn kept(&self, ctx: &Ctx, nav_origin: Option<String>) -> Kept {
        #[cfg(feature = "security-headers")]
        let watched = self.monitor.is_some();
        #[cfg(not(feature = "security-headers"))]
        let watched = false;
        let tags = self.options.etag.unwrap_or(d::ETAG);
        let ruled = self.options.rules.as_ref().is_some_and(|rules| !rules.is_empty());
        let by_path = watched || ruled || self.headers.get().everywhere.is_none();
        Kept {
            method: ctx.method.clone(),
            headers: kept_headers(&ctx.headers, nav_origin.is_some(), tags),
            nav_origin,
            path: if by_path { ctx.path().to_owned() } else { String::new() },
            shared: ctx.shared.clone(),
            nonce: ctx.nonce.clone(),
            observed: ctx.observed.clone(),
            platform: (watched || ctx.observed.is_some() || self.asks_host(ctx)).then(|| ctx.platform.clone()),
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

    /// [`Inner::finished`] without a session.
    pub(super) fn finished_by_visitor(&self, kept: Kept, answer: Response) -> Response {
        let visitor = Visitor { own: kept.shared.own.load(Relaxed), ..Visitor::default() };
        self.finished(kept, answer, &visitor)
    }

    /// What goes on every answer, whoever gave it.
    fn finished(&self, kept: Kept, mut answer: Response, visitor: &Visitor) -> Response {
        let method = &kept.method;
        crate::headers::own_answer(method, &mut answer, visitor.own);
        // Most answers get the lines that all of them get, and nothing else.
        let answered = kept.shared.answered_by.get();
        let same = !(visitor.personal || visitor.other) && kept.nav_origin.is_none() && kept.observed.is_none();
        match self.ready_for(method, answered.is_some_and(|by| by.way.silent)) {
            Some(ready) if same => self.with_ready(ready, method, answer),
            _ => self.finished_by_rules(&kept, answered, answer, visitor),
        }
    }

    /// The lines that go on an answer when nothing else does: one of a route whose rules are `silent`, in an app whose
    /// config says the same of every answer.
    pub(super) fn ready_for(&self, method: &Method, silent: bool) -> Option<&crate::headers::Lines> {
        let ready = &self.headers.get().everywhere;
        ready.as_ref().filter(|_| self.quiet && silent && !matches!(*method, Method::HEAD))
    }

    pub(super) fn with_ready(&self, ready: &crate::headers::Lines, method: &Method, mut answer: Response) -> Response {
        if !ready.is_empty() {
            let defaulted = defaulted(&answer);
            ready.put(answer.headers_mut(), &defaulted);
        }
        if self.pages_ahead {
            crate::response::clear_pages_ahead(method, &mut answer);
        }
        answer
    }

    /// The answer to a GET at an address without a route, whoever asks for it in whatever way: with a page for a
    /// browser, to all others. `None` for an app where the address or the visitor changes something of it.
    pub(super) fn nothing_here(&self, pages: bool) -> Option<http::Response<bytes::Bytes>> {
        let Error::Http { status, message } = crate::not_found() else { return None };
        let by_path = self.options.rules.as_ref().is_some_and(|rules| !rules.is_empty());
        if !self.quiet || by_path || self.headers.get().everywhere.is_none() || self.rules_elsewhere("/").cors.is_some()
        {
            return None;
        }
        let mut answer = crate::schema::error_json(status, &message);
        #[cfg(feature = "renderer")]
        if pages {
            answer = super::beside_page(answer);
        }
        let _ = pages;
        super::access::kept_nowhere(&mut answer);
        crate::headers::own_answer(&Method::GET, &mut answer, false);
        let kept = Kept {
            method: Method::GET,
            headers: None,
            nav_origin: None,
            path: String::new(),
            shared: crate::ctx::Commons::default(),
            nonce: None,
            observed: None,
            platform: None,
        };
        let (parts, body) = self.finished_by_rules(&kept, None, answer, &Visitor::default()).into_parts();
        let Body::Full(text) = body else { return None };
        Some(http::Response::from_parts(parts, text))
    }

    /// What goes on an answer by the config, by its route, and by who asked.
    pub(super) fn finished_by_rules(
        &self,
        kept: &Kept,
        answered: Option<&super::AnsweredBy>,
        answer: Response,
        visitor: &Visitor,
    ) -> Response {
        let Kept { method, path, .. } = kept;
        let none = HeaderMap::new();
        let asked = kept.headers.as_deref().unwrap_or(&none);
        let mut response = self.finish(method, asked, answer);
        let mut personal = visitor.personal;
        if kept.nav_origin.is_some() || visitor.other {
            let origin = kept.nav_origin.as_deref().unwrap_or_default();
            // An answer for the client router is the visitor's as well.
            personal |= crate::response::navigation_redirect(method, asked, origin, visitor.other, &mut response);
        }
        // The route's rules: its headers after the config's, its CDN tags, its CORS (else the path's).
        let own = answered.map(|a| &*a.rules);
        if let Some(cache) = own.and_then(ruled::kept_from_caches) {
            crate::headers::kept_by_rule(&mut response, cache);
        }
        // `security` and `headers` from the config; without them (an app made by hand), the default security headers.
        let defaulted = defaulted(&response);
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
            Some(c) => with_cors(asked, response, c, kept.platform.as_deref()),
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

/// The headers of an answer that are the framework's defaults, which a rule may replace.
fn defaulted(answer: &Response) -> Vec<&'static str> {
    answer.extensions().get::<crate::headers::Defaulted>().map(|d| d.0.clone()).unwrap_or_default()
}

/// [`Inner::quiet`] for these options.
pub(super) fn is_quiet(options: &crate::options::AppOptions) -> bool {
    let tags = options.etag.unwrap_or(d::ETAG);
    let policy = crate::headers::wants_nonce(options.headers.as_deref().unwrap_or(&[]));
    !(tags || policy || options.security_report.is_some() || options.i18n.is_some() || options.cdn.is_some())
}

/// The whole seconds of a time in milliseconds.
#[allow(clippy::cast_possible_truncation)]
fn seconds(ms: f64) -> i64 {
    (ms / 1000.0).floor() as i64
}

#[cfg(all(test, feature = "sessions"))]
mod tests {
    use super::Received;
    use crate::app::App;
    use crate::{Body, Ctx, Platform, TestPlatform};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// Nothing shares a context this early. A change that does must not have a route answer without the session.
    #[test]
    fn a_context_that_its_session_cannot_be_put_on_is_answered_with_an_error() {
        let ran = Arc::new(AtomicBool::new(false));
        let seen = ran.clone();
        let handler = move |_: Arc<Ctx>| {
            seen.store(true, Ordering::SeqCst);
            async { Ok(crate::text("for everybody", 200)) }
        };
        let options = serde_json::from_str(r#"{"session":{}}"#).expect("options");
        let app = App::builder().api(http::Method::GET, "/a", handler).options(options).build().expect("an app");
        let answer = |shared: bool| {
            let request = http::Request::get("http://site.test/a").body(Body::Empty).expect("a request");
            let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
            let Ok(received) = app.inner.receive(request, platform, None) else { panic!("no preflight") };
            let Received { ctx, .. } = &received;
            let _other = shared.then(|| ctx.clone());
            futures_executor::block_on(app.answer(received)).status()
        };
        assert_eq!((answer(true).as_u16(), ran.load(Ordering::SeqCst)), (500, false));
        assert_eq!((answer(false).as_u16(), ran.load(Ordering::SeqCst)), (200, true));
    }
}
