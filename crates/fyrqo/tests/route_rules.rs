//! Route rules (RFC 0019 §7) on the Rust runtime: the same answers as `test/server/route-rules.test.ts`. The build
//! resolves a route's levels into `route.rules`; the config's path rules go under them per request.

use futures_executor::block_on;
use fyrqo::app::{EndpointModule, handler_fn, rule_set};
use fyrqo::{App, AppOptions, Body, BoxFuture, Platform, Request, Response, Route, TestPlatform, json};
use std::sync::{Arc, Mutex};

/// A host whose timers fire at once, whose `fetch` records the call and answers 200, with these variables.
#[derive(Default)]
struct Host {
    env: std::collections::HashMap<String, String>,
    sent: Mutex<Vec<(String, String, String)>>,
}

impl Platform for Host {
    fn env(&self, name: &str) -> Option<String> {
        self.env.get(name).cloned()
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
    fn fetch(
        &self,
        request: fyrqo::fetch::Request,
    ) -> BoxFuture<'static, std::result::Result<fyrqo::fetch::Exchange, String>> {
        let auth = request.headers.get("authorization").map(|v| v.to_str().unwrap().to_string()).unwrap_or_default();
        let body = String::from_utf8(request.body.unwrap_or_default().to_vec()).unwrap();
        self.sent.lock().unwrap().push((request.url.to_string(), auth, body));
        Box::pin(async {
            Ok(fyrqo::fetch::Exchange {
                status: 200,
                status_text: String::new(),
                headers: fyrqo::http::HeaderMap::new(),
                body: Box::new(fyrqo::fetch::Full(bytes::Bytes::new())),
            })
        })
    }
}

fn req(method: &str, uri: &str, headers: &[(&str, &str)], body: &str) -> Request {
    let mut b = fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{uri}"));
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::from(body.to_string())).unwrap()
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
    send_on(app, r, Arc::new(Host::default()))
}

/// `/api/items` answering GET (with `X-Own` set by the handler) and POST (reading its body), with these rules.
fn items(rules: serde_json::Value, options: serde_json::Value) -> App {
    let mut r = Route::new("/api/items");
    r.rules = rule_set(&rules.to_string());
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "GET".to_string(),
        handler_fn(|_ctx| async move {
            let mut r = json(&true);
            r.headers_mut().insert("x-own", "handler".parse().unwrap());
            Ok(r)
        }),
    );
    e.handlers.insert("POST".to_string(), handler_fn(|ctx| async move { Ok(json(&ctx.text().await?.len())) }));
    e.handlers.insert("PUT".to_string(), handler_fn(|_ctx| futures_util::future::pending()));
    e.handlers.insert(
        "DELETE".to_string(),
        handler_fn(|ctx| async move {
            ctx.revalidate_tag("items").await;
            Ok(json(&true))
        }),
    );
    r.endpoint = Some(e);
    let options: AppOptions = serde_json::from_value(options).unwrap();
    App::builder().options(options).route(r).build().unwrap()
}

#[test]
fn the_route_wins_over_the_path_and_the_handler_wins_over_both() {
    let app = items(
        serde_json::json!({ "methods": { "GET": {
            "cache": "public, max-age=60",
            "headers": { "set": { "X-Level": "route", "X-Own": "rule" } },
            "from": { "cache": "api/items/+server", "headers": "api/items/+server" }
        } } }),
        serde_json::json!({ "rules": [{ "path": "/api/**", "rules": {
            "cache": "no-store",
            "headers": { "set": { "X-Level": "path", "X-Path": "1" } },
            "from": { "cache": "/api/**", "headers": "/api/**" }
        } }] }),
    );
    let (status, h, _) = send(&app, req("GET", "/api/items", &[], ""));
    assert_eq!(status, 200);
    assert_eq!(h["cache-control"], "public, max-age=60");
    assert_eq!(h["x-level"], "route");
    assert_eq!(h["x-path"], "1");
    // What the handler set on its answer stays.
    assert_eq!(h["x-own"], "handler");
}

#[test]
fn null_turns_off_what_a_path_rule_set() {
    let app = items(
        serde_json::json!({ "methods": { "POST": { "off": ["bodyLimit"], "from": { "bodyLimit": "api/items/+server POST" } } } }),
        serde_json::json!({ "rules": [{ "path": "/api/**", "rules": { "bodyLimit": 4, "from": { "bodyLimit": "/api/**" } } }] }),
    );
    let (status, _, body) = send(&app, req("POST", "/api/items", &[("content-length", "10")], "0123456789"));
    assert_eq!((status, body.as_str()), (200, "10"));
}

#[test]
fn a_body_over_the_limit_is_a_413() {
    let app = items(
        serde_json::json!({ "methods": { "POST": { "bodyLimit": 4, "from": { "bodyLimit": "api/items/+server POST" } } } }),
        serde_json::json!({}),
    );
    let (status, _, body) = send(&app, req("POST", "/api/items", &[("content-length", "10")], "0123456789"));
    assert_eq!((status, body.as_str()), (413, "Payload Too Large"));
    // Without a length, the body is cut at the limit when read.
    let (status, _, _) = send(&app, req("POST", "/api/items", &[], "0123456789"));
    assert_eq!(status, 413);
    let (status, _, body) = send(&app, req("POST", "/api/items", &[("content-length", "3")], "abc"));
    assert_eq!((status, body.as_str()), (200, "3"));
}

