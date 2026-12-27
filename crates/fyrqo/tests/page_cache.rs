//! Whom the copies of `revalidate` are for, and what happens when their store fails: the same answers as
//! `test/server/cache-access.test.ts` and `test/server/cache-failures.test.ts` of the TypeScript runtime.

use futures_util::FutureExt;
use fyrqo::app::{Before, BeforeFn, EndpointModule, LayoutModule, LoadFn};
use fyrqo::app::{before_fn, error_fn, handler_fn, hook_fn, load_fn, rule_set};
use fyrqo::cache::{CacheEntry, CacheStore};
use fyrqo::{App, AppBuilder, AppOptions, Body, BoxFuture, ClientManifest, Ctx, PageModule, Platform, Plugin};
use fyrqo::{Request, Response, Revalidate, Route, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::task::Poll;

const PUBLIC: &str = "public, max-age=0, s-maxage=60, stale-while-revalidate=86400";
const PRIVATE: &str = "private, no-cache";
const MEMBER: &[(&str, &str)] = &[("x-member", "yes")];
const GUEST: &[(&str, &str)] = &[];

/// A host whose clock the test moves. What `wait_until` gets goes on in `settle`, and only then does its network
/// answer a write. It knows all about the visitor.
struct Host {
    clock: Arc<Mutex<f64>>,
    /// When its timers end.
    ends: Arc<Mutex<Vec<f64>>>,
    tasks: Mutex<Vec<BoxFuture<'static, ()>>>,
    settling: Arc<AtomicBool>,
}

impl Host {
    fn new() -> Arc<Host> {
        Arc::new(Host {
            clock: Arc::new(Mutex::new(1_800_000_000_000.0)),
            ends: Arc::default(),
            tasks: Mutex::default(),
            settling: Arc::default(),
        })
    }
    fn wait(&self, ms: f64) {
        *self.clock.lock().unwrap() += ms;
    }
    fn waiting(&self) -> usize {
        self.tasks.lock().unwrap().len()
    }
    /// Lets the work behind the answers go on as far as it does now: how many tasks there were, and how many are left.
    fn go_on(&self) -> (usize, usize) {
        let mut tasks = std::mem::take(&mut *self.tasks.lock().unwrap());
        let started = tasks.len();
        for _ in 0..8 {
            tasks.retain_mut(|t| t.as_mut().now_or_never().is_none());
        }
        let left = tasks.len();
        self.tasks.lock().unwrap().append(&mut tasks);
        (started, left)
    }
    /// Runs the work behind the answers to its end: the clock moves to the next timer when nothing else goes on.
    fn settle(&self) {
        self.settling.store(true, SeqCst);
        loop {
            let (started, left) = self.go_on();
            if self.waiting() == 0 {
                break;
            }
            if left < started {
                continue;
            }
            let now = self.now_ms();
            let next = self.ends.lock().unwrap().iter().copied().filter(|end| *end > now).min_by(f64::total_cmp);
            self.wait(next.expect("the work behind the answers ends") - now);
        }
        self.settling.store(false, SeqCst);
    }
}

impl Platform for Host {
    fn env(&self, name: &str) -> Option<String> {
        let value = match name {
            "REGION" => "eu",
            "SESSION_KEYS" => "k-0123456789abcdef-0123456789abcdef",
            _ => return None,
        };
        Some(value.to_string())
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        self.tasks.lock().unwrap().push(task);
    }
    fn now_ms(&self) -> f64 {
        *self.clock.lock().unwrap()
    }
    #[allow(clippy::cast_precision_loss)]
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        let (clock, end) = (self.clock.clone(), self.now_ms() + ms as f64);
        self.ends.lock().unwrap().push(end);
        Box::pin(std::future::poll_fn(
            move |_| {
                if *clock.lock().unwrap() >= end { Poll::Ready(()) } else { Poll::Pending }
            },
        ))
    }
    fn client_address(&self) -> Option<String> {
        Some("9.9.9.9".to_string())
    }
    fn country(&self) -> Option<String> {
        Some("IN".to_string())
    }
    fn request_id(&self) -> Option<String> {
        Some("the-visitors".to_string())
    }
    fn trace_id(&self) -> Option<String> {
        Some("the-visitors".to_string())
    }
    fn tls_peer(&self) -> Option<Arc<fyrqo::spec::TlsPeer>> {
        serde_json::from_str(r#"{ "subject": "CN=ada" }"#).ok().map(Arc::new)
    }
}

/// A store over a network: it answers a read after a moment, and a write while its host settles.
struct Remote {
    host: Arc<Host>,
    kept: Mutex<HashMap<String, CacheEntry>>,
    /// The writes it was asked for: what the copy shows, when, and the seconds it can be served.
    writes: Mutex<Vec<(String, f64, f64)>>,
    reads_hang: AtomicBool,
    writes_hang: AtomicBool,
}

impl Remote {
    fn new(host: &Arc<Host>) -> Arc<Remote> {
        Arc::new(Remote {
            host: host.clone(),
            kept: Mutex::default(),
            writes: Mutex::default(),
            reads_hang: AtomicBool::new(false),
            writes_hang: AtomicBool::new(false),
        })
    }
    fn keys(&self) -> Vec<String> {
        let mut keys: Vec<String> = self.kept.lock().unwrap().keys().cloned().collect();
        keys.sort();
        keys
    }
    fn written(&self) -> Vec<String> {
        self.writes.lock().unwrap().iter().map(|(copy, ..)| copy.clone()).collect()
    }
}

impl CacheStore for Remote {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Option<CacheEntry>> {
        let mut asked = false;
        Box::pin(std::future::poll_fn(move |cx| {
            if asked && !self.reads_hang.load(SeqCst) {
                return Poll::Ready(self.kept.lock().unwrap().get(key).cloned());
            }
            asked = true;
            cx.waker().wake_by_ref();
            Poll::Pending
        }))
    }
    fn set<'a>(&'a self, key: &'a str, entry: CacheEntry) -> BoxFuture<'a, ()> {
        self.set_with_ttl(key, entry, 0.0)
    }
    fn set_with_ttl<'a>(&'a self, key: &'a str, entry: CacheEntry, ttl: f64) -> BoxFuture<'a, ()> {
        self.writes.lock().unwrap().push((shown(&entry.body), self.host.now_ms(), ttl));
        // It shows the copy before it says so, and once more then.
        self.kept.lock().unwrap().insert(key.to_string(), entry.clone());
        let mut asked = false;
        Box::pin(std::future::poll_fn(move |_| {
            let sent = std::mem::replace(&mut asked, true);
            if !sent || self.writes_hang.load(SeqCst) || !self.host.settling.load(SeqCst) {
                return Poll::Pending;
            }
            self.kept.lock().unwrap().insert(key.to_string(), entry.clone());
            Poll::Ready(())
        }))
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, ()> {
        self.kept.lock().unwrap().remove(key);
        Box::pin(async {})
    }
    fn keys(&self) -> BoxFuture<'_, Vec<String>> {
        let keys = Remote::keys(self);
        Box::pin(async move { keys })
    }
}

/// What a page (`<p>…</p>`) or an endpoint's JSON shows.
fn shown(body: &str) -> String {
    let text = body.split_once("<p>").and_then(|(_, rest)| rest.split_once("</p>")).map_or(body, |(text, _)| text);
    text.trim_matches('"').to_string()
}

struct Answer {
    status: u16,
    state: String,
    cache: String,
    /// Its `Set-Cookie`, and its `X-Edition`.
    sets: [String; 2],
    /// Its `RateLimit` and `RateLimit-Policy`.
    limits: [String; 2],
    /// What it says to a CDN alone.
    cdn: [String; 3],
    body: String,
    shows: String,
}

fn request<'a>(app: &'a App, host: &Arc<Host>, path: &str, headers: &[(&str, &str)]) -> BoxFuture<'a, Answer> {
    let mut r = fyrqo::http::Request::builder().uri(format!("http://site.test{path}")).header("accept", "text/html");
    for (k, v) in headers {
        r = r.header(*k, *v);
    }
    let (r, host): (Request, _) = (r.body(Body::Empty).unwrap(), host.clone());
    Box::pin(async move {
        let res: Response = app.fetch(r, host).await;
        let status = res.status().as_u16();
        let header = |name: &str| res.headers().get(name).map_or("", |v| v.to_str().unwrap()).to_string();
        let [state, cache] = ["x-fyrqo-cache", "cache-control"].map(header);
        let (sets, limits) = (["set-cookie", "x-edition"].map(header), ["ratelimit", "ratelimit-policy"].map(header));
        let cdn = ["cdn-cache-control", "surrogate-control", "cloudflare-cdn-cache-control"].map(header);
        let body = String::from_utf8(res.into_body().bytes(None).await.unwrap().to_vec()).unwrap();
        Answer { status, state, cache, sets, limits, cdn, shows: shown(&body), body }
    })
}

