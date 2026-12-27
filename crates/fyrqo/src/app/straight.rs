//! A request whose route is known by its method and its path alone. What does not change from one to the next (the
//! route, its rules, what they put on an answer) is found when the server starts. Such a request pays for its context
//! and its handler, and for nothing that its app does not use.

use super::ruled::AnsweredBy;
use super::{Inner, Route, answers, header_str};
use crate::defaults as d;
use crate::paths::RequestPath;
use crate::router::Params;
use crate::{App, Body, Ctx, Platform, Response, Url};
use http::request::Parts;
use http::{Method, header};
use std::collections::HashMap;
use std::sync::atomic::Ordering::Relaxed;
use std::sync::{Arc, OnceLock};

/// The methods of [`Straight`]: `HEAD` and `OPTIONS` have more to them.
const METHODS: [(Method, &str); 5] = [
    (Method::GET, "GET"),
    (Method::POST, "POST"),
    (Method::PUT, "PUT"),
    (Method::PATCH, "PATCH"),
    (Method::DELETE, "DELETE"),
];

/// The places of a route's methods in [`Straight::routes`].
type Places = [Option<usize>; METHODS.len()];

/// The routes of an app, by path and method.
#[doc(hidden)]
#[derive(Default)]
pub struct Straight {
    routes: Vec<Known>,
    /// Those without a parameter, by their address.
    places: HashMap<Box<str>, Places, crate::near::Quick>,
    /// Those that a path is matched with, by the address of their `Arc`. `None` when none goes straight.
    searched: Option<(Arc<Inner>, HashMap<usize, Places>)>,
    nothing: Box<[OnceLock<Arc<Nothing>>]>,
    pages: bool,
}

/// What a request finds.
#[doc(hidden)]
pub enum Goal {
    /// The route, and its parameters if it has any.
    Route(Arc<Direct>, Option<Box<Params>>),
    /// No route.
    Nothing(Arc<Nothing>),
}

/// The answer where no route is. Each thread has its own, as in [`Known`].
#[doc(hidden)]
pub struct Nothing {
    app: Arc<Inner>,
    services: Arc<crate::ctx::Services>,
    /// For everybody but a browser, which gets a page where the app has some: only where it is the same at each address.
    ready: Option<http::Response<bytes::Bytes>>,
    pages: bool,
}

/// One route and method, and what its requests take along. Each thread that answers one makes its own copy
/// (`crate::near`), with the first request there.
struct Known {
    app: Arc<Inner>,
    route: Arc<Route>,
    page: bool,
    method: &'static str,
    path: Box<str>,
    copies: Box<[OnceLock<Arc<Direct>>]>,
}

impl Straight {
    /// The route at `path` itself. `Some(None)`: there is one, and the request needs a closer look.
    pub fn at(&self, method: &Method, path: &str) -> Option<Option<Goal>> {
        let places = self.places.get(path)?;
        Some(self.of(places, method).map(|route| Goal::Route(route, None)))
    }

    /// What `path` leads to where [`Straight::at`] knows nothing, with one search. `None` for a request that needs a
    /// closer look. `own`: whether the server may answer there itself.
    pub fn search(&self, method: &Method, path: &str, own: impl FnOnce(&str) -> bool) -> Option<Goal> {
        let (app, places) = self.searched.as_ref()?;
        if !app.is_plain(path) || own(path) {
            return None;
        }
        if let Some((route, params)) = app.matcher.find(path).ok()? {
            let route = self.of(places.get(&Arc::as_ptr(route).addr())?, method)?;
            return Some(Goal::Route(route, Some(Box::new(params))));
        }
        (method == Method::GET).then(|| {
            let make = || Arc::new(Nothing::new(app, self.pages));
            Goal::Nothing(self.nothing[crate::near::place() % self.nothing.len()].get_or_init(make).clone())
        })
    }

    fn of(&self, places: &Places, method: &Method) -> Option<Arc<Direct>> {
        let known = &self.routes[places[METHODS.iter().position(|(name, _)| name == method)?]?];
        let copy = &known.copies[crate::near::place() % known.copies.len()];
        Some(copy.get_or_init(|| Arc::new(known.direct())).clone())
    }