#[test]
fn past_the_timeout_the_answer_is_a_504() {
    let app = items(
        serde_json::json!({ "methods": { "PUT": { "timeout": 5, "from": { "timeout": "api/items/+server PUT" } } } }),
        serde_json::json!({}),
    );
    let (status, _, _) = send(&app, req("PUT", "/api/items", &[], ""));
    assert_eq!(status, 504);
}

#[test]
fn a_named_rate_limit_counts_under_its_name() {
    let app = items(
        serde_json::json!({ "methods": { "GET": {
            "rateLimit": { "name": "admin/+layout", "rule": { "limit": 1, "window": 60 } },
            "from": { "rateLimit": "admin/+layout" }
        } } }),
        serde_json::json!({}),
    );
    let (status, h, _) = send(&app, req("GET", "/api/items", &[], ""));
    assert_eq!(status, 200);
    assert_eq!(h["ratelimit-policy"], "\"admin/+layout\";q=1;w=60");
    let (status, _, _) = send(&app, req("GET", "/api/items", &[], ""));
    assert_eq!(status, 429);
}

#[test]
fn cors_per_route_answers_preflights_and_requests() {
    let app = items(
        serde_json::json!({ "methods": { "POST": {
            "cors": { "origins": ["https://app.test"] },
            "from": { "cors": "api/items/+server POST" }
        } } }),
        serde_json::json!({}),
    );
    let ask = [("origin", "https://app.test"), ("access-control-request-method", "POST")];
    let (status, h, _) = send(&app, req("OPTIONS", "/api/items", &ask, ""));
    assert_eq!(status, 204);
    assert_eq!(h["access-control-allow-origin"], "https://app.test");
    let (_, h, _) = send(&app, req("POST", "/api/items", &[("origin", "https://app.test")], "x"));
    assert_eq!(h["access-control-allow-origin"], "https://app.test");
    // GET has no CORS of its own.
    let (_, h, _) = send(&app, req("GET", "/api/items", &[("origin", "https://app.test")], ""));
    assert!(h.get("access-control-allow-origin").is_none());
}

#[test]
fn revalidate_tag_purges_the_cdn_and_tagged_answers_carry_the_header() {
    let app = items(
        serde_json::json!({ "methods": {
            "GET": { "revalidate": { "after": 60, "tags": ["items", "list"] }, "from": { "revalidate": "api/items/+server" } }
        } }),
        serde_json::json!({ "cdn": { "host": "cloudflare" } }),
    );
    let (_, h, _) = send(&app, req("GET", "/api/items", &[], ""));
    assert_eq!(h["cache-tag"], "items,list");
    let host = Arc::new(Host {
        env: [("CLOUDFLARE_API_TOKEN", "t0ken"), ("CLOUDFLARE_ZONE_ID", "z1")]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
        ..Default::default()
    });
    let (status, _, _) = send_on(&app, req("DELETE", "/api/items", &[], ""), host.clone());
    assert_eq!(status, 200);
    let sent = host.sent.lock().unwrap().clone();
    assert_eq!(
        sent,
        vec![(
            "https://api.cloudflare.com/client/v4/zones/z1/purge_cache".to_string(),
            "Bearer t0ken".to_string(),
            "{\"tags\":[\"items\"]}".to_string()
        )]
    );
    // Without the credentials: nothing is sent, nothing fails.
    let bare = Arc::new(Host::default());
    let (status, _, _) = send_on(&app, req("DELETE", "/api/items", &[], ""), bare.clone());
    assert_eq!(status, 200);
    assert!(bare.sent.lock().unwrap().is_empty());
}

#[test]
fn without_app_cdn_nothing_is_purged_and_no_tag_header_is_added() {
    let app = items(
        serde_json::json!({ "methods": {
            "GET": { "revalidate": { "after": 60, "tags": ["items"] }, "from": { "revalidate": "api/items/+server" } }
        } }),
        serde_json::json!({}),
    );
    // Each of the three hosts' credentials, as their adapters' environments would have them.
    for env in [
        [("CLOUDFLARE_API_TOKEN", "t"), ("CLOUDFLARE_ZONE_ID", "z")],
        [("VERCEL_TOKEN", "t"), ("VERCEL_PROJECT_ID", "p")],
        [("NETLIFY_PURGE_API_TOKEN", "t"), ("NETLIFY_SITE_ID", "s")],
    ] {
        let host = Arc::new(Host {
            env: env.into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            ..Default::default()
        });
        let (_, h, _) = send_on(&app, req("GET", "/api/items", &[], ""), host.clone());
        for name in ["cache-tag", "vercel-cache-tag", "netlify-cache-tag"] {
            assert!(h.get(name).is_none(), "{name}");
        }
        let (status, _, _) = send_on(&app, req("DELETE", "/api/items", &[], ""), host.clone());
        assert_eq!(status, 200);
        assert!(host.sent.lock().unwrap().is_empty());
    }
}