fn ask(app: &App, host: &Arc<Host>, headers: &[(&str, &str)]) -> Answer {
    futures_executor::block_on(request(app, host, "/x", headers))
}

/// Polls a request once: its answer, or `None` while it waits.
fn polled(request: &mut BoxFuture<'_, Answer>) -> Option<Answer> {
    request.as_mut().now_or_never()
}

fn page(load: LoadFn) -> Route {
    let mut p = PageModule::new(Arc::new(|_r, props: Value| {
        let html = format!("<p>{}</p>", props.get("data").to_js_string());
        Box::pin(async move { Ok(Value::html(html)) })
    }));
    p.revalidate = Some(Revalidate::after(60.0));
    p.load = Some(load);
    let mut route = Route::new("/x");
    route.page = Some(p);
    route
}

fn endpoint(load: LoadFn) -> Route {
    let mut e = EndpointModule { revalidate: Some(Revalidate::after(60.0)), ..EndpointModule::default() };
    let get = handler_fn(move |ctx: Arc<Ctx>| {
        let load = load.clone();
        async move { Ok(fyrqo::json(&load(ctx).await?.to_json_value())) }
    });
    e.handlers.insert("GET".to_string(), get);
    let mut route = Route::new("/x");
    route.endpoint = Some(e);
    route
}

fn says(text: &'static str) -> LoadFn {
    load_fn(move |_| async move { Ok(Value::str(text)) })
}

fn layout() -> LayoutModule {
    LayoutModule {
        render: Arc::new(|_r, props| Box::pin(async move { Ok(props.get("children")) })),
        load: None,
        head: None,
        guard: None,
        before: Vec::new(),
        after: Vec::new(),
    }
}

fn under(mut route: Route, layout: LayoutModule) -> Route {
    route.layouts = vec![Arc::new(layout)];
    route
}

fn built(route: Route, more: impl FnOnce(AppBuilder) -> AppBuilder) -> App {
    more(App::builder().route(route)).build().unwrap()
}

fn is_member(ctx: &Ctx) -> bool {
    ctx.header("x-member") == Some("yes")
}

fn member() -> LoadFn {
    load_fn(|ctx| async move { Ok(Value::Bool(is_member(&ctx))) })
}

fn refused() -> Before {
    Before::Answer(fyrqo::text("no", 403))
}

fn refuse() -> BeforeFn {
    before_fn(|ctx| async move { Ok(if is_member(&ctx) { Before::Next(Value::Undefined) } else { refused() }) })
}

/// A plugin that lets members in.
struct Gate;

impl Plugin for Gate {
    fn name(&self) -> &str {
        "gate"
    }
    fn before<'a>(&'a self, ctx: &'a Arc<Ctx>, _rule: &'a Value) -> BoxFuture<'a, fyrqo::Result<Before>> {
        Box::pin(async move { Ok(if is_member(ctx) { Before::Next(Value::Undefined) } else { refused() }) })
    }
}

/// A plugin that only puts a value on `ctx`, and refuses nobody; it keeps the cookie each time it was asked.
#[derive(Default)]
struct Cms {
    asked: Mutex<Vec<Option<String>>>,
    /// It gives the visitor's country, and this where there is none.
    without_country: Option<fn() -> fyrqo::Result<Value>>,
}

impl Plugin for Cms {
    fn name(&self) -> &str {
        "cms"
    }
    fn derive<'a>(&'a self, ctx: &'a Arc<Ctx>) -> BoxFuture<'a, fyrqo::Result<Value>> {
        self.asked.lock().unwrap().push(ctx.header("cookie").map(str::to_string));
        let country = ctx.platform.country();
        Box::pin(async move {
            match (self.without_country, country) {
                (Some(refuse), None) => refuse(),
                (Some(_), Some(country)) => Ok(Value::object([("cms", Value::str(country))])),
                (None, _) => Ok(Value::object([("cms", Value::str("a, b"))])),
            }
        })
    }
}