    fn add(&mut self, app: &Arc<Inner>, route: &Arc<Route>, path: &str) -> Places {
        METHODS.map(|(_, method)| {
            let page = route.page.is_some();
            // A page beside an endpoint: `Accept` picks one of them. What answers no such method says so.
            let known = if page { route.endpoint.is_none() && method == "GET" } else { answers(route, method) };
            known.then(|| {
                let (app, route) = (app.clone(), route.clone());
                self.routes.push(Known { app, route, page, method, path: path.into(), copies: copies() });
                self.routes.len() - 1
            })
        })
    }

    /// Without the paths that the server may answer itself.
    #[must_use]
    pub fn without(mut self, own: impl Fn(&str) -> bool) -> Straight {
        self.places.retain(|path, _| !own(path));
        self
    }
}

/// A route, as all requests to it with one method find it.
#[doc(hidden)]
pub struct Direct {
    app: Arc<Inner>,
    services: Arc<crate::ctx::Services>,
    route: Arc<Route>,
    id: Arc<str>,
    by: Arc<AnsweredBy>,
}

impl Known {
    fn direct(&self) -> Direct {
        let Known { app, route, page, method, path, .. } = self;
        let rules = app.rules_at(Some(route), *page, method, RequestPath::from(&**path));
        let way = app.way(route, *page, method, &rules);
        Direct {
            app: app.clone(),
            services: app.services_here().clone(),
            route: route.clone(),
            id: Arc::from(route.pattern.as_str()),
            by: Arc::new(AnsweredBy { rules: Arc::new(rules), versioned: None, way }),
        }
    }
}

impl App {
    /// The routes whose requests need no look at anything but their path, for a server on `platform`. `None` until the
    /// app has started. Empty for one where a request may have another answer than its route's: with a `handle` hook,
    /// sessions, languages or versions.
    #[doc(hidden)]
    pub fn straight(&self, platform: &dyn Platform) -> Option<Straight> {
        let app = &self.inner;
        if app.begins() {
            return None;
        }
        let options = &app.options;
        let versioned = options.api.as_ref().is_some_and(|api| api.version.is_some());
        let mut all = Straight::default();
        if app.dev() || versioned || app.hooks.is_some() || options.session.is_some() || app.i18n.is_some() {
            return Some(all);
        }
        for (path, route) in app.matcher.addresses().filter(|(path, _)| app.is_straight(path, platform)) {
            let places = all.add(app, route, path);
            all.places.insert(path.into(), places);
        }
        let mut searched = HashMap::new();
        // Neither the rules of a route nor whether it is served depend on more than the route.
        let ruled = options.rules.as_ref().is_some_and(|rules| !rules.is_empty());
        if !ruled && options.routes.is_none() && platform.deployed_routes().is_none() {
            for route in app.matcher.values() {
                searched.insert(Arc::as_ptr(route).addr(), all.add(app, route, &route.pattern));
            }
        }
        all.searched = Some((app.clone(), searched));
        #[cfg(feature = "renderer")]
        let pages = app.pages_served(platform);
        #[cfg(not(feature = "renderer"))]
        let pages = false;
        (all.nothing, all.pages) = (copies(), pages);
        Some(all)
    }
}

/// Room for one of each thread.
fn copies<T>() -> Box<[OnceLock<T>]> {
    std::iter::repeat_with(OnceLock::new).take(crate::near::copies()).collect()
}

impl Inner {
    /// Whether `path` is written in its one plain form, and is for routes only. `false` for one that needs a closer look.
    fn is_plain(&self, path: &str) -> bool {
        let plain = |byte: u8| byte.is_ascii_alphanumeric() || b"/-_.~".contains(&byte);
        let mode = crate::paths::slash_mode(self.options.trailing_slash);
        path.starts_with('/')
            && path.bytes().all(plain)
            && !path.contains("//")
            && !path.contains("/.")
            && !path.starts_with(d::CHANNEL_PREFIX)
            && path != d::JOBS_CRON_PATH
            && self.builtin_at(&Method::GET, path).is_none()
            && crate::paths::trailing_slash(path, mode).is_none()
    }

    /// Whether every request for `path` is its route's, written as it is: no other form of the address, no built-in
    /// page, no part of the app that this deployment leaves out.
    fn is_straight(&self, path: &str, platform: &dyn Platform) -> bool {
        let mode = crate::paths::slash_mode(self.options.trailing_slash);
        let mut url = Url::new("http", "h", path);
        !path.contains('%')
            && !path.starts_with(d::CHANNEL_PREFIX)
            && path != d::JOBS_CRON_PATH
            && self.builtin_at(&Method::GET, path).is_none()
            && super::slash_redirect(&mut url, mode).is_none()
            && url.pathname == path
            && self.served(path, platform)
    }
}

