//! `revalidate` and `cache` on pages and GET endpoints: the same answers as `test/server/render-options.test.ts`.

use futures_executor::block_on;
use fyrqo::app::{EndpointModule, handler_fn};
use fyrqo::cache::CacheEntry;
use fyrqo::{
    App, AppBuilder, Body, PageModule, Platform, Request, Response, Revalidate, Route, TestPlatform, Value, json,
};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};

fn req(method: &str, uri: &str, headers: &[(&str, &str)]) -> Request {
    let mut b = fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{uri}"));
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::Empty).unwrap()
}

fn send_on(app: &App, r: Request, p: Arc<dyn Platform>) -> (u16, fyrqo::http::HeaderMap, String) {
    block_on(async {
        let res: Response = app.fetch(r, p).await;
        let status = res.status().as_u16();
        let headers = res.headers().clone();
        let body = res.into_body().bytes(None).await.unwrap();
        (status, headers, String::from_utf8(body.to_vec()).unwrap())
    })
}

fn send(app: &App, r: Request) -> (u16, fyrqo::http::HeaderMap, String) {
    send_on(app, r, Arc::new(TestPlatform::default()))
}

const HTML: (&str, &str) = ("accept", "text/html");

/// `/news` (a page counting its renders) and `/api/news` (an endpoint counting its answers), with their options;
/// `POST /api/purge?tag=` calls `revalidateTag`.
fn news(
    page: Option<Revalidate>,
    api: Option<Revalidate>,
    cache: Option<&str>,
) -> (AppBuilder, Arc<AtomicU32>, Arc<AtomicU32>) {
    let (pages, answers) = (Arc::new(AtomicU32::new(0)), Arc::new(AtomicU32::new(0)));
    let mut r = Route::new("/news");
    let mut p = PageModule::new(Arc::new(|_r, props: Value| {
        let html = format!("<p>page {}</p>", props.get("data").to_js_string());
        Box::pin(async move { Ok(Value::html(html)) })
    }));
    p.revalidate = page;
    p.cache = cache.map(str::to_string);
    r.page = Some(p);
    let mut e = EndpointModule { revalidate: api, cache: cache.map(str::to_string), ..Default::default() };
    let a = answers.clone();
    e.handlers.insert(
        "GET".to_string(),
        handler_fn(move |_ctx: Arc<fyrqo::Ctx>| {
            let n = a.fetch_add(1, Ordering::SeqCst) + 1;
            async move { Ok(json(&HashMap::from([("n", n)]))) }
        }),
    );
    let mut endpoint = Route::new("/api/news");
    endpoint.endpoint = Some(e);
    let mut purge = Route::new("/api/purge");
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "POST".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            ctx.revalidate_tag(&ctx.query("tag").unwrap_or_default()).await;
            Ok(json(&true))
        }),
    );
    purge.endpoint = Some(e);
    let c = pages.clone();
    let builder = App::builder().route(r).route(endpoint).route(purge).loader("/news", move |_| {
        let n = c.fetch_add(1, Ordering::SeqCst) + 1;
        async move { Ok(n) }
    });
    (builder, pages, answers)
}

#[test]
fn a_get_endpoint_with_revalidate_is_cached_apart_from_the_page_at_its_url() {
    let (b, pages, answers) = news(Some(Revalidate::after(60.0)), Some(Revalidate::after(60.0)), None);
    let app = b.build().unwrap();
    let (_, h, _) = send(&app, req("GET", "/api/news", &[]));
    assert_eq!(h["x-fyrqo-cache"], "MISS");
    let (_, h, body) = send(&app, req("GET", "/api/news", &[]));
    assert_eq!(h["x-fyrqo-cache"], "HIT");
    assert_eq!(body, r#"{"n":1}"#);
    assert_eq!(h["cache-control"], "public, max-age=0, s-maxage=60, stale-while-revalidate=86400");
    let (_, h, _) = send(&app, req("GET", "/news", &[HTML]));
    assert_eq!(h["x-fyrqo-cache"], "MISS");
    assert_eq!((pages.load(Ordering::SeqCst), answers.load(Ordering::SeqCst)), (1, 1));
    // Only GET and HEAD are answered from the cache.
    let (status, h, _) = send(&app, req("POST", "/api/news", &[]));
    assert_eq!(status, 405);
    assert!(!h.contains_key("x-fyrqo-cache"));
}

#[test]
fn cache_wins_over_the_derived_header_and_no_store_is_never_stored() {
    let (b, _, _) = news(Some(Revalidate::after(60.0)), None, Some("public, max-age=5"));
    let app = b.build().unwrap();
    let (_, h, _) = send(&app, req("GET", "/news", &[HTML]));
    assert_eq!(
        (&h["x-fyrqo-cache"], &h["cache-control"]),
        (&"MISS".parse().unwrap(), &"public, max-age=5".parse().unwrap())
    );
    // An endpoint without revalidate gets its `cache` when the handler sets none.
    let (_, h, _) = send(&app, req("GET", "/api/news", &[]));
    assert_eq!(h["cache-control"], "public, max-age=5");
    let (b, _, _) = news(Some(Revalidate::after(60.0)), None, Some("no-store"));
    let app = b.build().unwrap();
    let (_, h, _) = send(&app, req("GET", "/news", &[HTML]));
    assert!(!h.contains_key("x-fyrqo-cache"));
    assert_eq!(h["cache-control"], "no-store");
}

#[test]
fn stale_false_on_the_route_waits_for_the_fresh_copy() {
    let rule = Revalidate { after: Some(0.03), stale: Some(0.0), ..Revalidate::default() };
    let (b, pages, _) = news(Some(rule), None, None);
    let app = b.build().unwrap();
    let (_, h, _) = send(&app, req("GET", "/news", &[HTML]));
    assert_eq!(h["cache-control"], "public, max-age=0, s-maxage=0.03");
    std::thread::sleep(std::time::Duration::from_millis(40));
    let (_, h, _) = send(&app, req("GET", "/news", &[HTML]));
    assert_eq!(h["x-fyrqo-cache"], "MISS");
    assert_eq!(pages.load(Ordering::SeqCst), 2);
}

#[test]
fn revalidate_tag_drops_the_copies_of_the_routes_with_that_tag_and_no_others() {
    let tagged = |tag: &str| Revalidate { after: Some(3600.0), tags: vec![tag.to_string()], ..Revalidate::default() };
    let (b, pages, answers) = news(Some(tagged("news")), Some(tagged("feed")), None);
    let app = b.build().unwrap();
    send(&app, req("GET", "/news", &[HTML]));
    send(&app, req("GET", "/api/news", &[]));
    send(&app, req("POST", "/api/purge?tag=news", &[("content-type", "application/json")]));
    let (_, h, _) = send(&app, req("GET", "/news", &[HTML]));
    assert_eq!(h["x-fyrqo-cache"], "MISS");
    let (_, h, _) = send(&app, req("GET", "/api/news", &[]));
    assert_eq!(h["x-fyrqo-cache"], "HIT");
    assert_eq!((pages.load(Ordering::SeqCst), answers.load(Ordering::SeqCst)), (2, 1));
}

/// A host that keeps time: the timers it is handed wait in a list for the test to fire.
#[derive(Default)]
struct KeepsTime {
    timers: std::sync::Mutex<Vec<fyrqo::BoxFuture<'static, ()>>>,
    armed: std::sync::atomic::AtomicUsize,
    cancelled: Arc<std::sync::atomic::AtomicUsize>,
}

impl Platform for KeepsTime {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: fyrqo::BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        TestPlatform::default().now_ms()
    }
    fn sleep(&self, _ms: u64) -> fyrqo::BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
    fn timer(&self, _ms: u64, task: fyrqo::BoxFuture<'static, ()>) -> Option<fyrqo::platform::Cancel> {
        self.timers.lock().unwrap().push(task);
        self.armed.fetch_add(1, Ordering::SeqCst);
        let cancelled = self.cancelled.clone();
        Some(Box::new(move || {
            cancelled.fetch_add(1, Ordering::SeqCst);
        }))
    }
}