/// The value of [`Cms`], as a loader reads it.
fn posts() -> LoadFn {
    load_fn(|ctx| async move { Ok(ctx.derived("cms")) })
}

fn options(json: &str) -> AppOptions {
    AppOptions::from_json(json).unwrap()
}

#[test]
fn a_route_some_requests_are_refused_at_is_kept_by_the_server_alone_which_asks_every_visitor() {
    let news = || page(says("members"));
    let data = || endpoint(says("members"));
    let mut guarded = news();
    guarded.page.as_mut().unwrap().guard = Some(member());
    let mut guarded_data = data();
    guarded_data.endpoint.as_mut().unwrap().guard = Some(member());
    let mut hooked = news();
    hooked.page.as_mut().unwrap().before = vec![refuse()];
    let apps = [
        ("a guard of its own", built(guarded, |b| b)),
        ("a guard of its layout", built(under(news(), LayoutModule { guard: Some(member()), ..layout() }), |b| b)),
        ("a guard of an endpoint", built(guarded_data, |b| b)),
        ("a `before` of its own", built(hooked, |b| b)),
        ("a `before` of its layout", built(under(data(), LayoutModule { before: vec![refuse()], ..layout() }), |b| b)),
        ("the app's `before`", built(news(), |b| b.before(refuse()))),
        ("a plugin's `before`", built(data(), |b| b.plugin(Arc::new(Gate)))),
    ];
    for (how, app) in apps {
        let host = Host::new();
        for state in ["MISS", "HIT"] {
            let res = ask(&app, &host, MEMBER);
            assert_eq!((res.status, res.state.as_str(), res.cache.as_str()), (200, state, PRIVATE), "{how}");
            assert_eq!(res.shows, "members");
        }
        let guest = ask(&app, &host, GUEST);
        assert_eq!(guest.status, 403, "{how}");
        assert!(!guest.body.contains("members"), "{how}");
    }
}

