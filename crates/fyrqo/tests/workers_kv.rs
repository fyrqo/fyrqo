//! What the framework keeps in Workers KV, on a namespace that takes one write per second to a key, as Cloudflare's does:
//! no request fails for a count, a longer life or a copy that KV refuses, and what must be kept is written later. The
//! TypeScript side is `packages/fyrqo/test/server/workers-kv.test.ts`.

mod isolate;

use fyrqo::app::{EndpointModule, handler_fn};
use fyrqo::http::{HeaderValue, Request, StatusCode};
use fyrqo::{App, AppBuilder, AppOptions, Body, Response, Revalidate, Route, Value, defaults};
use isolate::{Isolate, Namespace, Site};
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex};

/// An app on a KV namespace of its own, whose requests share their I/O (`shares`) or not.
fn site(shares: bool, app: impl FnOnce(AppBuilder) -> AppBuilder) -> (Site, Arc<Namespace>) {
    let kept = Mutex::new(None);
    let site = Site::new(|isolate: &Arc<Isolate>| {
        let kv = Namespace::new(isolate);
        *kept.lock().unwrap() = Some(kv.clone());
        app(App::builder()).kv(kv).build().unwrap()
    });
    site.isolate.shares.store(shares, SeqCst);
    // As late as the day is: a first write is not one within a second of the last.
    *site.isolate.now.lock().unwrap() = 1_800_000_000_000.0;
    let kv = kept.lock().unwrap().take().unwrap();
    (site, kv)
}

fn limited(app: AppBuilder) -> AppBuilder {
    let options = r#"{ "rateLimit": { "/x": { "limit": 5, "window": 60, "key": "global" } } }"#;
    app.api(fyrqo::http::Method::GET, "/x", |_ctx| async { Ok(fyrqo::text("ok", 200)) })
        .options(AppOptions::from_json(options).unwrap())
}

/// The status of each answer since the last look.
fn statuses(site: &Site) -> Vec<String> {
    site.answers().iter().map(|answer| answer.split(' ').next().unwrap().to_string()).collect()
}

#[test]
fn a_limit_counts_each_of_the_requests_that_come_at_once_and_none_of_them_fails() {
    for shares in [false, true] {
        let (site, kv) = site(shares, limited);
        let all: Vec<usize> = (0..7).map(|_| site.ask("/x")).collect();
        site.wait(200.0);
        assert_eq!(statuses(&site), ["200", "200", "200", "200", "200", "429", "429"], "shares: {shares}");
        let left = all.iter().map(|n| site.header(*n, "ratelimit").split(';').nth(1).unwrap_or_default().to_string());
        assert_eq!(left.collect::<Vec<_>>(), ["r=4", "r=3", "r=2", "r=1", "r=0", "r=0", "r=0"]);
        assert!(kv.refused.load(SeqCst) > 1);
    }
}

#[test]
fn a_limit_goes_by_the_servers_own_count_while_the_store_fails() {
    for shares in [false, true] {
        let (site, kv) = site(shares, limited);
        *kv.fails.lock().unwrap() = Some("fyrqo:rate:");
        for _ in 0..7 {
            site.ask("/x");
            site.wait(1500.0);
        }
        assert_eq!(statuses(&site), ["200", "200", "200", "200", "200", "429", "429"], "shares: {shares}");
    }
}

/// `GET /x` reads the session, `POST /x` sets the key its body names.
fn sessions(app: AppBuilder) -> AppBuilder {
    let options = r#"{ "session": { "cookie": "sid", "store": "kv" } }"#;
    app.api(fyrqo::http::Method::GET, "/x", |ctx| async move {
        let keys = ["a", "b", "c"].map(|key| ctx.session_has(key).unwrap().truthy());
        Ok(fyrqo::text(format!("{keys:?}"), 200))
    })
    .api(fyrqo::http::Method::POST, "/x", |ctx| async move {
        let key = ctx.text().await?;
        ctx.session_set(&key, &Value::Number(1.0))?;
        Ok(fyrqo::text("ok", 200))
    })
    .options(AppOptions::from_json(options).unwrap())
}

/// Sends `GET /x`, or `POST /x` with `body`, with the session `cookie`.
fn visit(site: &Site, cookie: &str, body: Option<&str>) -> usize {
    let request = Request::builder().uri("http://a.test/x").header("cookie", cookie);
    site.send(match body {
        Some(body) => request.method("POST").body(Body::from(body.to_string())).unwrap(),
        None => request.body(Body::Empty).unwrap(),
    })
}

/// The cookie of a visitor with a stored session.
fn signed_in(site: &Site) -> String {
    let first = visit(site, "", Some("a"));
    site.wait(500.0);
    assert_eq!(site.answers(), ["200 ok"]);
    site.header(first, "set-cookie").split(';').next().unwrap().to_string()
}

#[test]
fn changes_of_a_session_within_a_second_are_all_kept_the_later_ones_a_second_later() {
    for shares in [false, true] {
        let (site, _) = site(shares, sessions);
        let cookie = signed_in(&site);
        visit(&site, &cookie, Some("b"));
        visit(&site, &cookie, Some("c"));
        site.wait(5000.0);
        assert_eq!(site.answers(), ["200 ok", "200 ok"], "shares: {shares}");
        visit(&site, &cookie, None);
        site.wait(500.0);
        assert_eq!(site.answers(), ["200 [true, true, true]"], "shares: {shares}");
    }
}