#[test]
fn timers_past_max_entries_are_cancelled_so_sleeping_refreshes_stay_bounded() {
    let every = Revalidate { every: Some(30.0), ..Revalidate::default() };
    let (b, _, _) = news(Some(every), None, None);
    let app = b.options(fyrqo::AppOptions::from_json(r#"{ "cache": { "maxEntries": 2 } }"#).unwrap()).build().unwrap();
    let host = Arc::new(KeepsTime::default());
    // Five copies (the query is part of the key), each arming its timer: three fall past the bound.
    for n in 0..5 {
        send_on(&app, req("GET", &format!("/news?n={n}"), &[HTML]), host.clone());
    }
    assert_eq!(host.armed.load(Ordering::SeqCst), 5);
    assert_eq!(host.cancelled.load(Ordering::SeqCst), 3);
}

#[test]
fn every_refreshes_on_the_hosts_timer_requests_or_not() {
    let every = Revalidate { every: Some(30.0), ..Revalidate::default() };
    let (b, pages, _) = news(Some(every.clone()), None, None);
    let app = b.build().unwrap();
    let host = Arc::new(KeepsTime::default());
    let (_, h, _) = send_on(&app, req("GET", "/news", &[HTML]), host.clone());
    assert_eq!(h["x-fyrqo-cache"], "MISS");
    let timer = host.timers.lock().unwrap().pop().expect("a timer is armed");
    // The timer fires: a fresh copy renders with no request, and the next timer is armed.
    block_on(timer);
    assert_eq!(pages.load(Ordering::SeqCst), 2);
    assert_eq!(host.timers.lock().unwrap().len(), 1);
    let (_, h, body) = send_on(&app, req("GET", "/news", &[HTML]), host.clone());
    assert_eq!(h["x-fyrqo-cache"], "HIT");
    assert!(body.contains("page 2"));
    // A host without timers (serverless): nothing is armed, requests refresh the copy.
    let (b, _, _) = news(Some(every), None, None);
    let app = b.build().unwrap();
    send(&app, req("GET", "/news", &[HTML]));
    let (_, h, _) = send(&app, req("GET", "/news", &[HTML]));
    assert_eq!(h["x-fyrqo-cache"], "HIT");
}

#[test]
fn a_copy_the_build_rendered_starts_the_cache() {
    let now = TestPlatform::default().now_ms();
    let built = |time: f64| CacheEntry {
        body: "<p>page built</p>".to_string(),
        status: 200,
        headers: vec![("content-type".to_string(), "text/html; charset=utf-8".to_string())],
        time,
    };
    let (b, pages, _) = news(Some(Revalidate::after(60.0)), None, None);
    let app = b.seed(HashMap::from([("/news".to_string(), built(now))])).build().unwrap();
    let (_, h, body) = send(&app, req("GET", "/news", &[HTML]));
    assert_eq!(h["x-fyrqo-cache"], "HIT");
    assert!(body.contains("page built"));
    assert_eq!(pages.load(Ordering::SeqCst), 0);
    // An old built copy is served stale while the refresh renders.
    let (b, _, _) = news(Some(Revalidate::after(1.0)), None, None);
    let app = b.seed(HashMap::from([("/news".to_string(), built(now - 5000.0))])).build().unwrap();
    let (_, h, _) = send(&app, req("GET", "/news", &[HTML]));
    assert_eq!(h["x-fyrqo-cache"], "STALE");
}