#[test]
fn an_operation_with_security_its_own_or_the_apps_is_kept_by_the_server_alone() {
    let host = Host::new();
    let signed_in: &[(&str, &str)] = &[("authorization", "Bearer t0ken")];
    let schemes = r#""security": { "bearer": { "type": "http", "scheme": "bearer" } }"#;
    let op = fyrqo::schema::Operation { security: Some(vec!["bearer".into()]), ..Default::default() };
    let own = built(endpoint(says("members")), |b| {
        b.options(options(&format!(r#"{{ "api": {{ {schemes}, "securityCheck": "enforce" }} }}"#)))
            .operations(HashMap::from([("GET /x".to_string(), op)]))
    });
    assert_eq!(ask(&own, &host, signed_in).cache, PRIVATE);
    assert_eq!(ask(&own, &host, GUEST).status, 401);
    // Without `enforce` the app checks alone: the credential is needed all the same.
    let by_app = built(endpoint(says("members")), |b| {
        b.options(options(&format!(r#"{{ "api": {{ {schemes}, "defaultSecurity": ["bearer"] }} }}"#)))
    });
    assert_eq!(ask(&by_app, &host, signed_in).cache, PRIVATE);
}

#[test]
fn its_own_cache_says_otherwise_and_a_route_nobody_is_refused_at_stays_public() {
    let host = Host::new();
    let mut own = page(says("everybody"));
    let p = own.page.as_mut().unwrap();
    (p.guard, p.cache) = (Some(member()), Some("public, max-age=30".to_string()));
    assert_eq!(ask(&built(own, |b| b), &host, MEMBER).cache, "public, max-age=30");
    assert_eq!(ask(&built(page(says("everybody")), |b| b), &host, GUEST).cache, PUBLIC);
    // `null` turns a plugin's hooks off for the route.
    let mut off = page(says("everybody"));
    off.rules = rule_set(
        r#"{ "page": {
            "revalidate": { "after": 60 },
            "plugins": { "gate": null },
            "from": { "revalidate": "x/+page", "gate": "x/+page" }
        } }"#,
    );
    let res = ask(&built(off, |b| b.plugin(Arc::new(Gate))), &host, GUEST);
    assert_eq!((res.status, res.cache.as_str()), (200, PUBLIC));
    // A plugin without a `before` refuses nobody.
    let adds = built(page(says("everybody")), |b| b.plugin(Arc::new(Cms::default())));
    assert_eq!(ask(&adds, &host, GUEST).cache, PUBLIC);
}

/// An endpoint that answers with these bytes, and with their type when they have one.
fn bytes(body: &'static [u8], kind: Option<&'static str>) -> Route {
    let mut route = endpoint(says(""));
    let get = handler_fn(move |_| async move {
        let mut res = Response::new(Body::from(body.to_vec()));
        if let Some(kind) = kind {
            res.headers_mut().insert("content-type", kind.parse().unwrap());
        }
        Ok(res)
    });
    route.endpoint.as_mut().unwrap().handlers.insert("GET".to_string(), get);
    route
}

#[test]
fn a_copy_is_kept_of_a_text_alone_and_has_the_type_of_the_answer() {
    let latin = Some("text/plain; charset=iso-8859-1");
    let table: &[u8] = b"\xef\xbb\xbfa,b";
    let kinds: [(&'static [u8], Option<&'static str>, bool); 5] = [
        (&[0, 200, 255, 254, 65], None, false),
        (b"Gr\xfc\xdfe", latin, false),
        ("Grüße".as_bytes(), None, true),
        (b"", None, true),
        (table, Some("text/csv"), true),
    ];
    for (body, kind, kept) in kinds {
        let host = Host::new();
        let remote = Remote::new(&host);
        let apps = [built(bytes(body, kind), |b| b), built(bytes(body, kind), |b| b.cache(remote.clone()))];
        for app in apps {
            let states = if kept { ["MISS", "HIT", "HIT"] } else { [""; 3] };
            for state in states {
                let request = fyrqo::http::Request::builder().uri("http://site.test/x").body(Body::Empty).unwrap();
                let res = futures_executor::block_on(app.fetch(request, host.clone()));
                let header = |name: &str| res.headers().get(name).map(|v| v.to_str().unwrap().to_string());
                assert_eq!(
                    (header("content-type").as_deref(), header("x-fyrqo-cache")),
                    (kind, (!state.is_empty()).then(|| state.to_string()))
                );
                assert_eq!(futures_executor::block_on(res.into_body().bytes(None)).unwrap().to_vec(), body);
            }
        }
        assert_eq!(remote.keys().len(), usize::from(kept));
    }
}

/// An endpoint that sets a header through `ctx`, then answers how often it ran.
fn setting(name: &'static str, value: &'static str) -> Route {
    let runs = AtomicU32::new(0);
    endpoint(load_fn(move |ctx| {
        ctx.set_header(name, value);
        let run = format!("run {}", runs.fetch_add(1, SeqCst) + 1);
        async move { Ok(Value::str(run)) }
    }))
}

#[test]
fn what_an_endpoint_says_through_ctx_counts_for_the_copy() {
    let host = Host::new();
    // A cookie or `private`: the answer is one visitor's, whatever the `cache` of the route.
    for own in [None, Some("public, max-age=30".to_string())] {
        for (name, value) in [("set-cookie", "id=ada"), ("cache-control", "private")] {
            let mut route = setting(name, value);
            route.endpoint.as_mut().unwrap().cache.clone_from(&own);
            let app = built(route, |b| b);
            // The render that found out is not theirs.
            for run in ["run 2", "run 3"] {
                let res = ask(&app, &host, GUEST);
                assert_eq!((res.state.as_str(), res.shows.as_str()), ("", run), "{name}, {own:?}");
                if name == "set-cookie" {
                    assert_eq!(res.sets[0], value);
                } else {
                    assert_eq!(res.cache, value);
                }
            }
        }
    }
    // Another header stays with the copy.
    let app = built(setting("x-edition", "7"), |b| b);
    for state in ["MISS", "HIT"] {
        let res = ask(&app, &host, GUEST);
        assert_eq!((res.state.as_str(), res.shows.as_str(), res.sets[1].as_str()), (state, "run 1", "7"));
    }
}

#[test]
fn what_a_hook_sets_for_one_visitor_stays_off_the_copy_everybody_gets() {
    let visitor = hook_fn(|ctx: Arc<Ctx>, next: fyrqo::app::Next| async move {
        ctx.set_header("x-edition", if is_member(&ctx) { "member" } else { "guest" });
        Ok(next.resolve(ctx).await)
    });
    let limited = || options(r#"{ "rateLimit": { "/x": { "limit": 9, "window": 60 } } }"#);
    for route in [page(says("news")), endpoint(says("news"))] {
        let (app, host) = (built(route, |b| b.hooks(visitor.clone()).options(limited())), Host::new());
        for state in ["MISS", "HIT"] {
            let res = ask(&app, &host, MEMBER);
            assert_eq!((res.state.as_str(), res.cache.as_str(), res.sets[1].as_str()), (state, PUBLIC, ""));
            // Where they stand with the rate limit is what the server itself says to each.
            assert!(res.limits[0].contains("r=") && res.limits[1].contains("q=9"), "{:?}", res.limits);
        }
    }
    // It is on the answer that visitor alone gets.
    let own = setting("cache-control", "private");
    let res = ask(&built(own, |b| b.hooks(visitor).options(limited())), &Host::new(), MEMBER);
    assert_eq!((res.state.as_str(), res.sets[1].as_str()), ("", "member"));
}

#[test]
fn an_answer_with_the_sessions_cookie_is_for_one_visitor_whatever_else_says_that_caches_may_keep_it() {
    const ALL: &str = "public, max-age=300, s-maxage=3600";
    let signs_in = hook_fn(|ctx: Arc<Ctx>, next: fyrqo::app::Next| async move {
        if is_member(&ctx) {
            ctx.session_set("user", &Value::str("ada"))?;
        }
        Ok(next.resolve(ctx).await)
    });
    let plain = |cache: Option<&str>| {
        let mut route = page(says("news"));
        let p = route.page.as_mut().unwrap();
        (p.revalidate, p.cache) = (None, cache.map(str::to_string));
        route
    };
    let set = format!(
        r#""CDN-Cache-Control": "{ALL}", "Surrogate-Control": "{ALL}", "Cloudflare-CDN-Cache-Control": "{ALL}""#
    );
    let config = |cache: &str| {
        let session = r#""session": { "cookie": "sid", "secretEnv": "SESSION_KEYS" }"#;
        options(&format!(r#"{{ {session}, "headers": [{{ "path": "/", "set": {{ {set}{cache} }} }}] }}"#))
    };
    let by_config = format!(r#", "Cache-Control": "{ALL}""#);
    for (route, cache) in [(plain(None), by_config.as_str()), (plain(Some(ALL)), ""), (page(says("news")), "")] {
        let (app, host) = (built(route, |b| b.hooks(signs_in.clone()).options(config(cache))), Host::new());
        let everybody = ask(&app, &host, GUEST);
        assert!(everybody.cache.starts_with("public") && everybody.sets[0].is_empty(), "{}", everybody.cache);
        assert_eq!(everybody.cdn, [ALL; 3]);
        let own = ask(&app, &host, MEMBER);
        assert!(own.sets[0].starts_with("sid="), "{}", own.sets[0]);
        assert_eq!((own.cache.as_str(), own.cdn), ("private, no-store", Default::default()));
    }
}

#[test]
fn the_handler_or_a_hook_wins_over_the_cache_of_an_endpoint() {
    let host = Host::new();
    let own = "public, max-age=30";
    let endpoint_of = |mut route: Route, revalidate: Option<Revalidate>| {
        let e = route.endpoint.as_mut().unwrap();
        (e.cache, e.revalidate) = (Some(own.to_string()), revalidate);
        route
    };
    let app = built(endpoint_of(setting("cache-control", "private"), None), |b| b);
    assert_eq!(ask(&app, &host, GUEST).cache, "private");
    for revalidate in [None, Some(Revalidate::after(60.0))] {
        let signed_in = hook_fn(|ctx: Arc<Ctx>, next: fyrqo::app::Next| async move {
            if is_member(&ctx) {
                ctx.set_header("cache-control", "private, no-store");
            }
            Ok(next.resolve(ctx).await)
        });
        let app = built(endpoint_of(endpoint(says("data")), revalidate), |b| b.hooks(signed_in));
        assert_eq!(ask(&app, &host, MEMBER).cache, "private, no-store");
        assert_eq!(ask(&app, &host, GUEST).cache, own);
    }
}

/// What a render can read of its request and host.
fn seen(ctx: &Ctx) -> String {
    let p = &ctx.platform;
    let visitor = [
        ctx.header("cookie").map(str::to_string),
        ctx.cookie("id"),
        p.client_address(),
        p.country(),
        p.trace_id(),
        p.request_id(),
        ctx.tls_peer().map(|t| t.subject.clone()),
        Some(ctx.local("user").to_js_string()).filter(|u| u != "undefined"),
    ];
    format!("{} {:?}", ctx.env("REGION").unwrap_or_default(), visitor.into_iter().flatten().collect::<Vec<_>>())
}

#[test]
fn the_shared_render_has_the_hosts_platform_and_nothing_of_the_visitor_in_production_and_in_dev() {
    let load = || {
        load_fn(|ctx: Arc<Ctx>| async move {
            ctx.platform.wait_until(Box::pin(async {}));
            Ok(Value::str(seen(&ctx)))
        })
    };
    let signed_in = hook_fn(|ctx: Arc<Ctx>, next: fyrqo::app::Next| async move {
        ctx.set_local("user", Value::str("ada"));
        Ok(next.resolve(ctx).await)
    });
    for dev in [false, true] {
        for route in [page(load()), endpoint(load())] {
            let app = built(route, |b| b.hooks(signed_in.clone()).options(AppOptions { dev, ..AppOptions::default() }));
            let host = Host::new();
            let res = ask(&app, &host, &[("cookie", "id=1")]);
            assert_eq!((res.status, res.state.as_str()), (200, if dev { "" } else { "MISS" }));
            assert_eq!(res.shows.replace("\\\"", "\""), "eu []", "dev: {dev}");
            assert_eq!(host.waiting(), 1);
        }
    }
}

#[test]
fn the_shared_render_has_what_the_plugins_derive_made_without_the_visitor() {
    for dev in [false, true] {
        let loads = under(page(posts()), LayoutModule { load: Some(posts()), ..layout() });
        for route in [loads, endpoint(posts())] {
            let cms = Arc::new(Cms::default());
            let more = |b: AppBuilder| b.plugin(cms.clone()).options(AppOptions { dev, ..AppOptions::default() });
            let res = ask(&built(route, more), &Host::new(), &[("cookie", "id=1")]);
            assert_eq!((res.status, res.shows.as_str()), (200, "a, b"));
            // Once for the visitor, once for everybody.
            assert_eq!(*cms.asked.lock().unwrap(), [Some("id=1".to_string()), None], "dev: {dev}");
        }
    }
}

/// `handleError`: the `where` and the message of each error reported.
fn reports(b: AppBuilder) -> (AppBuilder, Arc<Mutex<Vec<String>>>) {
    let errors = Arc::new(Mutex::new(Vec::new()));
    let kept = errors.clone();
    let on_error = error_fn(move |input: Value| {
        let message = input.get("error").get("message").to_js_string();
        kept.lock().unwrap().push(format!("{}: {message}", input.get("where").to_js_string()));
        async { Ok(Value::Undefined) }
    });
    (b.on_error(on_error), errors)
}

#[test]
fn a_plugin_that_needs_a_visitor_to_derive_gives_each_a_render_of_their_own() {
    // It may say so by failing, or with an answer it returns.
    let ways: [fn() -> fyrqo::Result<Value>; 3] = [
        || Err(fyrqo::other("no country")),
        || Ok(fyrqo::answers::caught(fyrqo::error(401, "no country"))),
        || Ok(fyrqo::answers::caught(fyrqo::redirect("/login", 303))),
    ];
    for (n, refuse) in ways.into_iter().enumerate() {
        let plugin = Arc::new(Cms { without_country: Some(refuse), ..Cms::default() });
        let (b, errors) = reports(App::builder().route(page(posts())).plugin(plugin));
        let (app, host) = (b.build().unwrap(), Host::new());
        for _ in 0..2 {
            let res = ask(&app, &host, GUEST);
            assert_eq!((res.status, res.state.as_str(), res.shows.as_str()), (200, "", "IN"), "way {n}");
        }
        let reported = errors.lock().unwrap();
        assert_eq!(reported.len(), 1, "way {n}: {reported:?}");
        assert!(reported[0].starts_with("regenerate: "), "way {n}: {reported:?}");
    }
}

#[test]
fn an_error_of_the_shared_render_is_the_answer_reported_once_and_a_thrown_404_is_none() {
    for dev in [false, true] {
        for missing in [false, true] {
            let loads = Arc::new(AtomicU32::new(0));
            let counted = loads.clone();
            let load = load_fn(move |_| {
                counted.fetch_add(1, SeqCst);
                async move { Err(if missing { fyrqo::not_found() } else { fyrqo::other("no database") }) }
            });
            let (b, errors) = reports(App::builder().route(page(load)));
            let app = b.options(AppOptions { dev, ..AppOptions::default() }).build().unwrap();
            assert_eq!(ask(&app, &Host::new(), GUEST).status, if missing { 404 } else { 500 });
            assert_eq!(loads.load(SeqCst), 1, "dev: {dev}");
            let reported: &[&str] = if missing { &[] } else { &["request: no database"] };
            assert_eq!(*errors.lock().unwrap(), reported, "dev: {dev}");
        }
    }
}

#[test]
fn the_shared_render_audits_without_the_visitor_and_has_no_session_and_says_why() {
    let events = Arc::new(Mutex::new(Vec::new()));
    let kept = events.clone();
    let audit: fyrqo::app::AuditFn = Arc::new(move |event: Value| {
        let [name, ip, user] = ["event", "ip", "user"].map(|k| event.get(k).to_js_string());
        kept.lock().unwrap().push(format!("{name} {ip} {user}"));
        Box::pin(async { Ok(Value::Undefined) })
    });
    let load = load_fn(|ctx: Arc<Ctx>| async move {
        ctx.audit("news.rendered", Value::Undefined);
        ctx.session_get("user")
    });
    let (b, errors) = reports(App::builder().route(page(load)).audit(audit));
    let app = b.build().unwrap();
    assert_eq!(ask(&app, &Host::new(), GUEST).status, 500);
    assert_eq!(*events.lock().unwrap(), ["news.rendered null null"]);
    assert!(errors.lock().unwrap()[0].contains("rendered for everybody"), "{errors:?}");
}

/// The app of build `id`, whose copies are in `store`: they name a file of that build.
fn build(id: &str, store: &Arc<Remote>, endpoint_too: bool) -> App {
    let name = Value::str(format!("Cart-{id}.js"));
    let load = load_fn(move |_| {
        let name = name.clone();
        async move { Ok(name) }
    });
    let manifest =
        ClientManifest::from_json(&format!(r#"{{ "islands": {{}}, "loader": "", "cacheId": "{id}" }}"#)).unwrap();
    let route = if endpoint_too { endpoint(load) } else { page(load) };
    built(route, |b| b.manifest(manifest).cache(store.clone()))
}

#[test]
fn a_copy_of_another_build_counts_as_missing() {
    for kind in [false, true] {
        let host = Host::new();
        let store = Remote::new(&host);
        let (one, two) = (build("one", &store, kind), build("two", &store, kind));
        assert_eq!(ask(&one, &host, GUEST).state, "MISS");
        host.settle();
        let after = ask(&two, &host, GUEST);
        assert_eq!((after.state.as_str(), after.shows.as_str()), ("MISS", "Cart-two.js"));
        host.settle();
        // The servers of the earlier build that still run keep theirs, and a new server of a build finds its copy.
        assert_eq!(ask(&one, &host, GUEST).shows, "Cart-one.js");
        let more = ask(&build("two", &store, kind), &host, GUEST);
        assert_eq!((more.state.as_str(), more.shows.as_str()), ("HIT", "Cart-two.js"));
        let get = if kind { "GET " } else { "" };
        assert_eq!(store.keys(), [format!("one:{get}site.test/x"), format!("two:{get}site.test/x")]);
    }
}

/// `/x`, showing how often it was rendered, with its copies in `store`; `/drop` calls `revalidate_path("/x")`.
struct News {
    host: Arc<Host>,
    store: Arc<Remote>,
    app: App,
    errors: Arc<Mutex<Vec<String>>>,
}

impl News {
    fn new() -> News {
        Self::with(Revalidate::after(60.0), HashMap::new())
    }
    fn with(revalidate: Revalidate, seed: HashMap<String, CacheEntry>) -> News {
        Self::made(revalidate, seed, AppOptions::default())
    }
    fn made(revalidate: Revalidate, seed: HashMap<String, CacheEntry>, options: AppOptions) -> News {
        let renders = AtomicU32::new(0);
        let mut route = page(load_fn(move |_| {
            let n = renders.fetch_add(1, SeqCst) + 1;
            async move { Ok(Value::str(format!("render {n}"))) }
        }));
        route.page.as_mut().unwrap().revalidate = Some(revalidate);
        let host = Host::new();
        let store = Remote::new(&host);
        let (b, errors) = reports(App::builder().options(options).route(route).cache(store.clone()).seed(seed));
        let drop = |ctx: Arc<Ctx>| async move {
            ctx.revalidate_path("/x").await;
            Ok(fyrqo::json(&true))
        };
        let app = b.api(fyrqo::http::Method::GET, "/drop", drop).build().unwrap();
        News { host, store, app, errors }
    }
    fn ask(&self) -> (String, String) {
        self.at("/x")
    }
    fn at(&self, path: &str) -> (String, String) {
        let res = futures_executor::block_on(request(&self.app, &self.host, path, GUEST));
        assert_eq!(res.status, 200);
        (res.state, res.shows)
    }
    fn drop(&self) {
        self.at("/drop");
    }
}

fn answer(state: &str, shows: &str) -> (String, String) {
    (state.to_string(), shows.to_string())
}

/// A copy another server stored.
fn copy(shows: &str, time: f64) -> CacheEntry {
    let headers = vec![("content-type".to_string(), "text/html; charset=utf-8".to_string())];
    CacheEntry { body: format!("<p>{shows}</p>"), status: 200, headers, time }
}

#[test]
fn a_store_that_never_answers_a_read_costs_a_short_wait_and_one_report() {
    let news = News::new();
    news.store.reads_hang.store(true, SeqCst);
    for n in 1..=3 {
        let mut request = request(&news.app, &news.host, "/x?again", GUEST);
        assert!(polled(&mut request).is_none());
        news.host.wait(999.0);
        assert!(polled(&mut request).is_none());
        news.host.wait(1.0);
        let res = polled(&mut request).expect("the page is rendered");
        assert_eq!((res.status, res.shows), (200, format!("render {n}")));
        // This instance's own copy is not asked of the store while it is on its way there.
        news.host.settle();
    }
    assert_eq!(*news.errors.lock().unwrap(), ["regenerate: `get` took more than 1000 ms"]);
    // It works again, and then a second outage is a second report.
    news.store.reads_hang.store(false, SeqCst);
    assert_eq!(news.at("/x?again"), answer("HIT", "render 3"));
    news.store.reads_hang.store(true, SeqCst);
    let mut request = request(&news.app, &news.host, "/x?again", GUEST);
    assert!(polled(&mut request).is_none());
    news.host.wait(1000.0);
    assert!(polled(&mut request).is_some());
    assert_eq!(news.errors.lock().unwrap().len(), 2);
}

#[test]
fn a_store_that_never_answers_a_write_holds_nobody_up_and_is_reported_once() {
    let news = News::new();
    news.store.writes_hang.store(true, SeqCst);
    assert_eq!(news.ask(), answer("MISS", "render 1"));
    // This instance answers from the copy it made.
    assert_eq!(news.ask(), answer("HIT", "render 1"));
    assert_eq!(news.at("/x?page=2"), answer("MISS", "render 2"));
    news.host.settle();
    assert_eq!(*news.errors.lock().unwrap(), ["regenerate: `set` took more than 10000 ms"]);
}

#[test]
fn a_copy_is_written_behind_the_answer_and_can_be_served_as_long_as_its_rule_says() {
    let news = News::new();
    assert_eq!(news.ask(), answer("MISS", "render 1"));
    // The write is the host's to keep alive; a visitor meanwhile gets the copy.
    assert_eq!(news.host.waiting(), 1);
    assert_eq!(news.ask(), answer("HIT", "render 1"));
    news.host.settle();
    assert_eq!(news.store.keys(), ["site.test/x"]);
    assert_eq!(news.ask(), answer("HIT", "render 1"));
    assert_eq!(news.store.writes.lock().unwrap()[0].2, 60.0 + 86_400.0);
    // A copy with no end still leaves the store one day.
    let news = News::with(Revalidate { tags: vec!["news".into()], ..Revalidate::default() }, HashMap::new());
    news.ask();
    assert_eq!(news.store.writes.lock().unwrap()[0].2, 2_592_000.0);
}

#[test]
fn visitors_who_asked_before_the_copy_was_there_get_it_too_whatever_the_store_answers_them() {
    let news = News::new();
    let mut asked = [(); 3].map(|()| request(&news.app, &news.host, "/x", GUEST));
    news.store.reads_hang.store(true, SeqCst);
    for visitor in &mut asked {
        assert!(polled(visitor).is_none());
    }
    news.store.reads_hang.store(false, SeqCst);
    // What the store found for each: nothing yet, or the copy before.
    let old = copy("old", news.host.now_ms() - 90_000.0);
    for ((visitor, found), state) in asked.iter_mut().zip([None, None, Some(old)]).zip(["MISS", "HIT", "HIT"]) {
        {
            let mut kept = news.store.kept.lock().unwrap();
            kept.clear();
            kept.extend(found.map(|copy| ("site.test/x".to_string(), copy)));
        }
        let res = polled(visitor).expect("nobody waits for the write");
        assert_eq!((res.state, res.shows), answer(state, "render 1"));
    }
    news.host.settle();
    assert_eq!(news.store.written(), ["render 1"]);
}

#[test]
fn a_host_that_ended_the_work_before_the_write_was_done_leaves_it_to_the_store_again() {
    let news = News::new();
    assert_eq!(news.ask(), answer("MISS", "render 1"));
    news.host.tasks.lock().unwrap().clear();
    assert_eq!(news.ask(), answer("HIT", "render 1"));
    let newer = copy("by another server", news.host.now_ms() + 21_000.0);
    news.store.kept.lock().unwrap().insert("site.test/x".into(), newer);
    news.host.wait(21_001.0);
    assert_eq!(news.ask(), answer("HIT", "by another server"));
}

#[test]
fn copies_whose_host_ended_the_work_leave_room_for_the_next_ones() {
    let one = options(r#"{ "cache": { "maxEntries": 1 } }"#);
    let news = News::made(Revalidate::after(60.0), HashMap::new(), one);
    for n in 1..=3 {
        news.at(&format!("/x?page={n}"));
    }
    // More than it may keep wait for the store: the third is not one of them.
    assert_eq!(news.host.waiting(), 2);
    news.host.tasks.lock().unwrap().clear();
    news.host.wait(21_001.0);
    news.at("/x?page=4");
    assert_eq!(news.store.written(), ["render 1", "render 2", "render 4"]);
}

#[test]
fn a_refresh_behind_the_old_copy_that_fails_is_reported_once_and_the_copy_stays() {
    let host = Host::new();
    let store = Remote::new(&host);
    store.kept.lock().unwrap().insert("site.test/x".into(), copy("old", host.now_ms() - 120_000.0));
    let load = load_fn(|_| async { Err(fyrqo::other("no database")) });
    let (b, errors) = reports(App::builder().route(page(load)).cache(store));
    let app = b.build().unwrap();
    for n in 1..=2 {
        for _ in 0..3 {
            let res = ask(&app, &host, GUEST);
            assert_eq!((res.state.as_str(), res.shows.as_str()), ("STALE", "old"));
        }
        host.settle();
        assert_eq!(*errors.lock().unwrap(), vec!["regenerate: no database"; n]);
    }
}

#[test]
fn a_refresh_behind_the_old_copy_that_finds_the_page_gone_ends_the_copy() {
    type Finds = fn() -> fyrqo::Error;
    let gone: [(Finds, u16); 3] =
        [(|| fyrqo::not_found(), 404), (|| fyrqo::error(410, "gone"), 410), (|| fyrqo::redirect("/archive", 303), 303)];
    let old = |host: &Arc<Host>| copy("old", host.now_ms() - 120_000.0);
    for (finds, status) in gone {
        for by_the_build in [false, true] {
            let host = Host::new();
            let store = Remote::new(&host);
            let mut seed = HashMap::new();
            if by_the_build {
                seed.insert("/x".to_string(), old(&host));
            } else {
                store.kept.lock().unwrap().insert("site.test/x".into(), old(&host));
            }
            let load = load_fn(move |_| async move { Err(finds()) });
            let (b, errors) = reports(App::builder().route(page(load)).cache(store.clone()).seed(seed));
            let app = b.build().unwrap();
            let res = ask(&app, &host, GUEST);
            assert_eq!((res.state.as_str(), res.shows.as_str()), ("STALE", "old"));
            host.settle();
            assert_eq!(ask(&app, &host, GUEST).status, status);
            assert!(store.keys().is_empty());
            assert!(errors.lock().unwrap().is_empty(), "{errors:?}");
        }
    }
    // A server error is a failure: the copy stays.
    let host = Host::new();
    let load = load_fn(|_| async { Err(fyrqo::error(503, "later")) });
    let (b, errors) = reports(App::builder().route(page(load)).seed(HashMap::from([("/x".to_string(), old(&host))])));
    let app = b.build().unwrap();
    for n in 1..=2 {
        assert_eq!(ask(&app, &host, GUEST).shows, "old");
        host.settle();
        assert_eq!(errors.lock().unwrap().len(), n);
    }
}

#[test]
fn a_page_that_is_gone_leaves_the_store_also_while_its_last_copy_waits_to_be_written() {
    let runs = Arc::new(AtomicU32::new(0));
    let load = load_fn(move |_| {
        let n = runs.fetch_add(1, SeqCst) + 1;
        async move { if n < 3 { Ok(Value::str(format!("render {n}"))) } else { Err(fyrqo::not_found()) } }
    });
    let mut route = page(load);
    route.page.as_mut().unwrap().revalidate = Some(Revalidate::after(0.1));
    let host = Host::new();
    let store = Remote::new(&host);
    let app = built(route, |b| b.cache(store.clone()));
    assert_eq!(ask(&app, &host, GUEST).shows, "render 1");
    host.settle();
    // The second copy waits for its second when the third render finds nothing.
    for shows in ["render 1", "render 2"] {
        host.wait(200.0);
        let res = ask(&app, &host, GUEST);
        assert_eq!((res.state.as_str(), res.shows.as_str()), ("STALE", shows));
        host.go_on();
    }
    assert_eq!(ask(&app, &host, GUEST).status, 404);
    host.settle();
    assert!(store.keys().is_empty());
}

#[test]
fn an_answer_that_could_not_be_shared_does_not_keep_the_next_ones_out_of_the_cache() {
    // The loader finds no data the first times, and says that nobody keeps such an answer.
    let without = |times: u32, revalidate: Revalidate| {
        let runs = AtomicU32::new(0);
        let mut route = page(load_fn(move |ctx: Arc<Ctx>| {
            let n = runs.fetch_add(1, SeqCst) + 1;
            if n <= times {
                ctx.set_header("cache-control", "no-store");
            }
            async move { Ok(Value::str(format!("render {n}"))) }
        }));
        route.page.as_mut().unwrap().revalidate = Some(revalidate);
        built(route, |b| b)
    };
    let tagged = || Revalidate { tags: vec!["news".into()], ..Revalidate::default() };
    // The first good answer brings the cache back.
    for revalidate in [Revalidate::after(3600.0), tagged()] {
        let (app, host) = (without(2, revalidate), Host::new());
        let states = [(); 5].map(|()| ask(&app, &host, GUEST).state);
        assert_eq!(states, ["", "", "MISS", "HIT", "HIT"]);
    }
    // It is tried again after a few seconds, however long a copy is fresh.
    let (app, host) = (without(4, tagged()), Host::new());
    let before = [(); 2].map(|()| ask(&app, &host, GUEST).state);
    host.wait(5000.0);
    let after = [(); 3].map(|()| ask(&app, &host, GUEST).state);
    assert_eq!((before, after), (["", ""].map(String::from), ["", "MISS", "HIT"].map(String::from)));
}

#[test]
fn a_page_that_greets_a_new_visitor_with_a_cookie_is_not_rendered_twice_for_every_other_one() {
    let runs = Arc::new(AtomicU32::new(0));
    let count = runs.clone();
    let mut route = page(load_fn(move |ctx: Arc<Ctx>| {
        count.fetch_add(1, SeqCst);
        if ctx.header("cookie").is_none() {
            ctx.set_header("set-cookie", "known=1");
        }
        async { Ok(Value::Undefined) }
    }));
    route.page.as_mut().unwrap().revalidate = Some(Revalidate::after(3600.0));
    let (app, host) = (built(route, |b| b), Host::new());
    for _ in 0..10 {
        ask(&app, &host, &[("cookie", "known=1")]);
    }
    // The render for everybody was tried twice.
    assert_eq!(runs.load(SeqCst), 12);
}

#[test]
fn what_is_dropped_while_it_is_written_is_not_served_and_does_not_stay_in_the_store() {
    let news = News::new();
    news.ask();
    news.drop();
    news.host.settle();
    assert!(news.store.keys().is_empty());
    assert_eq!(news.ask(), answer("MISS", "render 2"));
    news.drop();
    assert_eq!(news.ask(), answer("MISS", "render 3"));
    news.host.settle();
    assert_eq!(news.ask(), answer("HIT", "render 3"));
}

#[test]
fn a_key_is_written_once_a_second_and_the_newest_copy_wins() {
    let news = News::new();
    for n in 1..=3 {
        assert_eq!(news.ask(), answer("MISS", &format!("render {n}")));
        // A visitor in between gets the newest copy, written or not.
        assert_eq!(news.ask(), answer("HIT", &format!("render {n}")));
        if n < 3 {
            news.drop();
        }
    }
    // Another key does not wait for this one.
    assert_eq!(news.at("/x?page=2"), answer("MISS", "render 4"));
    assert_eq!(news.store.written(), ["render 1", "render 4"]);
    news.host.settle();
    assert_eq!(news.store.written(), ["render 1", "render 4", "render 3"]);
    let at: Vec<f64> = news.store.writes.lock().unwrap().iter().map(|w| w.1).collect();
    assert!(at[2] - at[0] >= 1000.0, "{at:?}");
    assert_eq!(news.ask(), answer("HIT", "render 3"));
    // A write that is done counts too: the next one waits for its second.
    news.drop();
    assert_eq!(news.ask(), answer("MISS", "render 5"));
    assert_eq!(news.store.written().len(), 3);
    news.host.settle();
    assert_eq!(news.store.written()[3], "render 5");
    // A second at most, also when the clock was set back meanwhile.
    news.drop();
    news.host.wait(-3_600_000.0);
    let since = news.host.now_ms();
    assert_eq!(news.ask(), answer("MISS", "render 6"));
    news.host.settle();
    let last = news.store.writes.lock().unwrap().last().cloned();
    assert_eq!(last.map(|(copy, at, _)| (copy, at - since)), Some(("render 6".to_string(), 1000.0)));
}

#[test]
fn the_copy_the_build_made_stays_in_memory_until_a_newer_one_is_there() {
    let built = |age: f64| HashMap::from([("/x".to_string(), copy("built", Host::new().now_ms() - age * 1000.0))]);
    let news = News::with(Revalidate::after(60.0), built(0.0));
    for _ in 0..3 {
        assert_eq!(news.ask(), answer("HIT", "built"));
    }
    assert!(news.store.written().is_empty());
    news.drop();
    assert_eq!(news.ask(), answer("MISS", "render 1"));

    let news = News::with(Revalidate::after(60.0), built(120.0));
    assert_eq!(news.ask(), answer("STALE", "built"));
    news.host.settle();
    assert_eq!(news.ask(), answer("HIT", "render 1"));
    // Another server's copy is newer than the build's too, and stays the one after the store lost it.
    let news = News::with(Revalidate::after(60.0), built(0.0));
    let newer = CacheEntry { body: "<p>newer</p>".into(), ..built(0.0)["/x"].clone() };
    news.store.kept.lock().unwrap().insert("site.test/x".into(), newer);
    assert_eq!(news.ask(), answer("HIT", "newer"));
    news.store.kept.lock().unwrap().clear();
    assert_eq!(news.ask(), answer("MISS", "render 1"));
}
