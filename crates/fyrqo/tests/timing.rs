//! `Server-Timing` (RFC 0029): the same phase names and route as the TS handler, for the cases of
//! `fixtures/server-timing.json` (`packages/fyrqo/test/server/timing.test.ts` reads it too). Names only: the times
//! differ by nature.

use futures_executor::block_on;
use fyrqo::app::{Before, LayoutModule, before_fn, load_fn};
use fyrqo::defaults::{ROUTE_HEADER, TIMING_HEADER};
use fyrqo::timing::Observe;
use fyrqo::{
    App, AppOptions, Body, BoxFuture, Method, PageModule, Platform, Request, Route, TestPlatform, Value, json,
};
use std::sync::Arc;

#[derive(serde::Deserialize)]
struct Case {
    path: String,
    accept: String,
    route: Option<String>,
    status: u16,
    names: Vec<String>,
}

#[derive(serde::Deserialize)]
struct Fixture {
    cases: Vec<Case>,
}

fn page(text: &'static str) -> PageModule {
    PageModule::new(Arc::new(move |_r, _p| Box::pin(async move { Ok(Value::html(text.to_string())) })))
}

/// The app of the fixture, as `packages/fyrqo/test/server/timing.test.ts` builds it.
fn app(dev: bool) -> App {
    let mut blog = Route::new("/blog/[slug]");
    let mut p = page("post");
    p.guard = Some(load_fn(|_| async { Ok(Value::Bool(true)) }));
    p.before = vec![before_fn(|_| async { Ok(Before::Next(Value::Undefined)) })];
    p.load = Some(load_fn(|_| async { Ok(Value::str("post")) }));
    blog.page = Some(p);
    blog.layouts = vec![Arc::new(LayoutModule {
        render: Arc::new(|_r, props| {
            let children = props.get("children");
            Box::pin(async move { Ok(children) })
        }),
        load: Some(load_fn(|_| async { Ok(Value::str("site")) })),
        head: None,
        guard: None,
        before: Vec::new(),
        after: Vec::new(),
    })];
    let mut about = Route::new("/about");
    about.page = Some(page("about"));
    let mut private = Route::new("/private");
    let mut p = page("no");
    p.guard = Some(load_fn(|_| async { Ok(Value::Bool(false)) }));
    private.page = Some(p);
    let mut members = Route::new("/members");
    let mut p = page("no");
    p.load = Some(load_fn(|_| async { Err::<Value, _>(fyrqo::error(403, "Members only")) }));
    members.page = Some(p);
    App::builder()
        .route(blog)
        .route(about)
        .route(private)
        .route(members)
        .api(Method::GET, "/api/items", |_ctx| async move { Ok(json(&[1, 2])) })
        .options(AppOptions { dev, ..AppOptions::default() })
        .build()
        .unwrap()
}

/// A host that asks for what `observe` says, as `fyrqo-server` does.
struct Asking(Observe);

impl Platform for Asking {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        TestPlatform::default().now_ms()
    }
    fn sleep(&self, _ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
    fn observe(&self) -> Observe {
        self.0
    }
}

fn request(path: &str, accept: &str) -> Request {
    fyrqo::http::Request::builder()
        .uri(format!("http://site.test{path}"))
        .header("accept", accept)
        .body(Body::Empty)
        .unwrap()
}

fn header(r: &fyrqo::Response, name: &str) -> Option<String> {
    r.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string)
}

fn names(value: Option<String>) -> Vec<String> {
    value
        .unwrap_or_default()
        .split(',')
        .filter_map(|e| e.split(';').next().map(str::trim).filter(|n| !n.is_empty()).map(str::to_string))
        .collect()
}

fn fixture() -> Fixture {
    serde_json::from_str(include_str!("fixtures/server-timing.json")).expect("fixtures/server-timing.json")
}

#[test]
fn a_server_that_asks_gets_the_phases_and_the_route() {
    let served = app(false);
    let asked = Arc::new(Asking(Observe { route: true, timing: true }));
    for c in fixture().cases {
        let r = block_on(served.fetch(request(&c.path, &c.accept), asked.clone()));
        assert_eq!(r.status().as_u16(), c.status, "{}", c.path);
        assert_eq!(names(header(&r, TIMING_HEADER)), c.names, "{}", c.path);
        assert_eq!(header(&r, ROUTE_HEADER), c.route, "{}", c.path);
        assert_eq!(header(&r, "server-timing"), None, "{}", c.path);
        if c.names.iter().any(|n| n == "load") {
            let route = c.route.clone().unwrap_or_default();
            let timing = header(&r, TIMING_HEADER).unwrap_or_default();
            assert!(timing.contains(&format!("load;desc=\"{route}\";dur=")), "{timing}");
        }
    }
}

#[test]
fn dev_writes_server_timing_itself_with_the_total() {
    let dev = app(true);
    for c in fixture().cases {
        let r = block_on(dev.fetch(request(&c.path, &c.accept), Arc::new(TestPlatform::default())));
        let mut expected = c.names.clone();
        expected.push("total".into());
        assert_eq!(names(header(&r, "server-timing")), expected, "{}", c.path);
        assert_eq!(header(&r, TIMING_HEADER), None, "{}", c.path);
        assert_eq!(header(&r, ROUTE_HEADER), None, "{}", c.path);
    }
}

#[test]
fn nothing_is_measured_or_told_unless_asked() {
    let served = app(false);
    let r = block_on(served.fetch(request("/blog/hello", "text/html"), Arc::new(TestPlatform::default())));
    assert_eq!(header(&r, TIMING_HEADER), None);
    assert_eq!(header(&r, ROUTE_HEADER), None);
    assert_eq!(header(&r, "server-timing"), None);
    let route_only = Arc::new(Asking(Observe { route: true, timing: false }));
    let r = block_on(served.fetch(request("/about", "*/*"), route_only));
    assert_eq!(header(&r, ROUTE_HEADER).as_deref(), Some("/about"));
    assert_eq!(header(&r, TIMING_HEADER), None);
}