impl Direct {
    /// The answer to a request over `scheme`, read already: with one line for each header (`http_rules::one_line_each`).
    /// The platform asks to be told nothing of it ([`Platform::observe`]).
    pub fn answer(
        self: &Arc<Self>,
        parts: Parts,
        body: Body,
        scheme: &str,
        platform: Arc<dyn Platform>,
        params: Option<Box<Params>>,
    ) -> impl Future<Output = Response> + use<> {
        let mut ctx = self.app.straight_context(parts, body, scheme, platform.clone(), &self.services);
        ctx.route_id = Some(self.id.clone());
        ctx.answered_as = Some(self.by.clone());
        if let Some(params) = params {
            ctx.params = *params;
        }
        let (direct, ctx) = (self.clone(), Arc::new(ctx));
        async move {
            let Direct { app, route, by, .. } = &*direct;
            let answer = {
                let work = std::pin::pin!(app.answer_of(route, &ctx, by));
                let _sent = crate::beside::OnceSent(ctx.sent.clone());
                crate::platform::scope(platform.clone(), work).await
            };
            super::answer::on(platform, app.finished_straight(&ctx, by, answer))
        }
    }
}

impl Nothing {
    fn new(app: &Arc<Inner>, pages: bool) -> Nothing {
        Nothing { app: app.clone(), services: app.services_here().clone(), ready: app.nothing_here(pages), pages }
    }

    /// As [`Direct::answer`].
    pub async fn answer(&self, parts: Parts, body: Body, scheme: &str, platform: Arc<dyn Platform>) -> Response {
        if let Some(ready) = self.ready.as_ref().filter(|_| !(self.pages && super::wants_html(&parts.headers))) {
            let mut answer = Response::new(Body::Full(ready.body().clone()));
            *answer.status_mut() = ready.status();
            *answer.headers_mut() = ready.headers().clone();
            return answer;
        }
        Box::pin(self.made(parts, body, scheme, platform)).await
    }

    async fn made(&self, parts: Parts, body: Body, scheme: &str, platform: Arc<dyn Platform>) -> Response {
        let app = &self.app;
        let ctx = Arc::new(app.straight_context(parts, body, scheme, platform.clone(), &self.services));
        let kept = app.kept(&ctx, ctx.headers.contains_key(&super::NAV).then(|| ctx.url.origin()));
        let answer = {
            let _sent = crate::beside::OnceSent(ctx.sent.clone());
            let work = std::pin::pin!(app.answer_elsewhere(crate::not_found(), ctx));
            crate::platform::scope(platform.clone(), work).await
        };
        super::answer::on(platform, app.finished_by_visitor(kept, answer))
    }
}

impl Inner {
    fn straight_context(
        &self,
        parts: Parts,
        body: Body,
        scheme: &str,
        platform: Arc<dyn Platform>,
        services: &Arc<crate::ctx::Services>,
    ) -> Ctx {
        crate::platform::adopt(&platform);
        let host = header_str(&parts.headers, header::HOST).unwrap_or("localhost");
        let url = Url::new(scheme, host, super::answer::target(&parts));
        let mut ctx = self.context_in(parts, url, body, platform, services.clone());
        ctx.nonce = self.headers.get().nonce();
        ctx.sent = self.beside.is_some().then(crate::beside::Sent::default);
        ctx
    }

    /// What goes on the answer of a route that was known before.
    fn finished_straight(&self, ctx: &Ctx, by: &AnsweredBy, mut answer: Response) -> Response {
        let own = ctx.shared.made().is_some_and(|shared| shared.own.load(Relaxed));
        crate::headers::own_answer(&ctx.method, &mut answer, own);
        // The client router is told of a redirect, and of nothing else that an app like this one does.
        if !answer.status().is_redirection()
            && let Some(ready) = self.ready_for(&ctx.method, by.way.silent)
        {
            return self.with_ready(ready, &ctx.method, answer);
        }
        let nav_origin = ctx.headers.contains_key(&super::NAV).then(|| ctx.url.origin());
        self.finished_by_rules(&self.kept(ctx, nav_origin), Some(by), answer, &super::answer::Visitor::default())
    }
}

