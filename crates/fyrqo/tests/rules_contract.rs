//! Route rules (RFC 0019 §7) where they meet the API contract (security, versions, deprecation) on the Rust runtime:
//! the same answers as `packages/fyrqo/test/server/rules-contract.test.ts`.

use futures_executor::block_on;
use fyrqo::app::{EndpointModule, handler_fn, rule_set};
use fyrqo::schema::Operation;
use fyrqo::{App, AppOptions, Body, BoxFuture, Platform, Request, Route, TestPlatform, json};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

/// A host whose timers fire at once: a `timeout` is reached by any handler that is not ready.
struct Host;

impl Platform for Host {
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
        Box::pin(async {})
    }
}

fn req(method: &str, uri: &str, headers: &[(&str, &str)], body: &str) -> Request {
    let mut b = fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{uri}"));
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::from(body.to_string())).unwrap()
}

fn send(app: &App, r: Request) -> (u16, fyrqo::http::HeaderMap, String) {
    block_on(async {
        let res = app.fetch(r, Arc::new(Host)).await;
        let status = res.status().as_u16();
        let headers = res.headers().clone();
        let body = res.into_body().bytes(None).await.unwrap();
        (status, headers, String::from_utf8(body.to_vec()).unwrap())
    })
}

/// An endpoint at `pattern` with these resolved rules (`methods` by name) and handlers.
fn endpoint(pattern: &str, rules: serde_json::Value, handlers: Vec<(&str, fyrqo::app::HandlerFn)>) -> Route {
    let mut r = Route::new(pattern);
    r.rules = rule_set(&rules.to_string());
    let mut e = EndpointModule::default();
    for (method, h) in handlers {
        e.handlers.insert(method.to_string(), h);
    }
    r.endpoint = Some(e);
    r
}

/// An app with `api.version` (`Api-Version`, `/v{version}`, default 1), a bearer scheme checked, and `extra` options.
fn app(routes: Vec<Route>, operations: Vec<(&str, Operation)>, extra: serde_json::Value) -> App {
    let mut options = serde_json::json!({ "api": {
        "version": { "header": "Api-Version", "prefix": "", "segment": "v{version}", "default": "1" },
        "security": { "bearer": { "type": "http", "scheme": "bearer" } },
        "securityCheck": "enforce"
    } });
    if let (Some(o), serde_json::Value::Object(more)) = (options.as_object_mut(), extra) {
        o.extend(more);
    }
    let options: AppOptions = serde_json::from_value(options).unwrap();
    let mut b = App::builder().options(options);
    for r in routes {
        b = b.route(r);
    }
    let ops = operations.into_iter().map(|(k, v)| (k.to_string(), v)).collect::<HashMap<_, _>>();
    b.operations(ops).build().unwrap()
}

/// `/v1/slow` never answers within its `timeout` and is deprecated; `/v2/slow` has neither.
fn slow(extra: serde_json::Value) -> App {
    let v1 = endpoint(
        "/v1/slow",
        serde_json::json!({ "methods": { "GET": { "timeout": 5, "from": { "timeout": "v1/slow/+server GET" } } } }),
        vec![("GET", handler_fn(|_ctx| futures_util::future::pending()))],
    );
    let v2 = endpoint(
        "/v2/slow",
        serde_json::json!({}),
        vec![("GET", handler_fn(|_ctx| async move { Ok(json(&serde_json::json!({ "v": 2 }))) }))],
    );
    let deprecated = Operation { deprecation: Some("@1796083200".into()), ..Operation::default() };
    app(vec![v1, v2], vec![("GET /v1/slow", deprecated)], extra)
}