#[test]
fn a_session_goes_on_when_kv_refuses_to_prolong_it() {
    for shares in [false, true] {
        let (site, kv) = site(shares, sessions);
        let cookie = signed_in(&site);
        site.wait(defaults::SESSION_IDLE as f64 * 1000.0 / 4.0);
        let all: Vec<usize> = (0..3).map(|_| visit(&site, &cookie, None)).collect();
        site.wait(500.0);
        assert_eq!(site.answers(), ["200 [true, false, false]"; 3], "shares: {shares}");
        let prolonged = all.iter().filter(|n| !site.header(**n, "set-cookie").is_empty()).count();
        assert_eq!((prolonged, kv.refused.load(SeqCst)), (1, 2), "shares: {shares}");
    }
}

/// `POST /pay` runs once per key; the answer of each run has the next of these `statuses`, then 201.
fn payment(runs: &Arc<AtomicUsize>, statuses: &'static [u16]) -> impl FnOnce(AppBuilder) -> AppBuilder {
    let runs = runs.clone();
    move |app| {
        let mut endpoint = EndpointModule { idempotent: Some(3600), ..Default::default() };
        let pay = handler_fn(move |_ctx| {
            let run = runs.fetch_add(1, SeqCst);
            let mut answer: Response = fyrqo::text(format!("run {}", run + 1), 200);
            *answer.status_mut() = StatusCode::from_u16(statuses.get(run).copied().unwrap_or(201)).unwrap();
            async move { Ok(answer) }
        });
        endpoint.handlers.insert("POST".to_string(), pay);
        let mut route = Route::new("/pay");
        route.endpoint = Some(endpoint);
        app.route(route)
    }
}

fn pay(site: &Site) -> usize {
    let request = Request::builder().method("POST").uri("http://a.test/pay").header("idempotency-key", "\"order-7\"");
    site.send(request.body(Body::Empty).unwrap())
}

#[test]
fn a_quick_request_with_a_key_gets_its_answer_and_a_repeat_the_same_one() {
    for shares in [false, true] {
        let runs = Arc::new(AtomicUsize::new(0));
        let (site, kv) = site(shares, payment(&runs, &[]));
        for _ in 0..2 {
            pay(&site);
            site.wait(200.0);
        }
        assert_eq!(site.answers(), ["201 run 1", "201 run 1"], "shares: {shares}");
        assert_eq!((runs.load(SeqCst), kv.refused.load(SeqCst)), (1, 0));
    }
}

#[test]
fn after_a_server_error_the_key_is_free_again_as_soon_as_kv_takes_the_next_write() {
    for shares in [false, true] {
        let runs = Arc::new(AtomicUsize::new(0));
        let (site, _) = site(shares, payment(&runs, &[503]));
        pay(&site);
        site.wait(200.0);
        // The answer does not wait for it.
        assert_eq!(site.answers(), ["503 run 1"], "shares: {shares}");
        site.wait(3000.0);
        pay(&site);
        site.wait(200.0);
        assert_eq!(site.answers(), ["201 run 2"], "shares: {shares}");
    }
}

#[test]
fn an_answer_kv_does_not_keep_still_reaches_the_client() {
    for shares in [false, true] {
        let runs = Arc::new(AtomicUsize::new(0));
        let (site, kv) = site(shares, payment(&runs, &[]));
        *kv.fails.lock().unwrap() = Some("fyrqo:idem:");
        pay(&site);
        site.wait(200.0);
        assert_eq!(site.answers(), ["201 run 1"], "shares: {shares}");
        // The note still says that it may have run.
        pay(&site);
        site.wait(200.0);
        assert_eq!((statuses(&site), runs.load(SeqCst)), (vec!["409".to_string()], 1), "shares: {shares}");
    }
}

#[test]
fn an_answer_that_is_kept_has_its_headers_also_one_outside_ascii() {
    let (site, _) = site(true, |app| {
        // As JavaScript holds it: a byte for each character.
        let name = HeaderValue::from_bytes(b"attachment; filename=\"caf\xe9.pdf\"").unwrap();
        let file = handler_fn(move |_ctx| {
            let mut answer: Response = fyrqo::text("file", 200);
            answer.headers_mut().insert("content-disposition", name.clone());
            async move { Ok(answer) }
        });
        let revalidate = Some(Revalidate::after(60.0));
        let mut endpoint = EndpointModule { idempotent: Some(3600), revalidate, ..Default::default() };
        endpoint.handlers.insert("GET".to_string(), file.clone());
        endpoint.handlers.insert("POST".to_string(), file);
        let mut route = Route::new("/pay");
        route.endpoint = Some(endpoint);
        app.route(route)
    });
    for _ in 0..2 {
        for request in [site.ask("/pay"), pay(&site)] {
            site.wait(200.0);
            assert_eq!(site.header(request, "content-disposition"), "attachment; filename=\"café.pdf\"");
        }
    }
    assert_eq!(site.answers(), ["200 MISS file", "200 file", "200 HIT file", "200 file"]);
}