#[cfg(test)]
mod tests {
    use super::Goal;
    use crate::app::{AppBuilder, PageModule, Route};
    use crate::platform::TestPlatform;
    use crate::{App, Ctx, Method};
    use std::sync::Arc;

    fn app() -> AppBuilder {
        let ok = |_: Arc<Ctx>| async { Ok(crate::text("ok", 200)) };
        let page = || Some(PageModule::new(Arc::new(|_, _| Box::pin(async { Ok(crate::Value::Null) }))));
        let mut alone = Route::new("/page");
        alone.page = page();
        let mut both = Route::new("/both");
        both.page = page();
        both.endpoint = Some(super::super::EndpointModule::default());
        let app = App::builder().api(Method::GET, "/a", ok).api(Method::POST, "/a", ok).api(Method::GET, "/b/", ok);
        app.api(Method::GET, "/of/[name]", ok).api(Method::GET, "/%61", ok).route(alone).route(both)
    }

    fn straight(app: AppBuilder, platform: &dyn crate::Platform) -> String {
        let all = app.build().unwrap().straight(platform).expect("an app that has started");
        let mut found = Vec::new();
        for path in ["/a", "/b", "/b/", "/of/[name]", "/of/x", "/%61", "/page", "/both"] {
            for method in [Method::GET, Method::HEAD, Method::POST, Method::PUT, Method::OPTIONS] {
                let goal = all.at(&method, path).unwrap_or_else(|| all.search(&method, path, |_| false));
                if matches!(goal, Some(Goal::Route(..))) {
                    found.push(format!("{method} {path}"));
                }
            }
        }
        found.join(", ")
    }

    #[test]
    fn a_route_goes_straight_where_its_path_and_method_say_all() {
        let none = TestPlatform::default();
        assert_eq!(straight(app(), &none), "GET /a, POST /a, GET /b, GET /of/x, GET /page");
        // A deployment that leaves routes out.
        let mut some = TestPlatform::default();
        some.env.insert(crate::defaults::ENV_ROUTES_EXCLUDE.into(), "/a".into());
        assert_eq!(straight(app(), &some), "GET /b, GET /page", "each search asks the lists");
    }

    /// A new reason belongs here and in [`App::straight`].
    #[test]
    fn with_something_that_asks_every_request_none_does() {
        let none = TestPlatform::default();
        let options = |json: &str| app().options(serde_json::from_str(json).unwrap());
        for (reason, app) in [
            (
                "a `handle` hook",
                app().hooks(Arc::new(|ctx, next| Box::pin(async move { Ok(next.resolve(ctx).await) }))),
            ),
            ("dev", options(r#"{"dev":true}"#)),
            ("sessions", options(r#"{"session":{}}"#)),
            ("api.version", options(r#"{"api":{"version":{"header":"Api-Version"}}}"#)),
            (
                "languages",
                options(
                    r#"{"i18n":{"source":"en","routing":"query","queryParam":"lang","cookie":false,"detect":["url"],
                    "catalogs":{"en":[]},"locales":[{"code":"en","name":"English","dir":"ltr",
                    "plural":{"categories":["other"],"expr":"0"}}]}}"#,
                ),
            ),
        ] {
            assert_eq!(straight(app, &none), "", "{reason}");
        }
    }

    /// A new reason belongs here and in `Inner::nothing_here`.
    #[test]
    fn an_answer_is_ready_where_it_is_the_same_at_every_address() {
        let ready = |json: &str| {
            let app = app().options(serde_json::from_str(json).unwrap()).build().unwrap();
            app.inner.nothing_here(true).is_some()
        };
        assert!(ready("{}") && ready(r#"{"headers":[{"path":"/*","set":{"x-rule":"1"}}]}"#));
        for options in [
            r#"{"etag":true}"#,
            r#"{"cors":{"origins":["https://other.test"]}}"#,
            r#"{"headers":[{"path":"/n","set":{"x-rule":"1"}}]}"#,
            r#"{"headers":[{"path":"/*","set":{"content-security-policy":"script-src 'nonce-{fyrqo}'"}}]}"#,
            r#"{"rules":[{"path":"/n","rules":{"timeout":1000,"from":{"timeout":"c"}}}]}"#,
        ] {
            assert!(!ready(options), "{options}");
        }
    }
}