#[test]
fn a_version_picked_by_header_has_its_timeout_and_the_504_is_the_operations_answer() {
    let a = slow(serde_json::json!({}));
    for headers in [&[][..], &[("api-version", "1")][..]] {
        let (status, h, _) = send(&a, req("GET", "/slow", headers, ""));
        assert_eq!(status, 504);
        // `Accept`: a browser gets the error page.
        assert_eq!(h["vary"], "Accept, Api-Version");
        assert_eq!(h["deprecation"], "@1796083200");
    }
    let (status, _, body) = send(&a, req("GET", "/slow", &[("api-version", "2")], ""));
    assert_eq!((status, body.as_str()), (200, r#"{"v":2}"#));
}

#[test]
fn a_version_picked_by_header_has_the_path_rules_of_the_url_requested() {
    let a = slow(serde_json::json!({ "rules": [
        { "path": "/v2/**", "rules": { "cache": "private", "from": { "cache": "/v2/**" } } },
        { "path": "/slow", "rules": { "cache": "max-age=7", "from": { "cache": "/slow" } } }
    ] }));
    let (_, h, _) = send(&a, req("GET", "/slow", &[("api-version", "2")], ""));
    assert_eq!(h["cache-control"], "max-age=7");
    let (_, h, _) = send(&a, req("GET", "/v2/slow", &[], ""));
    assert_eq!(h["cache-control"], "private");
}

#[test]
fn a_version_picked_by_header_is_never_served_from_the_response_cache() {
    let n = Arc::new(AtomicUsize::new(0));
    let count = n.clone();
    let route = endpoint(
        "/v1/count",
        serde_json::json!({ "methods": { "GET": {
            "revalidate": { "after": 60 },
            "cache": "public, max-age=60",
            "from": { "revalidate": "v1/count/+server", "cache": "v1/count/+server" }
        } } }),
        vec![(
            "GET",
            handler_fn(move |_ctx| {
                let n = count.fetch_add(1, Ordering::SeqCst) + 1;
                async move { Ok(json(&serde_json::json!({ "n": n }))) }
            }),
        )],
    );
    let a = app(vec![route], vec![], serde_json::json!({}));
    for expected in [1, 2] {
        let (_, h, body) = send(&a, req("GET", "/count", &[("api-version", "1")], ""));
        assert_eq!(body, format!(r#"{{"n":{expected}}}"#));
        // Its rules' `Cache-Control` all the same, and `Vary` for the caches after it.
        assert_eq!(h["cache-control"], "public, max-age=60");
        assert_eq!(h["vary"], "Api-Version");
    }
    // By its own URL: the response cache's copy.
    assert_eq!(send(&a, req("GET", "/v1/count", &[], "")).2, r#"{"n":3}"#);
    assert_eq!(send(&a, req("GET", "/v1/count", &[], "")).2, r#"{"n":3}"#);
}

#[test]
fn a_preflight_gets_the_default_versions_cors() {
    let ok = || handler_fn(|_ctx| async move { Ok(json(&true)) });
    let v1 = endpoint(
        "/v1/items",
        serde_json::json!({ "methods": { "POST": {
            "cors": { "origins": ["https://app.test"] },
            "from": { "cors": "v1/items/+server POST" }
        } } }),
        vec![("POST", ok())],
    );
    let v2 = endpoint("/v2/items", serde_json::json!({}), vec![("POST", ok())]);
    let a = app(vec![v1, v2], vec![], serde_json::json!({}));
    let ask = [("origin", "https://app.test"), ("access-control-request-method", "POST")];
    let (status, h, _) = send(&a, req("OPTIONS", "/items", &ask, ""));
    assert_eq!(status, 204);
    assert_eq!(h["access-control-allow-origin"], "https://app.test");
    // One that does name a version gets that version's.
    let named = [ask[0], ask[1], ("api-version", "2")];
    let (_, h, _) = send(&a, req("OPTIONS", "/items", &named, ""));
    assert!(h.get("access-control-allow-origin").is_none());
}

/// `/v1/items` and `/v2/items`, each with a GET and a POST.
fn items(extra: serde_json::Value) -> App {
    let ok = || handler_fn(|_ctx| async move { Ok(json(&true)) });
    let at = |path: &str| endpoint(path, serde_json::json!({}), vec![("GET", ok()), ("POST", ok())]);
    app(vec![at("/v1/items"), at("/v2/items")], vec![], extra)
}

type Asked<'a> = (&'a str, &'a [(&'a str, &'a str)]);

/// `/v1/items`: by its path, by the header, and as the default version.
const AS_V1: [Asked; 3] = [("/v1/items", &[]), ("/items", &[("api-version", "1")]), ("/items", &[])];
const AS_V2: [Asked; 2] = [("/v2/items", &[]), ("/items", &[("api-version", "2")])];

#[test]
fn a_rate_limit_for_an_endpoints_path_counts_all_of_its_requests_together() {
    let a = items(serde_json::json!({ "rateLimit": { "/v1/items": { "limit": 3, "window": 60 } } }));
    for (path, headers) in AS_V1 {
        assert_eq!(send(&a, req("GET", path, headers, "")).0, 200, "{path} {headers:?}");
    }
    for (path, headers) in AS_V1 {
        let (status, h, _) = send(&a, req("GET", path, headers, ""));
        assert_eq!(status, 429, "{path} {headers:?}");
        assert_eq!(h["ratelimit-policy"], r#""/v1/items";q=3;w=60"#);
    }
    for (path, headers) in AS_V2 {
        assert_eq!(send(&a, req("GET", path, headers, "")).0, 200, "{path} {headers:?}");
    }
}

#[test]
fn the_config_and_header_rules_for_a_versions_path_hold_however_the_request_names_it() {
    let a = items(serde_json::json!({
        "rules": [{ "path": "/v1/**", "rules": {
            "cache": "no-store",
            "bodyLimit": 2,
            "cors": { "origins": ["https://app.test"] },
            "from": { "cache": "/v1/**", "bodyLimit": "/v1/**", "cors": "/v1/**" }
        } }],
        "headers": [{ "path": "/v1/**", "set": { "X-Version": "one" }, "remove": [] }]
    }));
    let seen = |(path, headers): Asked| {
        let mut asked = headers.to_vec();
        asked.push(("origin", "https://app.test"));
        let (_, h, _) = send(&a, req("GET", path, &asked, ""));
        let header = |name: &str| h.get(name).map(|v| v.to_str().unwrap().to_string());
        let mut posted = headers.to_vec();
        posted.extend([("content-type", "application/json"), ("content-length", "12")]);
        let (status, _, _) = send(&a, req("POST", path, &posted, r#""0123456789""#));
        (header("cache-control"), header("x-version"), header("access-control-allow-origin"), status)
    };
    let some = |v: &str| Some(v.to_string());
    for asked in AS_V1 {
        assert_eq!(seen(asked), (some("no-store"), some("one"), some("https://app.test"), 413), "{asked:?}");
    }
    for asked in AS_V2 {
        assert_eq!(seen(asked), (None, None, None, 200), "{asked:?}");
    }
}

#[test]
fn a_rule_for_the_path_asked_for_holds_there_and_leaves_the_versions_path_alone() {
    let a = items(serde_json::json!({
        "rateLimit": { "/items": { "limit": 2, "window": 60 } },
        "headers": [{ "path": "/items", "set": { "X-Asked": "yes" }, "remove": [] }]
    }));
    for headers in [&[][..], &[("api-version", "2")][..]] {
        assert_eq!(send(&a, req("GET", "/items", headers, "")).1["x-asked"], "yes");
    }
    assert_eq!(send(&a, req("GET", "/items", &[], "")).0, 429);
    let (status, h, _) = send(&a, req("GET", "/v2/items", &[], ""));
    assert_eq!((status, h.get("x-asked")), (200, None));
}

#[test]
fn a_preflight_for_the_default_version_gets_the_cors_of_that_versions_path() {
    let a = items(serde_json::json!({ "rules": [{ "path": "/v1/**", "rules": {
        "cors": { "origins": ["https://app.test"] }, "from": { "cors": "/v1/**" }
    } }] }));
    let ask = [("origin", "https://app.test"), ("access-control-request-method", "POST")];
    for path in ["/v1/items", "/items"] {
        let (status, h, _) = send(&a, req("OPTIONS", path, &ask, ""));
        assert_eq!((status, h["access-control-allow-origin"].to_str().unwrap()), (204, "https://app.test"), "{path}");
    }
}

#[test]
fn a_malformed_param_of_a_version_is_a_400_as_on_its_own_path() {
    let ok = handler_fn(|_ctx| async move { Ok(json(&true)) });
    let a =
        app(vec![endpoint("/v1/users/[id]", serde_json::json!({}), vec![("GET", ok)])], vec![], serde_json::json!({}));
    for path in ["/v1/users/%E0", "/users/%E0"] {
        assert_eq!(send(&a, req("GET", path, &[], "")).0, 400, "{path}");
    }
}

/// `POST /upload`: a bearer token, a body of at most 4 bytes, 2 requests a minute; `reads` counts its handler's runs.
fn upload(reads: Arc<AtomicUsize>) -> App {
    let route = endpoint(
        "/upload",
        serde_json::json!({ "methods": { "POST": {
            "bodyLimit": 4,
            "rateLimit": { "name": "upload/+server POST", "rule": { "limit": 2, "window": 60 } },
            "from": { "bodyLimit": "upload/+server POST", "rateLimit": "upload/+server POST" }
        } } }),
        vec![(
            "POST",
            handler_fn(move |ctx| {
                reads.fetch_add(1, Ordering::SeqCst);
                async move { Ok(json(&ctx.text().await?.len())) }
            }),
        )],
    );
    let secured = Operation { security: Some(vec!["bearer".into()]), ..Operation::default() };
    app(vec![route], vec![("POST /upload", secured)], serde_json::json!({}))
}

const TOKEN: (&str, &str) = ("authorization", "Bearer t");

#[test]
fn a_missing_credential_is_a_401_before_the_body_limit() {
    let reads = Arc::new(AtomicUsize::new(0));
    let a = upload(reads.clone());
    let (status, h, _) = send(&a, req("POST", "/upload", &[("content-length", "10")], "0123456789"));
    assert_eq!(status, 401);
    assert_eq!(h["www-authenticate"], "Bearer");
    let (status, _, _) = send(&a, req("POST", "/upload", &[("content-length", "10"), TOKEN], "0123456789"));
    assert_eq!(status, 413);
    assert_eq!(reads.load(Ordering::SeqCst), 0);
}

#[test]
fn a_body_without_a_length_is_refused_at_the_limit_only_for_a_caller_with_the_credential() {
    let a = upload(Arc::new(AtomicUsize::new(0)));
    assert_eq!(send(&a, req("POST", "/upload", &[], "0123456789")).0, 401);
    assert_eq!(send(&a, req("POST", "/upload", &[TOKEN], "0123456789")).0, 413);
}

#[test]
fn the_rate_limit_comes_first_of_all() {
    let a = upload(Arc::new(AtomicUsize::new(0)));
    assert_eq!(send(&a, req("POST", "/upload", &[("content-length", "2"), TOKEN], "ab")).0, 200);
    assert_eq!(send(&a, req("POST", "/upload", &[("content-length", "10")], "0123456789")).0, 401);
    assert_eq!(send(&a, req("POST", "/upload", &[("content-length", "10")], "0123456789")).0, 429);
}

#[test]
fn a_cross_site_form_post_is_a_401_without_the_credential_and_a_403_with_it_before_the_body_limit() {
    let reads = Arc::new(AtomicUsize::new(0));
    let a = upload(reads.clone());
    let form = [("content-type", "application/x-www-form-urlencoded"), ("origin", "https://elsewhere.example")];
    assert_eq!(send(&a, req("POST", "/upload", &form, "a=0123456789")).0, 401);
    // With the credential (a cookie scheme sends it from any site), the forged post: before the 413.
    let signed = [form[0], form[1], TOKEN, ("content-length", "12")];
    assert_eq!(send(&a, req("POST", "/upload", &signed, "a=0123456789")).0, 403);
    assert_eq!(reads.load(Ordering::SeqCst), 0);
}

#[test]
fn the_trailing_slash_comes_first_and_rules_and_versions_match_the_path_without_it() {
    let never = slow(serde_json::json!({}));
    let (status, h, _) = send(&never, req("GET", "/slow/?a=1", &[("api-version", "2")], ""));
    assert_eq!((status, h["location"].to_str().unwrap()), (308, "/slow?a=1"));
    assert_eq!(send(&upload(Arc::new(AtomicUsize::new(0))), req("POST", "/upload/", &[], "")).0, 308);

    let always = slow(serde_json::json!({ "trailingSlash": "always" }));
    let (_, h, _) = send(&always, req("GET", "/slow", &[("api-version", "2")], ""));
    assert_eq!(h["location"], "/slow/");
    assert_eq!(send(&always, req("GET", "/slow/", &[("api-version", "2")], "")).2, r#"{"v":2}"#);

    // `/slow/*` would match `/slow/` as written (an empty last segment), not `/slow`.
    let ignore = slow(serde_json::json!({ "trailingSlash": "ignore", "rules": [
        { "path": "/slow", "rules": { "cache": "max-age=7", "from": { "cache": "/slow" } } },
        { "path": "/slow/*", "rules": { "cache": "private", "from": { "cache": "/slow/*" } } }
    ] }));
    let (_, h, body) = send(&ignore, req("GET", "/slow/", &[("api-version", "2")], ""));
    assert_eq!((body.as_str(), h["cache-control"].to_str().unwrap()), (r#"{"v":2}"#, "max-age=7"));
    assert_eq!(send(&ignore, req("GET", "/slow/", &[], "")).0, 504);
}

#[test]
fn a_builtin_page_follows_the_trailing_slash_its_308_included() {
    let docs = |mode: &str| {
        app(
            vec![],
            vec![],
            serde_json::json!({ "trailingSlash": mode, "builtins": [
                { "path": "/docs/api", "type": "text/html; charset=utf-8", "body": "<p>docs</p>" }
            ] }),
        )
    };
    let never = docs("never");
    assert_eq!(send(&never, req("GET", "/docs/api/", &[], "")).1["location"], "/docs/api");
    assert_eq!(send(&never, req("GET", "/docs/api", &[], "")).2, "<p>docs</p>");
    let always = docs("always");
    assert_eq!(send(&always, req("GET", "/docs/api", &[], "")).1["location"], "/docs/api/");
    assert_eq!(send(&always, req("GET", "/docs/api/", &[], "")).2, "<p>docs</p>");
    let ignore = docs("ignore");
    for path in ["/docs/api", "/docs/api/"] {
        assert_eq!(send(&ignore, req("GET", path, &[], "")).2, "<p>docs</p>");
    }
}
