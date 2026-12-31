//! HTTP behaviour of the Rust core, matching `packages/fyrqo/test/server` for the TS handler.

use futures_executor::block_on;
use fyrqo::app::{LayoutModule, RenderFn};
use fyrqo::html::esc;
use fyrqo::render::ssr;
use fyrqo::{App, AppOptions, Body, Method, PageModule, Platform, Request, Response, Route, TestPlatform, Value, json};
use std::collections::HashMap;
use std::sync::Arc;

fn render(f: fn(&Value) -> String) -> RenderFn {
    Arc::new(move |_r, props| {
        let html = f(&props);
        Box::pin(async move { Ok(Value::html(html)) })
    })
}

fn page(f: fn(&Value) -> String) -> PageModule {
    PageModule::new(render(f))
}

fn app(options: AppOptions) -> App {
    let mut blog = Route::new("/blog/[slug]");
    let mut p = page(|props| esc(&props.get("data").get("title")));
    p.head = Some(Arc::new(|v: &Value| Value::object([("title", v.get("data").get("title"))])));
    blog.page = Some(p);
    blog.layouts = vec![Arc::new(LayoutModule {
        render: Arc::new(|_r, props| {
            let html = format!("<main>{}</main>", esc(&props.get("children")));
            Box::pin(async move { Ok(Value::html(html)) })
        }),
        load: None,
        head: None,
        guard: None,
        before: Vec::new(),
        after: Vec::new(),
    })];
    let mut form = Route::new("/form");
    form.page = Some(page(|props| format!("form:{}", props.get("form").get("ok").to_js_string())));
    App::builder()
        .route(blog)
        .route(form)
        .loader("/blog/[slug]", |ctx| async move {
            if ctx.param("slug") == Some("missing") {
                return Err(fyrqo::not_found());
            }
            if ctx.param("slug") == Some("boom") {
                return Err(fyrqo::other("database down"));
            }
            Ok(HashMap::from([("title", format!("Post <{}>", ctx.param("slug").unwrap_or("")))]))
        })
        .action("/form", |_ctx| async move { Ok(HashMap::from([("ok", true)])) })
        .api(Method::GET, "/api/hello", |ctx| async move { Ok(json(&HashMap::from([("hello", ctx.query("name"))]))) })
        .api(Method::POST, "/api/echo", |ctx| async move {
            let body: serde_json::Value = ctx.json().await?;
            Ok(json(&body))
        })
        .options(options)
        .build()
        .unwrap()
}

fn req(method: &str, uri: &str, headers: &[(&str, &str)], body: &str) -> Request {
    let mut b = fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{uri}"));
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(if body.is_empty() { Body::Empty } else { Body::from(body.to_string()) }).unwrap()
}

fn platform(env: &[(&str, &str)]) -> Arc<dyn Platform> {
    Arc::new(TestPlatform { env: env.iter().map(|(k, v)| ((*k).to_string(), (*v).to_string())).collect() })
}

/// The real time. A test platform never fakes it: that of the first request is the clock of all code outside
/// requests, in every test of this process.
fn real_now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

fn send(app: &App, r: Request) -> (u16, fyrqo::http::HeaderMap, String) {
    send_on(app, r, platform(&[]))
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

const HTML: (&str, &str) = ("accept", "text/html");

/// RFC 0031 §2: no security header and no `ETag` unless the app asks.
#[test]
fn pages_render_inside_layouts_with_head_and_no_header_unasked() {
    let a = app(AppOptions::default());
    let (status, h, body) = send(&a, req("GET", "/blog/hi", &[HTML], ""));
    assert_eq!(status, 200);
    assert!(body.starts_with("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">"), "{body}");
    assert!(body.contains("<title>Post &lt;hi&gt;</title>"));
    assert!(body.contains("<main>Post &lt;hi&gt;</main></body></html>"));
    assert!(body.contains("<script type=\"speculationrules\">{\"prerender\":[{\"where\":{\"and\":[{\"href_matches\":\"/*\"},{\"not\":{\"selector_matches\":\"[data-no-prerender]\"}}]},\"eagerness\":\"moderate\"}]}</script>"));
    assert!(!h.contains_key("x-content-type-options") && !h.contains_key("referrer-policy"), "{h:?}");
    assert_eq!(h["cache-control"], "no-cache");
    assert!(!h.contains_key("etag"), "{h:?}");
    let tagged = app(AppOptions { etag: Some(true), ..AppOptions::default() });
    let (_, h, _) = send(&tagged, req("GET", "/blog/hi", &[HTML], ""));
    assert!(h["etag"].to_str().unwrap().starts_with("W/\""));
}

/// The answer to a change lets go of the pages the browser made ahead, where it makes any.
#[test]
fn a_change_lets_go_of_the_pages_the_browser_made_ahead() {
    let cleared = |options: AppOptions, with_page: bool| {
        let answer = |status: u16, own: Option<&'static str>| {
            move |_ctx| async move {
                let mut r = fyrqo::http::Response::builder().status(status);
                if let Some(own) = own {
                    r = r.header("clear-site-data", own);
                }
                Ok(r.body(Body::Empty).unwrap())
            }
        };
        let mut b = App::builder().options(options);
        if with_page {
            let mut r = Route::new("/");
            r.page = Some(page(|_| "hello".into()));
            b = b.route(r);
        }
        let a = b
            .api(Method::GET, "/api/votes", answer(200, None))
            .api(Method::POST, "/api/votes", answer(200, None))
            .api(Method::PUT, "/api/votes", answer(303, None))
            .api(Method::PATCH, "/api/votes", answer(422, None))
            .api(Method::DELETE, "/api/votes", answer(200, Some("\"cookies\"")))
            .build()
            .unwrap();
        ["GET", "POST", "PUT", "PATCH", "DELETE"].map(|method| {
            let (_, h, _) = send(&a, req(method, "/api/votes", &[], ""));
            h.get_all("clear-site-data").iter().map(|v| v.to_str().unwrap()).collect::<Vec<_>>().join(", ")
        })
    };
    let ahead = "\"prefetchCache\", \"prerenderCache\"";
    let own = format!("\"cookies\", {ahead}");
    assert_eq!(cleared(AppOptions::default(), true), ["", ahead, ahead, "", own.as_str()]);
    let nothing = ["", "", "", "", "\"cookies\""];
    let client = Some(serde_json::Value::String("client".into()));
    assert_eq!(cleared(AppOptions { navigation: client, ..AppOptions::default() }, true), nothing);
    assert_eq!(cleared(AppOptions { dev: true, ..AppOptions::default() }, true), nothing);
    let off = Some(fyrqo::spec::Toggle::Off);
    assert_eq!(cleared(AppOptions { prerender: off, ..AppOptions::default() }, true), nothing);
    assert_eq!(cleared(AppOptions::default(), false), nothing);
}

/// RFC 0020: what a page gets without being asked has a switch (`app.viewport`, `app.islands.preload`); the `ETag` is
/// opt-in (`app.etag`, RFC 0031).
#[test]
fn the_viewport_tag_and_island_preloads_can_be_turned_off_and_the_etag_on() {
    use fyrqo::spec::Toggle;
    let with = |options: AppOptions| {
        let manifest: fyrqo::spec::ClientManifest =
            serde_json::from_value(serde_json::json!({ "islands": { "/like.tsx": "/_fyrqo/like.js" }, "loader": "" }))
                .unwrap();
        let mut r = Route::new("/");
        r.page = Some(PageModule::new(Arc::new(|r: fyrqo::Render, _props: Value| {
            Box::pin(async move {
                let props = Value::object([("client:load", Value::from(true))]);
                r.island("/like.tsx", "Like", props, |_r| async { Ok(Value::html("<button>1</button>")) }, None).await
            })
        })));
        let a = App::builder().options(options).manifest(manifest).route(r).build().unwrap();
        send(&a, req("GET", "/", &[HTML, ("if-none-match", "*")], ""))
    };
    const VIEWPORT: &str =
        "<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">";
    const PRELOAD: &str = "<link rel=\"modulepreload\" href=\"/_fyrqo/like.js\">";

    // By default: the tag and the preload, and no ETag: the request's validator is not answered.
    let (status, h, body) = with(AppOptions::default());
    assert_eq!(status, 200);
    assert!(!h.contains_key("etag"));
    assert!(body.contains(VIEWPORT), "{body}");
    assert!(body.contains(PRELOAD), "{body}");
    // `app.etag: true`: the ETag, and the 304 it brings.
    let (status, h, _) = with(AppOptions { etag: Some(true), ..AppOptions::default() });
    assert_eq!(status, 304);
    assert!(h.contains_key("etag"));

    // Off: none of them, and the request's validator is not answered.
    let islands: fyrqo::spec::IslandOptions = serde_json::from_value(serde_json::json!({ "preload": false })).unwrap();
    let (status, h, body) = with(AppOptions {
        viewport: Some(Toggle::Off),
        etag: Some(false),
        islands: Some(islands),
        ..AppOptions::default()
    });
    assert_eq!(status, 200);
    assert!(!h.contains_key("etag"));
    assert!(!body.contains("viewport"), "{body}");
    assert!(!body.contains("modulepreload"), "{body}");
    assert!(body.contains("data-s=\"load\""), "{body}");

    // Other content for the tag.
    let (_, _, body) = with(AppOptions {
        viewport: Some(Toggle::On("width=1024".into())),
        etag: Some(false),
        ..AppOptions::default()
    });
    assert!(body.contains("<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=1024\">"), "{body}");
}

#[test]
fn etag_304_head_and_trailing_slash() {
    // A `headers` rule may replace the `Cache-Control` a page has by default: on a 304 and on a HEAD as on the page.
    let rule = serde_json::json!([{ "path": "/blog", "set": { "cache-control": "max-age=9" } }]);
    let headers = Some(serde_json::from_value(rule).unwrap());
    let a = app(AppOptions { etag: Some(true), headers, ..AppOptions::default() });
    let (_, h, _) = send(&a, req("GET", "/blog/hi", &[HTML], ""));
    assert_eq!(h["cache-control"], "max-age=9");
    let tag = h["etag"].to_str().unwrap().to_string();
    let (status, h, body) = send(&a, req("GET", "/blog/hi", &[HTML, ("if-none-match", &tag)], ""));
    assert_eq!((status, body.as_str()), (304, ""));
    assert_eq!((&h["cache-control"], &h["etag"]), (&"max-age=9".parse().unwrap(), &tag.parse().unwrap()));
    let (status, h, body) = send(&a, req("HEAD", "/blog/hi", &[HTML], ""));
    assert_eq!((status, body.as_str()), (200, ""));
    assert!(h.contains_key("etag"));
    assert_eq!(h["cache-control"], "max-age=9");
    let (status, h, _) = send(&a, req("GET", "/blog/hi/?x=1", &[HTML], ""));
    assert_eq!(status, 308);
    assert_eq!(h["location"], "/blog/hi?x=1");
}

/// `app.trailingSlash`: `never` (the default) and `always` redirect to the other form, `ignore` serves both with a
/// canonical link to the one without the slash.
#[test]
fn trailing_slash_never_always_ignore() {
    use fyrqo::spec::TrailingSlash;
    let with = |mode: Option<TrailingSlash>| app(AppOptions { trailing_slash: mode, ..AppOptions::default() });
    let location = |h: &fyrqo::http::HeaderMap| h["location"].to_str().unwrap().to_string();
    for a in [with(None), with(Some(TrailingSlash::Never))] {
        let (status, h, _) = send(&a, req("GET", "/blog/hi/?a=1", &[HTML], ""));
        assert_eq!((status, location(&h).as_str()), (308, "/blog/hi?a=1"));
    }
    let a = with(Some(TrailingSlash::Always));
    let (status, h, _) = send(&a, req("GET", "/blog/hi?a=1", &[HTML], ""));
    assert_eq!((status, location(&h).as_str()), (308, "/blog/hi/?a=1"));
    let (status, _, body) = send(&a, req("GET", "/blog/hi/", &[HTML], ""));
    assert_eq!(status, 200);
    assert!(body.contains("<main>Post &lt;hi&gt;</main>") && !body.contains("canonical"), "{body}");
    let a = with(Some(TrailingSlash::Ignore));
    for path in ["/blog/hi?a=1", "/blog/hi/?a=1"] {
        let (status, _, body) = send(&a, req("GET", path, &[HTML], ""));
        assert_eq!(status, 200);
        assert!(body.contains("<link rel=\"canonical\" href=\"http://site.test/blog/hi?a=1\">"), "{body}");
    }
    // `app.site`: each page names its address there, in every mode (RFC 0054).
    for (mode, end) in [(TrailingSlash::Never, ""), (TrailingSlash::Always, "/"), (TrailingSlash::Ignore, "")] {
        let site = Some("https://acme.dev".to_string());
        let a = app(AppOptions { trailing_slash: Some(mode), site, ..AppOptions::default() });
        let (_, _, body) = send(&a, req("GET", &format!("/blog/hi{end}?a=1"), &[HTML], ""));
        let link = format!("<link rel=\"canonical\" href=\"https://acme.dev/blog/hi{end}?a=1\">");
        assert!(body.contains(&link), "{body}");
        let (status, _, body) = send(&a, req("GET", &format!("/blog/missing{end}"), &[HTML], ""));
        assert!(status == 404 && !body.contains("canonical"), "{body}");
    }
}

#[test]
fn errors_html_json_and_dev_messages() {
    let a = app(AppOptions::default());
    let (status, _, body) = send(&a, req("GET", "/blog/missing", &[HTML], ""));
    assert_eq!(status, 404);
    assert!(body.contains("<h1>404</h1><p>Not found</p>"));
    let (status, h, body) = send(&a, req("GET", "/blog/boom", &[], ""));
    assert_eq!(status, 500);
    assert!(body.contains(r#""status":500,"detail":"Something went wrong""#), "{body}");
    assert_eq!(h["content-type"], "application/problem+json");
    let dev = app(AppOptions { dev: true, ..AppOptions::default() });
    let (_, _, body) = send(&dev, req("GET", "/blog/boom", &[], ""));
    assert!(body.contains("database down"));
    let (status, h, body) = send(&a, req("GET", "/nowhere", &[], ""));
    assert_eq!((status, body.contains(r#""detail":"Not found""#)), (404, true));
    // The next release may have the address. An endpoint's own error is the app's to keep or not.
    assert_eq!(h["cache-control"], "no-store");
    assert!(!send(&a, req("GET", "/blog/boom", &[], "")).1.contains_key("cache-control"));
    let (status, _, _) = send(&a, req("GET", "/blog/%E0%A4%A", &[], ""));
    assert_eq!(status, 400);
}

#[test]
fn endpoints_methods_and_bodies() {
    let a = app(AppOptions::default());
    let (status, _, body) = send(&a, req("GET", "/api/hello?name=Ada", &[], ""));
    assert_eq!((status, body.as_str()), (200, "{\"hello\":\"Ada\"}"));
    let (status, _, body) =
        send(&a, req("POST", "/api/echo", &[("content-type", "application/json")], "{\"a\":[1,2.5]}"));
    assert_eq!((status, body.as_str()), (200, "{\"a\":[1,2.5]}"));
    let (status, _, body) = send(&a, req("POST", "/api/echo", &[("content-type", "application/json")], "{bad"));
    assert_eq!(status, 400);
    assert!(body.contains("Invalid JSON"));
    let (status, h, _) = send(&a, req("DELETE", "/api/hello", &[], ""));
    assert_eq!(status, 405);
    assert_eq!(h["allow"], "GET");
}

#[test]
fn a_page_and_an_endpoint_at_one_url_vary_on_accept() {
    let mut news = Route::new("/news");
    let mut p = page(|_| "news".into());
    p.revalidate = Some(fyrqo::Revalidate::after(60.0));
    news.page = Some(p);
    let mut solo = Route::new("/solo");
    solo.page = Some(page(|_| "solo".into()));
    let a = App::builder()
        .route(news)
        .route(solo)
        .api(Method::GET, "/news", |_ctx| async move { Ok(json(&HashMap::from([("n", 1)]))) })
        .build()
        .unwrap();
    let vary = |h: &http::HeaderMap| -> Vec<String> {
        h.get_all("vary").iter().map(|v| v.to_str().unwrap().to_string()).collect()
    };
    for _ in 0..2 {
        // The miss and the cached hit alike.
        let (_, h, body) = send(&a, req("GET", "/news", &[HTML], ""));
        assert!(body.contains("news"));
        assert!(vary(&h).iter().any(|v| v == "Accept"), "{h:?}");
    }
    let (_, h, body) = send(&a, req("GET", "/news", &[("accept", "application/json")], ""));
    assert_eq!(body, "{\"n\":1}");
    assert_eq!(vary(&h).iter().filter(|v| *v == "Accept").count(), 1);
    // A page alone has one answer: nothing to vary.
    let (_, h, _) = send(&a, req("GET", "/solo", &[HTML], ""));
    assert!(!vary(&h).iter().any(|v| v == "Accept"));
}

#[test]
fn forms_actions_and_csrf() {
    let a = app(AppOptions::default());
    let form = ("content-type", "application/x-www-form-urlencoded");
    let (status, _, body) = send(&a, req("POST", "/form", &[HTML, form, ("origin", "http://site.test")], "x=1"));
    assert_eq!(status, 200);
    assert!(body.contains("form:true"));
    let (status, _, _) = send(&a, req("POST", "/form", &[HTML, form, ("origin", "https://evil.test")], "x=1"));
    assert_eq!(status, 403);
    let (status, _, _) = send(&a, req("POST", "/api/echo", &[form, ("sec-fetch-site", "cross-site")], "x=1"));
    assert_eq!(status, 403);
    let trusted = app(AppOptions { trusted_origins: vec!["https://pay.test".into()], ..AppOptions::default() });
    let (status, _, _) = send(&trusted, req("POST", "/form", &[HTML, form, ("origin", "https://pay.test")], "x=1"));
    assert_eq!(status, 200);
    // `app.csrf: false`: every site may post, to pages and to endpoints.
    let open = app(AppOptions { csrf: Some(false), ..AppOptions::default() });
    let (status, _, _) = send(&open, req("POST", "/form", &[HTML, form, ("origin", "https://evil.test")], "x=1"));
    assert_eq!(status, 200);
    // Reaches the endpoint, which reads JSON: a 400 of its own, not the 403.
    let (status, _, _) = send(&open, req("POST", "/api/echo", &[form, ("sec-fetch-site", "cross-site")], "x=1"));
    assert_eq!(status, 400);
    let (status, h, _) = send(&a, req("POST", "/blog/hi", &[HTML, form], ""));
    assert_eq!(status, 405);
    assert_eq!(h["allow"], "GET, HEAD");
}

#[test]
fn a_browser_that_says_where_the_page_is_from_is_believed_whatever_address_the_server_sees() {
    let a = app(AppOptions { trusted_origins: vec!["https://pay.test".into()], ..AppOptions::default() });
    let status = |origin: &str, site: Option<&str>| {
        let form = ("content-type", "application/x-www-form-urlencoded");
        let mut headers = vec![HTML, form, ("origin", origin)];
        headers.extend(site.map(|site| ("sec-fetch-site", site)));
        send(&a, req("POST", "/form", &headers, "x=1")).0
    };
    // A proxy that ends HTTPS, and `Referrer-Policy: no-referrer` on the page.
    for origin in ["https://site.test", "null"] {
        assert_eq!(status(origin, Some("same-origin")), 200, "{origin}");
        assert_eq!(status(origin, None), 403, "{origin}");
    }
    assert_eq!(status("null", Some("cross-site")), 403);
    assert_eq!(status("http://site.test", Some("cross-site")), 403);
    assert_eq!(status("http://shop.site.test", Some("same-site")), 403);
    assert_eq!(status("https://pay.test", Some("cross-site")), 200);
}

#[test]
fn route_lists_from_options_or_env() {
    let rule = |path: &str, exact: bool| fyrqo::spec::PathRule { path: path.into(), exact };
    let lists = |include: Option<Vec<fyrqo::spec::PathRule>>, exclude: Option<Vec<fyrqo::spec::PathRule>>| {
        Some(fyrqo::spec::RouteLists { include, exclude })
    };
    let api = app(AppOptions { routes: lists(Some(vec![rule("/api", false)]), None), ..AppOptions::default() });
    // No page is served: errors are JSON, even for browsers.
    let (status, h, _) = send(&api, req("GET", "/blog/hi", &[HTML], ""));
    assert_eq!((status, h["content-type"].to_str().unwrap()), (404, "application/problem+json"));
    assert_eq!(send(&api, req("GET", "/api/hello", &[], "")).0, 200);
    let some = app(AppOptions { routes: lists(None, Some(vec![rule("/api", false)])), ..AppOptions::default() });
    assert_eq!(send(&some, req("GET", "/api/hello", &[], "")).0, 404);
    assert_eq!(send(&some, req("GET", "/blog/hi", &[HTML], "")).0, 200);
    // Deploy-time lists narrow the build, never widen it.
    let a = app(AppOptions::default());
    let (status, _, _) =
        send_on(&a, req("GET", "/blog/hi", &[HTML], ""), platform(&[("FYRQO_ROUTES_INCLUDE", "/api")]));
    assert_eq!(status, 404);
    let (status, _, _) = send_on(&api, req("GET", "/blog/hi", &[HTML], ""), platform(&[("FYRQO_ROUTES_INCLUDE", "/")]));
    assert_eq!(status, 404);
    // A concrete include selects a dynamic page even though the rule won't match its literal placeholder.
    for path in ["/blog/missing", "/blog/other"] {
        let (status, h, _) =
            send_on(&a, req("GET", path, &[HTML], ""), platform(&[("FYRQO_ROUTES_INCLUDE", "/blog/missing")]));
        assert_eq!(status, 404);
        assert!(h["content-type"].to_str().unwrap().starts_with("text/html"));
    }
    assert!(api.served_with("/api/users", &|_| None));
    assert!(!api.served_with("/", &|_| None));
    // Realtime channels too, however a request spells the name.
    let channels = |routes| {
        let named = |name: &str| fyrqo::realtime::Channel::new(name);
        let options = AppOptions { routes, ..AppOptions::default() };
        App::builder().channel(named("chat")).channel(named("ops")).options(options).build().unwrap()
    };
    let open = |name: &str| req("GET", &format!("/_fyrqo/ch/{name}"), &[("accept", "text/event-stream")], "");
    let status = |app: &App, name: &str| block_on(app.fetch(open(name), platform(&[]))).status();
    let web = channels(lists(None, Some(vec![rule("/_fyrqo/ch/ops", false)])));
    assert_eq!(status(&web, "chat"), 200);
    for name in ["ops", "%6Fps"] {
        assert_eq!(status(&web, name), 404);
    }
    let without = block_on(web.fetch(open("chat"), platform(&[("FYRQO_ROUTES_EXCLUDE", "/_fyrqo/ch")])));
    assert_eq!(without.status(), 404);
    assert_eq!(status(&channels(lists(Some(vec![rule("/api", false)]), None)), "chat"), 404);
    let both = channels(lists(Some(vec![rule("/api", false), rule("/_fyrqo/ch", false)]), None));
    assert_eq!(status(&both, "chat"), 200);
}

/// `cors.originsEnv`: the variable of the host takes the place of the build's list, for answers, preflights and forms.
#[test]
fn the_host_may_name_the_origins_of_cors() {
    let parsed = |cors: &str| AppOptions { cors: Some(serde_json::from_str(cors).unwrap()), ..AppOptions::default() };
    let a = app(parsed(r#"{"origins":["https://live.test"],"originsEnv":"TRIAL_ORIGINS"}"#));
    let trial = || platform(&[("TRIAL_ORIGINS", "https://trial.test, https://b.test\nhttps://c.test")]);
    let allowed = |r, p| {
        let (status, h, _) = send_on(&a, r, p);
        (status, h.get("access-control-allow-origin").map(|v| v.to_str().unwrap().to_owned()))
    };
    let get = |origin| req("GET", "/api/hello", &[("origin", origin)], "");
    for origin in ["https://trial.test", "https://b.test", "https://c.test"] {
        assert_eq!(allowed(get(origin), trial()).1.as_deref(), Some(origin));
    }
    assert_eq!(allowed(get("https://live.test"), trial()).1, None);
    for unset in [platform(&[]), platform(&[("TRIAL_ORIGINS", " ")])] {
        assert_eq!(allowed(get("https://live.test"), unset).1.as_deref(), Some("https://live.test"));
    }
    let asked =
        |origin| req("OPTIONS", "/api/echo", &[("origin", origin), ("access-control-request-method", "POST")], "");
    assert_eq!(allowed(asked("https://trial.test"), trial()), (204, Some("https://trial.test".to_owned())));
    assert_eq!(allowed(asked("https://live.test"), trial()).0, 403);
    let form = |origin| {
        let kind = ("content-type", "application/x-www-form-urlencoded");
        req("POST", "/api/echo", &[("origin", origin), kind], "a=1")
    };
    assert_ne!(allowed(form("https://trial.test"), trial()).0, 403);
    assert_eq!(allowed(form("https://live.test"), trial()).0, 403);
    // On a Worker, which has no start that could refuse it, a wrong value lets nobody in.
    let wrong = platform(&[("TRIAL_ORIGINS", "https://trial.test/path")]);
    assert_eq!(allowed(get("https://live.test"), wrong).1, None);
    assert!(App::builder().options(parsed(r#"{"origins":[]}"#)).build().is_err());
}

/// `cache: false` in the rules of a path holds for what is thrown there as well, whoever threw it.
#[test]
fn a_rule_that_keeps_answers_out_of_caches_holds_for_errors() {
    let cached = |cache: &str| {
        let rules = serde_json::json!([{ "path": "/", "rules": { "cache": cache, "from": { "cache": "/**" } } }]);
        let mut b = App::builder()
            .options(AppOptions { rules: Some(serde_json::from_value(rules).unwrap()), ..AppOptions::default() });
        for status in [200u16, 401, 404, 429, 500] {
            let mut route = Route::new(&format!("/s{status}"));
            let mut endpoint = fyrqo::app::EndpointModule::default();
            endpoint.handlers.insert(
                "GET".into(),
                Arc::new(move |_ctx| {
                    Box::pin(async move { if status == 200 { Ok(json(&1)) } else { Err(fyrqo::error(status, "no")) } })
                }),
            );
            route.endpoint = Some(endpoint);
            b = b.route(route);
        }
        b.build().unwrap()
    };
    let said = |app: &App, status: u16| {
        let (got, h, _) = send(app, req("GET", &format!("/s{status}"), &[], ""));
        assert_eq!(got, status);
        h.get("cache-control").map(|v| v.to_str().unwrap().to_owned())
    };
    let (never, shared) = (cached("no-store"), cached("public, max-age=60"));
    for status in [200, 401, 404, 429, 500] {
        assert_eq!(said(&never, status).as_deref(), Some("no-store"), "{status}");
        assert_eq!(said(&shared, status).as_deref(), (status == 200).then_some("public, max-age=60"), "{status}");
    }
}

#[test]
fn cors_preflight_and_headers() {
    let cors = serde_json::from_str(r#"{"origins":["https://app.test"],"credentials":true,"exposeHeaders":["x-id"]}"#)
        .unwrap();
    let a = app(AppOptions { cors: Some(cors), ..AppOptions::default() });
    let pre = [
        ("origin", "https://app.test"),
        ("access-control-request-method", "POST"),
        ("access-control-request-headers", "content-type"),
    ];
    let (status, h, _) = send(&a, req("OPTIONS", "/api/echo", &pre, ""));
    assert_eq!(status, 204);
    assert_eq!(h["access-control-allow-origin"], "https://app.test");
    assert_eq!(h["access-control-allow-methods"], "GET, HEAD, POST, PUT, PATCH, DELETE");
    assert_eq!(h["access-control-allow-headers"], "content-type");
    assert_eq!(h["access-control-allow-credentials"], "true");
    assert_eq!(h["access-control-max-age"], "600");
    let (status, _, _) = send(
        &a,
        req("OPTIONS", "/api/echo", &[("origin", "https://evil.test"), ("access-control-request-method", "POST")], ""),
    );
    assert_eq!(status, 403);
    let (_, h, _) = send(&a, req("GET", "/api/hello", &[("origin", "https://app.test")], ""));
    assert_eq!(h["access-control-allow-origin"], "https://app.test");
    assert_eq!(h["access-control-expose-headers"], "x-id");
    assert_eq!(h["vary"], "origin");
    let (_, h, _) = send(&a, req("GET", "/api/hello", &[("origin", "https://evil.test")], ""));
    assert!(!h.contains_key("access-control-allow-origin"));
    let bad = serde_json::from_str(r#"{"origins":["*"],"credentials":true}"#).unwrap();
    assert!(App::builder().options(AppOptions { cors: Some(bad), ..AppOptions::default() }).build().is_err());
}

#[test]
fn hooks_see_every_request_and_can_short_circuit() {
    let mut r = Route::new("/");
    r.page = Some(page(|_| "home".into()));
    let a = App::builder()
        .route(r)
        .api(Method::GET, "/api/me", |_ctx| async move { Ok(json(&HashMap::from([("me", "ada")]))) })
        .hooks(Arc::new(|ctx, next| {
            Box::pin(async move {
                if ctx.header("authorization").is_none() && ctx.url.pathname == "/private" {
                    return Err(fyrqo::redirect("/login", 303));
                }
                ctx.set_header("set-cookie", "seen=1");
                let mut res = next.resolve(ctx).await;
                res.headers_mut().insert("x-frame-options", "DENY".parse().unwrap());
                Ok(res)
            })
        }))
        .build()
        .unwrap();
    let (status, h, _) = send(&a, req("GET", "/", &[HTML], ""));
    assert_eq!(status, 200);
    assert_eq!(h["x-frame-options"], "DENY");
    assert_eq!(h["set-cookie"], "seen=1");
    // An endpoint's answer carries the hook's headers too (a rotated session cookie).
    let (status, h, _) = send(&a, req("GET", "/api/me", &[], ""));
    assert_eq!(status, 200);
    assert_eq!(h["set-cookie"], "seen=1");
    let (status, h, _) = send(&a, req("GET", "/private", &[HTML], ""));
    assert_eq!(status, 303);
    assert_eq!(h["location"], "/login");
}

#[test]
fn streaming_suspense_sends_the_shell_then_regions() {
    let mut r = Route::new("/stream");
    r.page = Some(PageModule::new(Arc::new(|r: fyrqo::Render, props: Value| {
        Box::pin(async move {
            let slow = props.get("data").get("slow");
            let region = r
                .suspense(
                    move |r2| {
                        Box::pin(async move { Ok(Value::html(format!("<p>{}</p>", esc(&r2.wait(slow).await?)))) })
                    },
                    |_| async { Ok(Value::html("<p>loading</p>")) },
                )
                .await?;
            Ok(ssr(&["<h1>shell</h1>", ""], &[esc(&region)]))
        })
    })));
    let (tx, rx) = futures_channel_like();
    let a = App::builder()
        .route(r)
        .loader("/stream", move |_ctx| {
            let rx = rx.clone();
            async move {
                Ok(HashMap::from([(
                    "slow",
                    fyrqo::defer(async move {
                        rx.await;
                        Ok("done")
                    }),
                )]))
            }
        })
        .build()
        .unwrap();
    block_on(async {
        let res = a.fetch(req("GET", "/stream", &[HTML], ""), platform(&[])).await;
        assert_eq!(res.headers()["x-accel-buffering"], "no");
        let mut body = res.into_body();
        use http_body_util_like::next_chunk;
        let first = next_chunk(&mut body).await.unwrap();
        assert!(first.contains("<h1>shell</h1><fyrqo-suspense id=\"fq1\"><p>loading</p></fyrqo-suspense>"), "{first}");
        assert!(first.contains(fyrqo::html::SWAP_SCRIPT));
        // No island on the page: no code for islands.
        assert!(!first.contains("<script type=\"module\""), "{first}");
        tx();
        let second = next_chunk(&mut body).await.unwrap();
        assert_eq!(second, "<template data-fq=\"1\"><p>done</p></template><fyrqo-swap></fyrqo-swap>");
        assert_eq!(next_chunk(&mut body).await.unwrap(), "</body></html>");
        assert!(next_chunk(&mut body).await.is_none());
    });
}

/// A platform whose timers end.
struct KeepsTime;

impl Platform for KeepsTime {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: fyrqo::BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        real_now_ms()
    }
    #[allow(clippy::cast_precision_loss)]
    fn sleep(&self, ms: u64) -> fyrqo::BoxFuture<'static, ()> {
        let end = real_now_ms() + ms as f64;
        Box::pin(std::future::poll_fn(move |cx| {
            cx.waker().wake_by_ref();
            if real_now_ms() < end { std::task::Poll::Pending } else { std::task::Poll::Ready(()) }
        }))
    }
}

/// A region that streams, and fails or never ends: `<Suspense><Await value={data.late}>…`.
async fn late_region(r: fyrqo::Render, late: Value) -> fyrqo::Result<Value> {
    r.suspense(
        move |r| Box::pin(async move { Ok(Value::html(esc(&r.wait(late).await?))) }),
        |_| async { Ok(Value::html("…")) },
    )
    .await
}

#[test]
fn a_region_that_fails_while_it_streams_shows_what_the_boundary_around_it_shows() {
    use fyrqo::BoxFuture;
    type Shows = fn(fyrqo::Render, Value) -> BoxFuture<'static, fyrqo::Result<Value>>;
    let says: Shows = |_, e| Box::pin(async move { Ok(Value::html(format!("[{}]", esc(&e.get("message"))))) });
    let fails: Shows = |_, _| Box::pin(async { Err(fyrqo::other("worse")) });
    // What the page has around its region, the inner one first, what takes the place of the region, and what is reported.
    let cases: [(&[Shows], &str, Option<&str>, usize); 6] = [
        (&[says], "/fails", Some("[down]"), 0),
        (&[says, fails], "/fails", Some("[down]"), 0),
        (&[fails, says], "/fails", Some("[worse]"), 0),
        (&[says], "/hangs", Some("[The page took too long to load]"), 0),
        (&[], "/fails", None, 1),
        (&[], "/hangs", None, 1),
    ];
    for (around, path, shown, reported) in cases {
        let mut route = Route::new("/[how]");
        let around = around.to_vec();
        route.page = Some(PageModule::new(Arc::new(move |r: fyrqo::Render, props: Value| {
            let late = props.get("data").get("late");
            let mut view: Box<dyn FnOnce(fyrqo::Render) -> BoxFuture<'static, fyrqo::Result<Value>> + Send> =
                Box::new(move |r| Box::pin(late_region(r, late)));
            for shows in around.clone() {
                let inner = view;
                view = Box::new(move |r| Box::pin(async move { r.error_boundary(inner, shows).await }));
            }
            view(r)
        })));
        let heard = Arc::new(std::sync::Mutex::new(Vec::new()));
        let told = heard.clone();
        let a = App::builder()
            .route(route)
            .loader("/[how]", |ctx| async move {
                let hangs = ctx.param("how") == Some("hangs");
                let late = fyrqo::defer(async move {
                    let mut asked = 0;
                    std::future::poll_fn(move |cx| {
                        asked += 1;
                        cx.waker().wake_by_ref();
                        if hangs || asked < 3 { std::task::Poll::Pending } else { std::task::Poll::Ready(()) }
                    })
                    .await;
                    Err::<String, _>(fyrqo::other("down"))
                });
                Ok(HashMap::from([("late", late)]))
            })
            .on_error(fyrqo::app::error_fn(move |e: Value| {
                told.lock().unwrap().push(e.get("where").to_js_string());
                async { Ok(Value::Undefined) }
            }))
            .options(serde_json::from_str(r#"{ "renderTimeout": 40 }"#).unwrap())
            .build()
            .unwrap();
        let (status, _, body) = send_on(&a, req("GET", path, &[HTML], ""), Arc::new(KeepsTime));
        assert_eq!(status, 200);
        assert!(body.contains("<fyrqo-suspense id=\"fq1\">…</fyrqo-suspense>"), "{body}");
        let sent = body.split_once("<template data-fq=\"1\">").and_then(|(_, rest)| rest.split_once("</template>"));
        assert_eq!(sent.map(|(html, _)| html), shown, "{path}");
        assert_eq!(*heard.lock().unwrap(), vec!["stream"; reported], "{path}");
    }
}

/// A one-shot signal usable from the test thread.
fn futures_channel_like() -> (impl FnOnce(), futures_util::future::Shared<fyrqo::BoxFuture<'static, ()>>) {
    use futures_util::FutureExt;
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let rx = Arc::new(std::sync::Mutex::new(rx));
    let fut: fyrqo::BoxFuture<'static, ()> =
        Box::pin(futures_util::future::poll_fn(move |cx| match rx.lock().unwrap().try_recv() {
            Ok(()) => std::task::Poll::Ready(()),
            Err(_) => {
                cx.waker().wake_by_ref();
                std::task::Poll::Pending
            }
        }));
    (move || tx.send(()).unwrap(), fut.shared())
}

mod http_body_util_like {
    use fyrqo::Body;
    use http_body::Body as _;
    pub async fn next_chunk(body: &mut Body) -> Option<String> {
        let frame = futures_util::future::poll_fn(|cx| std::pin::Pin::new(&mut *body).poll_frame(cx)).await?;
        Some(String::from_utf8(frame.unwrap().into_data().unwrap().to_vec()).unwrap())
    }
}

#[test]
fn isr_caches_with_hit_and_miss() {
    let mut r = Route::new("/news");
    let mut p = page(|props| format!("n{}", props.get("data").to_js_string()));
    p.revalidate = Some(fyrqo::Revalidate::after(60.0));
    r.page = Some(p);
    let counter = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let c = counter.clone();
    let a = App::builder()
        .route(r)
        .loader("/news", move |_| {
            let n = c.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async move { Ok(n) }
        })
        .build()
        .unwrap();
    let (s1, h1, b1) = send(&a, req("GET", "/news", &[HTML], ""));
    let (s2, h2, b2) = send(&a, req("GET", "/news", &[HTML], ""));
    assert_eq!((s1, s2), (200, 200));
    assert_eq!(h1["x-fyrqo-cache"], "MISS");
    // The copy was made after the request arrived: its age is 0, not negative.
    assert_eq!(h1["age"], "0");
    assert_eq!(h2["x-fyrqo-cache"], "HIT");
    assert_eq!(h2["cache-control"], "public, max-age=0, s-maxage=60, stale-while-revalidate=86400");
    assert_eq!(b1, b2);
    assert_eq!(counter.load(std::sync::atomic::Ordering::SeqCst), 1);
}

/// `cache.test.ts` has the same for the TypeScript runtime.
#[test]
fn a_visitor_gets_the_copy_whatever_their_request_says_about_who_asks() {
    let mut news = Route::new("/news");
    let mut p = page(|_| "news".into());
    p.revalidate = Some(fyrqo::Revalidate::after(60.0));
    news.page = Some(p);
    let a = App::builder().route(news).build().unwrap();
    let asked = || req("GET", "/news", &[HTML, ("x-fyrqo-prerender", "1")], "");
    let states: Vec<String> =
        (0..2).map(|_| send(&a, asked()).1["x-fyrqo-cache"].to_str().unwrap().to_string()).collect();
    assert_eq!(states, ["MISS", "HIT"]);
    // The build asks with an extension, which only a host adds.
    let mut built = asked();
    built.extensions_mut().insert(fyrqo::ctx::Prerender);
    assert!(send(&a, built).1.get("x-fyrqo-cache").is_none());
}

#[test]
fn isr_revalidate_path_finds_a_page_however_its_address_is_written() {
    let written = Arc::new(std::sync::Mutex::new(""));
    let next = written.clone();
    let options = AppOptions { trailing_slash: Some(fyrqo::spec::TrailingSlash::Always), ..AppOptions::default() };
    let mut b = App::builder().options(options).api(Method::POST, "/api/refresh", move |ctx| {
        let path = *next.lock().unwrap();
        async move {
            ctx.revalidate_path(path).await;
            Ok(json(&true))
        }
    });
    for path in ["/caf%C3%A9", "/news/[slug]"] {
        let mut r = Route::new(path);
        let mut p = page(|_| "page".into());
        p.revalidate = Some(fyrqo::Revalidate::after(60.0));
        r.page = Some(p);
        b = b.route(r);
    }
    let a = b.build().unwrap();
    let state = |path: &str| send(&a, req("GET", path, &[HTML], "")).1["x-fyrqo-cache"].to_str().unwrap().to_string();
    for (asked, all) in [
        ("/caf%C3%A9/", ["/café", "/café/", "/caf%c3%a9"].as_slice()),
        ("/news/a%20b%2Fc/", &["/news/a b%2Fc", "/news/a%20b%2fc/"]),
        ("/news/a/?page=2", &["/news/a/?page=2"]),
    ] {
        for path in all {
            state(asked);
            assert_eq!(state(asked), "HIT", "{path}");
            *written.lock().unwrap() = path;
            assert_eq!(send(&a, req("POST", "/api/refresh/", &[], "")).0, 200);
            assert_eq!(state(asked), "MISS", "{path}");
        }
    }
}

/// A `/news` page with `revalidate = 0.05` that renders the number of times its loader ran, under `app.revalidate`.
fn isr_app(stale: Option<fyrqo::spec::Toggle<u64>>) -> (App, Arc<std::sync::atomic::AtomicU32>) {
    let mut r = Route::new("/news");
    let mut p = page(|props| format!("n{}", props.get("data").to_js_string()));
    p.revalidate = Some(fyrqo::Revalidate::after(0.05));
    r.page = Some(p);
    let counter = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let c = counter.clone();
    let a = App::builder()
        .options(AppOptions { revalidate: Some(fyrqo::spec::RevalidateDefaults { stale }), ..AppOptions::default() })
        .route(r)
        .loader("/news", move |_| {
            let n = c.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async move { Ok(n) }
        })
        .build()
        .unwrap();
    (a, counter)
}

#[test]
fn isr_stale_false_renders_past_after_for_the_request() {
    let (a, counter) = isr_app(Some(fyrqo::spec::Toggle::Off));
    let (_, h1, b1) = send(&a, req("GET", "/news", &[HTML], ""));
    assert_eq!(h1["x-fyrqo-cache"], "MISS");
    assert_eq!(h1["cache-control"], "public, max-age=0, s-maxage=0.05");
    std::thread::sleep(std::time::Duration::from_millis(80));
    let (_, h2, b2) = send(&a, req("GET", "/news", &[HTML], ""));
    assert_eq!(h2["x-fyrqo-cache"], "MISS");
    assert_ne!(b1, b2);
    assert_eq!(counter.load(std::sync::atomic::Ordering::SeqCst), 2);
}

#[test]
fn isr_serves_stale_by_default_and_never_past_stale() {
    let (a, _) = isr_app(None);
    send(&a, req("GET", "/news", &[HTML], ""));
    std::thread::sleep(std::time::Duration::from_millis(80));
    let (_, h, _) = send(&a, req("GET", "/news", &[HTML], ""));
    assert_eq!(h["x-fyrqo-cache"], "STALE");
    // No stale window: the copy is too old to serve once revalidate has passed.
    let (a, counter) = isr_app(Some(fyrqo::spec::Toggle::On(0)));
    send(&a, req("GET", "/news", &[HTML], ""));
    std::thread::sleep(std::time::Duration::from_millis(80));
    let (_, h, _) = send(&a, req("GET", "/news", &[HTML], ""));
    assert_eq!(h["x-fyrqo-cache"], "MISS");
    assert_eq!(counter.load(std::sync::atomic::Ordering::SeqCst), 2);
}

/// A catalog page (`revalidate` of five minutes) whose loader reads the edition, then waits for the gate; and
/// `POST /api/publish`, which awaits `revalidate_path("/catalog")`.
struct Catalog {
    app: App,
    edition: Arc<std::sync::atomic::AtomicU32>,
    open: Arc<std::sync::atomic::AtomicBool>,
    loaders: Arc<std::sync::atomic::AtomicU32>,
}

fn catalog(options: AppOptions) -> Catalog {
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering::SeqCst};
    let mut r = Route::new("/catalog");
    let mut p = page(|props| format!("edition {}", props.get("data").to_js_string()));
    p.revalidate = Some(fyrqo::Revalidate::after(300.0));
    r.page = Some(p);
    let (edition, open, loaders) =
        (Arc::new(AtomicU32::new(1)), Arc::new(AtomicBool::new(false)), Arc::new(AtomicU32::new(0)));
    let (e, o, l) = (edition.clone(), open.clone(), loaders.clone());
    let app = App::builder()
        .options(options)
        .route(r)
        .loader("/catalog", move |_| {
            let (edition, open, loaders) = (e.clone(), o.clone(), l.clone());
            async move {
                let read = edition.load(SeqCst);
                loaders.fetch_add(1, SeqCst);
                futures_util::future::poll_fn(|cx| {
                    if open.load(SeqCst) {
                        return std::task::Poll::Ready(());
                    }
                    cx.waker().wake_by_ref();
                    std::task::Poll::Pending
                })
                .await;
                Ok(read)
            }
        })
        .api(Method::POST, "/api/publish", |ctx| async move {
            ctx.revalidate_path("/catalog").await;
            Ok(json(&true))
        })
        .api(Method::POST, "/api/elsewhere", |ctx| async move {
            ctx.revalidate_path("/catalogue").await;
            Ok(json(&true))
        })
        .build()
        .unwrap();
    Catalog { app, edition, open, loaders }
}

impl Catalog {
    /// A request, as a future the test polls itself.
    fn ask(&self, path: &str) -> fyrqo::BoxFuture<'_, (String, String)> {
        let r = req("GET", path, &[HTML], "");
        Box::pin(async move {
            let res: Response = self.app.fetch(r, platform(&[])).await;
            let state = res.headers().get("x-fyrqo-cache").map_or("", |v| v.to_str().unwrap()).to_string();
            let body = String::from_utf8(res.into_body().bytes(None).await.unwrap().to_vec()).unwrap();
            let at = body.find("edition ").unwrap_or_else(|| panic!("{body}"));
            (state, body[at..at + 9].to_string())
        })
    }
    /// The publisher changes the catalog and waits for the invalidation to complete.
    async fn publish(&self, edition: u32) {
        self.edition.store(edition, std::sync::atomic::Ordering::SeqCst);
        let res = self.app.fetch(req("POST", "/api/publish", &[], ""), platform(&[])).await;
        assert_eq!(res.status().as_u16(), 200);
    }
    fn loaders(&self) -> u32 {
        self.loaders.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn release(&self) {
        self.open.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Polls a request once: its answer, or `None` while its loader waits.
async fn started<T>(request: &mut fyrqo::BoxFuture<'_, T>) -> Option<T> {
    futures_util::future::poll_fn(|cx| {
        std::task::Poll::Ready(match request.as_mut().poll(cx) {
            std::task::Poll::Ready(v) => Some(v),
            std::task::Poll::Pending => None,
        })
    })
    .await
}

fn answer(state: &str, body: &str) -> (String, String) {
    (state.to_string(), body.to_string())
}

#[test]
fn isr_a_render_that_began_before_revalidate_path_is_not_cached_after_it() {
    // The page, a query-string variant of it, and its copy in another locale: all invalidated by its own path.
    for (path, options) in [
        ("/catalog", AppOptions::default()),
        ("/catalog?page=2", AppOptions::default()),
        ("/catalog", translated_options()),
        ("/es/catalog", translated_options()),
        ("/es/catalog?page=2", translated_options()),
        // Where its address is translated too: that one, and the folders' own spelling.
        ("/es/catalogo?page=2", translated_paths("prefix-except-source")),
        ("/es/catalog", translated_paths("prefix-except-source")),
        ("/catalogo", translated_paths("domain")),
    ] {
        let c = catalog(options);
        block_on(async {
            let mut early = c.ask(path);
            assert!(started(&mut early).await.is_none());
            assert_eq!(c.loaders(), 1);
            c.publish(2).await;
            c.release();
            // Its own visitor asked before the publish: the page as it was read.
            assert_eq!(early.await, answer("MISS", "edition 1"), "{path}");
            // Nothing was stored: the next visitor gets the published edition, and that one is kept.
            assert_eq!(c.ask(path).await, answer("MISS", "edition 2"), "{path}");
            assert_eq!(c.ask(path).await, answer("HIT", "edition 2"), "{path}");
            assert_eq!(c.loaders(), 2);
        });
    }
}

#[test]
fn isr_a_request_after_revalidate_path_does_not_wait_for_a_render_that_began_before_it() {
    let c = catalog(AppOptions::default());
    block_on(async {
        let mut early = c.ask("/catalog");
        assert!(started(&mut early).await.is_none());
        c.publish(2).await;
        // The first render is still on its way: this request must not be answered with what it read.
        let mut late = c.ask("/catalog");
        assert!(started(&mut late).await.is_none());
        assert_eq!(c.loaders(), 2);
        c.release();
        assert_eq!(early.await, answer("MISS", "edition 1"));
        assert_eq!(late.await, answer("MISS", "edition 2"));
        assert_eq!(c.ask("/catalog").await, answer("HIT", "edition 2"));
    });
}

#[test]
fn isr_another_paths_invalidation_leaves_a_render_alone() {
    let c = catalog(AppOptions::default());
    block_on(async {
        let mut early = c.ask("/catalog?page=3");
        assert!(started(&mut early).await.is_none());
        let res = c.app.fetch(req("POST", "/api/elsewhere", &[], ""), platform(&[])).await;
        assert_eq!(res.status().as_u16(), 200);
        c.release();
        assert_eq!(early.await, answer("MISS", "edition 1"));
        assert_eq!(c.ask("/catalog?page=3").await, answer("HIT", "edition 1"));
        // After the invalidation completed, a render that ends is the newest: it is stored.
        c.publish(2).await;
        assert_eq!(c.ask("/catalog?page=3").await, answer("MISS", "edition 2"));
        assert_eq!(c.ask("/catalog?page=3").await, answer("HIT", "edition 2"));
    });
}

/// A host that forwards channels elsewhere (Cloudflare's Durable Object) and gets a 101 back.
struct Forwarding;

/// The host's socket, carried in the 101's extensions (`worker::WebSocket` on Workers).
#[derive(Clone)]
struct Socket;

impl Platform for Forwarding {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: fyrqo::BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        real_now_ms()
    }
    fn sleep(&self, _ms: u64) -> fyrqo::BoxFuture<'static, ()> {
        Box::pin(futures_util::future::pending())
    }
    fn forward_channel<'a>(
        &'a self,
        _channel: &'a str,
        _ctx: &'a fyrqo::Ctx,
    ) -> Option<fyrqo::BoxFuture<'a, Response>> {
        Some(Box::pin(async {
            let mut r = Response::new(Body::Empty);
            *r.status_mut() = fyrqo::http::StatusCode::SWITCHING_PROTOCOLS;
            r.extensions_mut().insert(Socket);
            r
        }))
    }
}

#[test]
fn a_forwarded_websocket_upgrade_keeps_its_socket_and_no_body() {
    let options = r#"{"cors":{"origins":["https://app.test"]},"headers":[{"path":"/*","set":{"x-rule":"1"}}]}"#;
    let a = App::builder()
        .channel(fyrqo::realtime::Channel::new("chat"))
        .options(serde_json::from_str(options).unwrap())
        .build()
        .unwrap();
    let r = req("GET", "/_fyrqo/ch/chat", &[("upgrade", "websocket"), ("origin", "https://app.test")], "");
    let res = block_on(a.fetch(r, Arc::new(Forwarding)));
    assert_eq!(res.status(), 101);
    assert!(res.extensions().get::<Socket>().is_some());
    assert!(matches!(res.body(), Body::Empty));
    // Headers are added in place: the response is never rebuilt. CORS adds none: browsers look at them on no WebSocket.
    assert_eq!(res.headers()["x-rule"], "1");
    assert!(!res.headers().contains_key("access-control-allow-origin") && !res.headers().contains_key("vary"));
    assert!(fyrqo::response::null_body_status(res.status()));
    assert!(!fyrqo::response::null_body_status(fyrqo::http::StatusCode::OK));
}

/// `i18n` and preferences, as `packages/fyrqo/test/server/i18n.test.ts` checks the TS handler.
fn translated() -> App {
    translated_with(translated_options())
}

/// The i18n and preference options of [`translated`].
fn translated_options() -> AppOptions {
    serde_json::from_value(serde_json::json!({
        "i18n": {
            "source": "en",
            "locales": [
                { "code": "en", "name": "English", "dir": "ltr", "og": "en_US", "plural": { "categories": ["one", "other"], "expr": "n == 1 ? 0 : 1" } },
                { "code": "es", "name": "Español", "dir": "ltr", "og": "es_ES", "plural": { "categories": ["one", "many", "other"], "expr": "n == 1 ? 0 : n != 0 && n % 1000000 == 0 ? 1 : 2" } },
                { "code": "ar", "name": "العربية", "dir": "rtl", "og": "ar_EG", "plural": { "categories": ["other"], "expr": "0" } }
            ],
            "routing": "prefix-except-source",
            "queryParam": "lang",
            "detect": ["url", "cookie", "header"],
            "cookie": { "name": "fyrqo-locale", "maxAge": 60 },
            "site": "https://acme.dev",
            "catalogs": { "en": [null, null, null], "es": ["¡Hola, {who}!", "Inicio", ["# archivo", "# de archivos", "# archivos"]], "ar": [null, null, null] },
            "head": { "Home": 1 }
        },
        "preferences": {
            "cookie": "fyrqo-prefs",
            "maxAge": 60,
            "declared": [{ "name": "textSize", "values": ["normal", "large"], "default": "normal", "attribute": "data-text-size" }],
            "script": "SET()"
        }
    }))
    .unwrap()
}

/// The same with `/catalog` at `/catalogo` in Spanish, the language of `site.test` with `domain` routing.
fn translated_paths(routing: &str) -> AppOptions {
    let mut options = serde_json::to_value(translated_options()).unwrap();
    options["i18n"]["routing"] = routing.into();
    options["i18n"]["domains"] = serde_json::json!({ "site.test": "es" });
    options["i18n"]["pathTranslations"] = serde_json::json!({ "es": { "/catalog": "/catalogo" } });
    serde_json::from_value(options).unwrap()
}

fn translated_with(options: AppOptions) -> App {
    let mut home = Route::new("/");
    let mut p = PageModule::new(Arc::new(|r: fyrqo::Render, _props| {
        Box::pin(async move {
            let page = r.i18n();
            let hello = fyrqo::i18n::t(page, 0, "Hello, {who}!", &Value::object([("who", Value::str("Ada"))]));
            let files = fyrqo::i18n::plural(
                page,
                &Value::Number(3.0),
                &Value::object([("one", "# file".into()), ("other", "# files".into())]),
                Some(2),
                None,
                &Value::Undefined,
            );
            let link = fyrqo::i18n::l(page, &Value::str("/about"), &Value::Undefined);
            Ok(Value::html(format!(
                "<p>{}|{}|{}|{}</p>",
                esc(&hello),
                esc(&files),
                esc(&link),
                esc(&r.preference("textSize"))
            )))
        })
    }));
    p.head = Some(Arc::new(|_v: &Value| Value::object([("title", Value::str("Home"))])));
    home.page = Some(p);
    let mut about = Route::new("/about");
    about.page = Some(page(|_| "about".into()));
    App::builder()
        .route(home)
        .route(about)
        .api(Method::GET, "/api/where", |ctx| async move { Ok(json(&HashMap::from([("locale", ctx.locale.clone())]))) })
        .options(options)
        .build()
        .unwrap()
}

#[test]
fn i18n_locales_render_and_route() {
    let a = translated();
    let (status, _, body) = send(&a, req("GET", "/es", &[HTML, ("accept-language", "en")], ""));
    assert_eq!(status, 200);
    assert!(
        body.starts_with("<!doctype html><html lang=\"es\" dir=\"ltr\" data-text-size=\"normal\"><head>"),
        "{body}"
    );
    assert!(body.contains("<title>Inicio</title>"));
    assert!(body.contains("<p>¡Hola, Ada!|3 archivos|/es/about|normal</p>"), "{body}");
    assert!(body.contains("<link rel=\"alternate\" hreflang=\"x-default\" href=\"https://acme.dev/\"><link rel=\"canonical\" href=\"https://acme.dev/es\"><meta property=\"og:locale\" content=\"es_ES\">"));
    let (_, _, body) =
        send(&a, req("GET", "/ar", &[HTML, ("accept-language", "en"), ("cookie", "fyrqo-prefs=textSize%3Dlarge")], ""));
    assert!(body.starts_with("<!doctype html><html lang=\"ar\" dir=\"rtl\" data-text-size=\"large\">"), "{body}");
    assert!(body.contains("<p>Hello, Ada!|3 files|/ar/about|large</p>"), "{body}");

    // `/` goes to the reader's locale (not crawlers); other unprefixed paths are the source.
    let (status, h, _) = send(&a, req("GET", "/", &[HTML, ("accept-language", "es-AR,es;q=0.9")], ""));
    assert_eq!((status, h["location"].to_str().unwrap()), (302, "/es"));
    assert_eq!(h["cache-control"], "no-store");
    let vary: Vec<&str> = h.get_all("vary").iter().map(|v| v.to_str().unwrap()).collect();
    assert_eq!(vary, ["Cookie", "Accept-Language"]);
    let (status, _, _) = send(&a, req("GET", "/", &[HTML, ("accept-language", "es"), ("user-agent", "Googlebot")], ""));
    assert_eq!(status, 200);
    let (status, _, body) = send(&a, req("GET", "/about", &[HTML, ("accept-language", "es")], ""));
    assert_eq!((status, body.contains("<html lang=\"en\"")), (200, true));
    let (status, h, _) = send(&a, req("GET", "/en/about?x=1", &[HTML], ""));
    assert_eq!((status, h["location"].to_str().unwrap()), (308, "/about?x=1"));
    assert_eq!(send(&a, req("GET", "/es-xx/about", &[HTML], "")).0, 404);
    assert_eq!(send(&a, req("GET", "/fr", &[HTML], "")).0, 404);
    let (_, _, body) = send(&a, req("GET", "/es/api/where", &[], ""));
    assert_eq!(body, "{\"locale\":\"es\"}");
}

/// Over HTTP/2 a browser sends each cookie on a line of its own, and one beside the app's may hold raw bytes.
#[test]
fn the_language_and_the_preferences_are_found_among_other_cookies() {
    let a = translated();
    let es = "fyrqo-locale=es";
    let large = "fyrqo-prefs=textSize%3Dlarge";
    let raw = [b"city=Z\xfcrich; ".as_slice(), es.as_bytes(), b"; ", large.as_bytes()].concat();
    for lines in [
        vec![b"theme=dark".to_vec(), es.into(), large.into()],
        vec![format!("city=Zürich; {es}; {large}").into()],
        vec![raw],
    ] {
        let send = |uri: &str| {
            let mut asked = req("GET", uri, &[HTML, ("accept-language", "en")], "");
            for line in &lines {
                asked.headers_mut().append("cookie", fyrqo::http::HeaderValue::from_bytes(line).unwrap());
            }
            send(&a, asked)
        };
        let (status, headers, _) = send("/");
        assert_eq!((status, headers.get("location").map(|to| to.to_str().unwrap())), (302, Some("/es")));
        let (_, _, body) = send("/es");
        assert!(body.contains(" data-text-size=\"large\""), "{body}");
    }
}

/// A shared cache goes by `Vary`: with `cors` on, it still names what chose the language.
#[test]
fn cors_keeps_the_fields_an_answer_varies_on() {
    let mut options = translated_options();
    options.cors = serde_json::from_value(serde_json::json!({ "origins": ["https://app.test"] })).unwrap();
    let a = translated_with(options);
    for (language, status) in [("en", 200), ("es", 302)] {
        for origin in ["https://app.test", "https://other.test"] {
            let asked = [HTML, ("accept-language", language), ("origin", origin)];
            let (found, headers, _) = send(&a, req("GET", "/", &asked, ""));
            let vary: Vec<&str> = headers.get_all("vary").iter().map(|line| line.to_str().unwrap()).collect();
            assert_eq!((found, vary), (status, vec!["Cookie, Accept-Language, origin"]), "{language} {origin}");
        }
    }
}

/// The home page in the source language is one link away, whatever the browser prefers.
#[test]
fn the_source_language_has_an_address_for_the_home_page() {
    let mut picker = Route::new("/picker");
    picker.page = Some(PageModule::new(Arc::new(|r: fyrqo::Render, _props| {
        Box::pin(async move {
            let link = fyrqo::i18n::l(r.i18n(), &Value::str("/"), &Value::str("en"));
            Ok(Value::html(format!("<a href=\"{}\">English</a>", esc(&link))))
        })
    })));
    let mut home = Route::new("/");
    home.page = Some(page(|_| "home".into()));
    let a = App::builder().route(home).route(picker).options(translated_options()).build().unwrap();
    for reader in [("accept-language", "es-ES"), ("cookie", "fyrqo-locale=es")] {
        let (_, _, body) = send(&a, req("GET", "/es/picker", &[HTML, reader], ""));
        assert!(body.contains("<a href=\"/en\">English</a>"), "{body}");
        let (status, h, body) = send(&a, req("GET", "/en", &[HTML, reader], ""));
        assert_eq!((status, h.get("vary")), (200, None));
        assert!(body.contains("<html lang=\"en\" dir=\"ltr\""), "{body}");
        assert!(body.contains("<link rel=\"canonical\" href=\"https://acme.dev/\">"), "{body}");
    }
}

/// A redirect of `handle` stays in the request's locale, as a loader's does (`packages/fyrqo/test/server/i18n.test.ts`).
#[test]
fn a_redirect_of_the_hook_stays_in_the_locale() {
    let app = |routing: &str| {
        let mut options = serde_json::to_value(translated_paths(routing)).unwrap();
        options["i18n"]["pathTranslations"]["es"] = serde_json::json!({ "/about": "/datos", "/datos": "/cifras" });
        let mut go = Route::new("/go");
        go.page = Some(page(|_| String::new()));
        App::builder()
            .options(serde_json::from_value(options).unwrap())
            .route(go)
            .loader("/go", |_| async { Err::<(), _>(fyrqo::redirect("/about", 303)) })
            .hooks(Arc::new(|ctx, next| {
                Box::pin(async move {
                    let to = "/about?next=1";
                    match ctx.query("by").as_deref() {
                        Some("throw") => Err(fyrqo::redirect(to, 303)),
                        Some("return") => Ok(fyrqo::response::redirect(to, 303)),
                        Some("name") => Ok(fyrqo::response::redirect("/en/about", 303)),
                        // A new answer with what the route's says.
                        _ => {
                            let routed = next.resolve(ctx).await;
                            let mut own = Response::new(Body::Empty);
                            *own.status_mut() = routed.status();
                            own.headers_mut().clone_from(routed.headers());
                            Ok(own)
                        }
                    }
                })
            }))
            .build()
            .unwrap()
    };
    let to = |app: &App, path: &str| {
        let (status, h, _) = send(app, req("GET", path, &[HTML], ""));
        assert_eq!(status, 303, "{path}");
        h["location"].to_str().unwrap().to_string()
    };
    let (prefix, query, domain) = (app("prefix-except-source"), app("query"), app("domain"));
    for by in ["throw", "return"] {
        assert_eq!(to(&prefix, &format!("/es/go?by={by}")), "/es/datos?next=1");
        assert_eq!(to(&prefix, &format!("/go?by={by}")), "/about?next=1");
        assert_eq!(to(&query, &format!("/go?lang=es&by={by}")), "/about?next=1&lang=es");
        assert_eq!(to(&domain, &format!("/go?by={by}")), "/datos?next=1");
    }
    assert_eq!(to(&prefix, "/es/go?by=name"), "/en/about");
    assert_eq!(to(&prefix, "/es/go"), "/es/datos");
    assert_eq!(to(&domain, "/go"), "/datos");
}

/// As in `packages/fyrqo/test/server/i18n.test.ts`.
#[test]
fn a_hook_that_knows_its_page_by_one_address_only_sends_nobody_around_for_ever() {
    let mut options = serde_json::to_value(translated_paths("prefix-except-source")).unwrap();
    options["i18n"]["pathTranslations"]["es"] = serde_json::json!({ "/about": "/qu%C3%A9-es" });
    let mut about = Route::new("/about");
    about.page = Some(page(|_| String::new()));
    let app = App::builder()
        .options(serde_json::from_value(options).unwrap())
        .route(about)
        .hooks(Arc::new(|ctx, next| {
            Box::pin(async move {
                if ctx.url.pathname == "/about" {
                    return Ok(next.resolve(ctx).await);
                }
                Err(fyrqo::redirect(&format!("/about?next={}", ctx.url.pathname), 303))
            })
        }))
        .build()
        .unwrap();
    let to = |method: &str, path: &str| {
        let (status, h, _) = send(&app, req(method, path, &[HTML], ""));
        h.get("location").map_or_else(|| status.to_string(), |to| to.to_str().unwrap().to_owned())
    };
    let there = "/es/qu%C3%A9-es";
    assert_eq!(to("GET", "/es/go"), format!("{there}?next=/es/go"));
    assert_eq!(to("GET", &format!("{there}?next=/es/go")), format!("/about?next={there}"));
    assert_eq!(to("GET", &format!("/about?next={there}")), "200");
    assert_eq!(to("POST", there), format!("{there}?next={there}"));
}

/// `trailingSlash: 'always'`: the links to a page in every language are addresses that answer, as
/// `packages/fyrqo/test/server/i18n.test.ts` checks on the TS runtime.
#[test]
fn i18n_links_have_the_slash_that_pages_have() {
    let mut options = translated_options();
    options.trailing_slash = Some(fyrqo::spec::TrailingSlash::Always);
    let a = translated_with(options);
    let (status, _, body) = send(&a, req("GET", "/es/about/?q=1", &[HTML], ""));
    assert_eq!(status, 200);
    let links = "<link rel=\"alternate\" hreflang=\"en\" href=\"https://acme.dev/about/?q=1\"><link rel=\"alternate\" hreflang=\"es\" href=\"https://acme.dev/es/about/?q=1\"><link rel=\"alternate\" hreflang=\"ar\" href=\"https://acme.dev/ar/about/?q=1\"><link rel=\"alternate\" hreflang=\"x-default\" href=\"https://acme.dev/about/?q=1\"><link rel=\"canonical\" href=\"https://acme.dev/es/about/?q=1\">";
    assert!(body.contains(links), "{body}");
    let (_, _, body) = send(&a, req("GET", "/es/", &[HTML], ""));
    let links = "<link rel=\"alternate\" hreflang=\"x-default\" href=\"https://acme.dev/\"><link rel=\"canonical\" href=\"https://acme.dev/es/\">";
    assert!(body.contains(links), "{body}");
}

#[test]
fn isr_regenerates_with_the_locale_and_typed_search_of_the_request() {
    let mut r = Route::new("/news");
    let mut p = page(|props| {
        format!("{}:{}", props.get("data").to_js_string(), props.get("search").get("page").to_js_string())
    });
    p.revalidate = Some(fyrqo::Revalidate::after(60.0));
    p.search = true;
    r.page = Some(p);
    let search: fyrqo::schema::Operation = serde_json::from_value(serde_json::json!({
        "query": { "type": "object", "properties": { "page": { "type": "integer" } } }
    }))
    .unwrap();
    let a = App::builder()
        .options(translated_options())
        .route(r)
        .loader("/news", |ctx| async move { Ok(ctx.locale.clone()) })
        .operations(HashMap::from([("SEARCH /news".to_string(), search)]))
        .build()
        .unwrap();
    for state in ["MISS", "HIT"] {
        let (status, h, body) = send(&a, req("GET", "/es/news?page=2", &[HTML], ""));
        assert_eq!((status, h["x-fyrqo-cache"].to_str().unwrap()), (200, state));
        assert!(body.contains("<html lang=\"es\""), "{body}");
        assert!(body.contains("es:2"), "{state}: {body}");
    }
}

#[test]
fn isr_never_shares_a_page_marked_private_or_no_store() {
    let counter = Arc::new(std::sync::atomic::AtomicU32::new(0));
    // A loader marks its render private (a per-visitor page under `revalidate`).
    let mut r = Route::new("/me");
    let mut p = page(|props| format!("n{}", props.get("data").to_js_string()));
    p.revalidate = Some(fyrqo::Revalidate::after(60.0));
    r.page = Some(p);
    // The page itself says no-store.
    let mut fixed = Route::new("/fixed");
    let mut p = page(|_| "fixed".into());
    p.revalidate = Some(fyrqo::Revalidate::after(60.0));
    p.cache = Some("no-store".into());
    fixed.page = Some(p);
    let c = counter.clone();
    let a = App::builder()
        .route(r)
        .route(fixed)
        .loader("/me", move |ctx| {
            ctx.set_header("cache-control", "Private, max-age=0");
            let n = c.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async move { Ok(n) }
        })
        .build()
        .unwrap();
    let (_, h1, b1) = send(&a, req("GET", "/me", &[HTML], ""));
    let (_, h2, b2) = send(&a, req("GET", "/me", &[HTML], ""));
    assert!(h1.get("x-fyrqo-cache").is_none() && h2.get("x-fyrqo-cache").is_none());
    assert_eq!(h2["cache-control"], "Private, max-age=0");
    assert_ne!(b1, b2);
    let (_, h, _) = send(&a, req("GET", "/fixed", &[HTML], ""));
    assert!(h.get("x-fyrqo-cache").is_none());
    assert_eq!(h["cache-control"], "no-store");
}

/// `/account` under `revalidate`: it shows who the hooks say is asking and the cookie the render saw. The hooks
/// read `user=<name>` from the cookie into `locals`, and mark that request's answer with `opt_out` (a header set
/// before `next.resolve`).
fn session_app(opt_out: Option<(&'static str, &'static str)>) -> (App, Arc<std::sync::atomic::AtomicU32>) {
    let mut r = Route::new("/account");
    let mut p = page(|props| format!("<p>{}</p>", props.get("data").to_js_string()));
    p.revalidate = Some(fyrqo::Revalidate::after(60.0));
    r.page = Some(p);
    let counter = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let c = counter.clone();
    let a = App::builder()
        .route(r)
        .loader("/account", move |ctx| {
            c.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let user = ctx.local("user");
            let who = if user.is_nullish() { "nobody".to_string() } else { user.to_js_string() };
            let cookie = ctx.header("cookie").unwrap_or("none").to_string();
            async move { Ok(format!("{who} cookie:{cookie}")) }
        })
        .hooks(Arc::new(move |ctx, next| {
            Box::pin(async move {
                if let Some(user) = ctx.cookie("user") {
                    ctx.set_local("user", Value::from(user));
                    if let Some((name, value)) = opt_out {
                        ctx.set_header(name, value);
                    }
                }
                Ok(next.resolve(ctx).await)
            })
        }))
        .build()
        .unwrap();
    (a, counter)
}

#[test]
fn isr_stores_a_render_without_the_visitors_cookie_or_locals() {
    let (a, _) = session_app(None);
    // Ada misses the cache: the copy made for everyone must not be her page.
    let (_, h, body) = send(&a, req("GET", "/account", &[HTML, ("cookie", "user=ada")], ""));
    assert_eq!(h["x-fyrqo-cache"], "MISS");
    assert!(body.contains("<p>nobody cookie:none</p>"), "{body}");
    let (_, h, body) = send(&a, req("GET", "/account", &[HTML, ("cookie", "user=bea")], ""));
    assert_eq!(h["x-fyrqo-cache"], "HIT");
    assert!(body.contains("<p>nobody cookie:none</p>"), "{body}");
}

#[test]
fn isr_hooks_take_a_request_out_of_the_shared_cache_before_the_lookup() {
    for (name, value) in [("cache-control", "private, no-store"), ("set-cookie", "user=ada; Max-Age=60")] {
        let (a, counter) = session_app(Some((name, value)));
        let ada = || send(&a, req("GET", "/account", &[HTML, ("cookie", "user=ada")], ""));
        let anyone = || send(&a, req("GET", "/account", &[HTML], ""));
        // No copy yet: a request the hooks took out does not make one.
        let (_, h, body) = ada();
        assert!(h.get("x-fyrqo-cache").is_none(), "{name}: {h:?}");
        assert!(body.contains("<p>ada cookie:user=ada</p>"), "{name}: {body}");
        let (_, h, body) = anyone();
        assert_eq!(h["x-fyrqo-cache"], "MISS", "{name}");
        assert!(body.contains("<p>nobody cookie:none</p>"), "{name}: {body}");
        // A copy exists: the request the hooks took out is not answered from it, and keeps the hooks' header.
        let (_, h, body) = ada();
        assert!(h.get("x-fyrqo-cache").is_none(), "{name}: {h:?}");
        assert!(body.contains("<p>ada cookie:user=ada</p>"), "{name}: {body}");
        assert_eq!(h[name], value);
        // And it left the shared copy as it was.
        let (_, h, body) = anyone();
        assert_eq!(h["x-fyrqo-cache"], "HIT", "{name}");
        assert!(body.contains("<p>nobody cookie:none</p>"), "{name}: {body}");
        assert_eq!(counter.load(std::sync::atomic::Ordering::SeqCst), 3, "{name}");
    }
}

#[test]
fn a_body_is_decoded_as_fetch_decodes_it() {
    // `request.text()` and `request.json()` drop one leading byte-order mark, and no other.
    let a = App::builder()
        .api(Method::POST, "/api/text", |ctx| async move { Ok(json(&ctx.text().await?)) })
        .api(Method::POST, "/api/json", |ctx| async move { Ok(json(&ctx.json_value().await?.to_json_value())) })
        .build()
        .unwrap();
    let post = |path: &str, body: &str| send(&a, req("POST", path, &[("content-type", "text/csv")], body));
    assert_eq!(post("/api/text", "\u{feff}amount,note").2, r#""amount,note""#);
    assert_eq!(post("/api/text", "amount,\u{feff}note").2, "\"amount,\u{feff}note\"");
    assert_eq!(post("/api/text", "\u{feff}\u{feff}x").2, "\"\u{feff}x\"");
    let (status, _, out) = post("/api/json", "\u{feff}{\"amount\":19.95}");
    assert_eq!((status, out.as_str()), (200, r#"{"amount":19.95}"#));
}

#[test]
fn a_body_that_is_no_form_is_a_400() {
    // As `await ctx.request.formData()` of the TypeScript server (packages/fyrqo/test/server/own-answers.test.ts).
    let a = App::builder()
        .api(Method::POST, "/api/form", |ctx| async move { Ok(json(&ctx.form_data().await?.get("a").to_json_value())) })
        .build()
        .unwrap();
    let post = |kind: &str, body: &str| {
        let (status, _, out) = send(&a, req("POST", "/api/form", &[("content-type", kind)], body));
        (status, out)
    };
    let form = "application/x-www-form-urlencoded";
    assert_eq!(post(form, "a=1"), (200, "\"1\"".into()));
    assert_eq!(post("Application/X-WWW-Form-Urlencoded; charset=UTF-8", "a=1"), (200, "\"1\"".into()));
    assert_eq!(post(form, ""), (200, "null".into()));
    for (kind, body, says) in [
        ("text/plain", "a=1", "Expected a form"),
        ("", "a=1", "Expected a form"),
        ("application/json", "{}", "Expected a form"),
        ("multipart/form-data", "--x", "Invalid multipart form"),
        ("multipart/form-data; boundary=x", "--x\r\nzz", "Invalid multipart form"),
    ] {
        let (status, out) = post(kind, body);
        assert_eq!(status, 400, "{kind}");
        assert!(out.contains(says), "{kind}: {out}");
    }
}

#[test]
fn a_posted_form_keeps_its_files() {
    // What compiled TS does with `const form = await ctx.request.formData()`.
    let a = App::builder()
        .api(Method::POST, "/api/import", |ctx| async move {
            let form = ctx.form_data().await?;
            let (title, notes, empty) = (form.get("title"), form.get("notes"), form.get("empty"));
            let text = fyrqo::js::file_text(&notes)?;
            let out = Value::object([
                ("title", title.clone()),
                (
                    "kinds",
                    Value::array(
                        [&title, &notes, &form.get("missing")].iter().map(|v| Value::str(v.type_of())).collect(),
                    ),
                ),
                ("name", notes.get("name")),
                ("type", notes.get("type")),
                ("size", notes.get("size")),
                ("dated", Value::Bool(notes.get("lastModified").to_number() >= 0.0)),
                ("text", text),
                ("string", Value::str(notes.to_js_string())),
                ("json", notes.clone()),
                ("empty", Value::array(vec![empty.get("name"), empty.get("type"), empty.get("size")])),
                ("notText", Value::str(fyrqo::js::file_text(&title).unwrap_err().to_string())),
            ]);
            Ok(json(&out.to_json_value()))
        })
        .build()
        .unwrap();
    let multipart = "--b0\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nSummer\r\n\
                     --b0\r\nContent-Disposition: form-data; name=\"notes\"; filename=\"notes.csv\"\r\n\
                     Content-Type: Text/CSV\r\n\r\n\u{feff}amount\r\n19.95\r\n\
                     --b0\r\nContent-Disposition: form-data; name=\"empty\"; filename=\"\"\r\n\r\n\r\n\
                     --b0\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nWinter\r\n\
                     --b0\r\nContent-Disposition: form-data; name=\"notes\"\r\n\r\na second, as text\r\n--b0--\r\n";
    let headers = [("content-type", "multipart/form-data; boundary=b0")];
    let (status, _, out) = send(&a, req("POST", "/api/import", &headers, multipart));
    assert_eq!(status, 200, "{out}");
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&out).unwrap(),
        serde_json::json!({
            "title": "Summer",
            "kinds": ["string", "object", "undefined"],
            "name": "notes.csv",
            "type": "text/csv",
            "size": 16,
            "dated": true,
            "text": "amount\r\n19.95",
            "string": "[object File]",
            "json": {},
            "empty": ["", "text/plain", 0],
            "notText": "TypeError: text() is read from an uploaded file (a file field of request.formData()), not from a string: the field was sent as text",
        })
    );
    // A urlencoded form has no files, and a multipart body cut short is a 400.
    let (status, _, out) = send(
        &a,
        req("POST", "/api/import", &[("content-type", "application/x-www-form-urlencoded")], "title=Summer&notes=x"),
    );
    assert_eq!((status, out.contains("TypeError")), (500, false), "{out}");
    let (status, _, _) = send(&a, req("POST", "/api/import", &headers, &multipart[..multipart.len() - 12]));
    assert_eq!(status, 400);
}

#[test]
fn a_validated_body_reads_multipart_text_fields_like_urlencoded() {
    let body: fyrqo::schema::Operation = serde_json::from_value(serde_json::json!({
        "body": {
            "type": "object",
            "properties": { "title": { "type": "string" }, "n": { "type": "integer" } },
            "required": ["title"],
        }
    }))
    .unwrap();
    let a = App::builder()
        .api(Method::POST, "/api/notes", |ctx| async move { Ok(json(&ctx.input().get("body").to_json_value())) })
        .operations(HashMap::from([("POST /api/notes".to_string(), body)]))
        .build()
        .unwrap();
    let multipart = "--b0\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nHi\r\n\
                     --b0\r\nContent-Disposition: form-data; name=\"file\"; filename=\"x.txt\"\r\n\r\nskip\r\n\
                     --b0\r\nContent-Disposition: form-data; name=\"n\"\r\n\r\n2\r\n--b0--\r\n";
    let (status, _, out) =
        send(&a, req("POST", "/api/notes", &[("content-type", "multipart/form-data; boundary=b0")], multipart));
    assert_eq!(status, 200, "{out}");
    assert_eq!(serde_json::from_str::<serde_json::Value>(&out).unwrap(), serde_json::json!({ "title": "Hi", "n": 2 }));
    let (status, _, out) =
        send(&a, req("POST", "/api/notes", &[("content-type", "application/x-www-form-urlencoded")], "title=Hi&n=2"));
    assert_eq!(
        (status, serde_json::from_str::<serde_json::Value>(&out).unwrap()),
        (200, serde_json::json!({ "title": "Hi", "n": 2 }))
    );
}

#[test]
fn a_page_under_its_own_policy_rules_gets_its_own_build_marker() {
    let options: AppOptions = serde_json::from_value(serde_json::json!({
        "navigation": "client",
        "headers": [
            { "path": "/*", "set": { "Content-Security-Policy": "default-src 'self'" } },
            { "path": "/admin/*", "set": { "Content-Security-Policy": "default-src 'none'" } },
            { "path": "/docs/*", "set": { "X-Robots-Tag": "noindex" } },
            { "path": "/admin/users", "remove": ["Permissions-Policy"] }
        ]
    }))
    .unwrap();
    let manifest: fyrqo::spec::ClientManifest = serde_json::from_value(serde_json::json!({
        "islands": {}, "loader": "", "router": "/_fyrqo/fyrqo-router-x.js", "build": "b42"
    }))
    .unwrap();
    let mut b = App::builder().options(options).manifest(manifest);
    for path in ["/", "/admin/users", "/docs/a"] {
        let mut r = Route::new(path);
        r.page = Some(page(|_| "hello".into()));
        b = b.route(r);
    }
    let a = b.build().unwrap();
    let build = |path: &str| {
        let (_, _, body) = send(&a, req("GET", path, &[HTML], ""));
        let at = body.find("&quot;build&quot;:&quot;").expect("a build marker") + 24;
        body[at..at + body[at..].find("&quot;").unwrap()].to_string()
    };
    assert_eq!(build("/"), "b42");
    assert_eq!(build("/docs/a"), "b42");
    assert_eq!(build("/admin/users"), "b42#1,3");
}

fn cookie_session_app() -> App {
    app_with_session(fyrqo::spec::SessionOptions::default())
}

fn app_with_session(session: fyrqo::spec::SessionOptions) -> App {
    use fyrqo::app::{EndpointModule, handler_fn, load_fn};
    let mut login = Route::new("/login");
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "POST".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            ctx.session_regenerate()?;
            ctx.session_set("user", &Value::str("ada"))?;
            ctx.set_cookie("seen", "1", &Value::Undefined);
            Ok(json(&HashMap::from([("ok", true)])))
        }),
    );
    login.endpoint = Some(e);
    let mut me = Route::new("/me");
    let mut e = EndpointModule {
        guard: Some(load_fn(|ctx: Arc<fyrqo::Ctx>| async move { ctx.session_has("user") })),
        ..Default::default()
    };
    e.handlers.insert(
        "GET".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            Ok(json(&HashMap::from([("user", ctx.session_get("user")?.to_js_string())])))
        }),
    );
    me.endpoint = Some(e);
    let mut out = Route::new("/logout");
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "POST".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            ctx.session_destroy()?;
            Ok(json(&HashMap::from([("ok", true)])))
        }),
    );
    out.endpoint = Some(e);
    let options = AppOptions { session: Some(session), ..Default::default() };
    App::builder().route(login).route(me).route(out).options(options).kv(KV.clone()).build().unwrap()
}

#[test]
fn sessions_carry_between_requests_and_guards_refuse_without_one() {
    let app = cookie_session_app();
    let keys = platform(&[("SESSION_SECRET", "k-0123456789abcdef-0123456789abcdef")]);
    let (status, headers, _) =
        send_on(&app, req("POST", "/login", &[("content-type", "application/json")], "{}"), keys.clone());
    assert_eq!(status, 200);
    let cookies: Vec<&str> = headers.get_all("set-cookie").iter().map(|v| v.to_str().unwrap()).collect();
    assert_eq!(cookies[0], "seen=1; Path=/; Secure; HttpOnly; SameSite=Lax");
    assert!(cookies[1].starts_with("__Host-fyrqo-session=v1."), "{cookies:?}");
    assert!(cookies[1].ends_with("; Max-Age=86400; Path=/; Secure; HttpOnly; SameSite=Lax"));
    let session = cookies[1].split(';').next().unwrap();
    // The guard: no session, 403; with the cookie, through to the handler.
    assert_eq!(send_on(&app, req("GET", "/me", &[], ""), keys.clone()).0, 403);
    let (status, _, body) = send_on(&app, req("GET", "/me", &[("cookie", session)], ""), keys.clone());
    assert_eq!((status, body.as_str()), (200, r#"{"user":"ada"}"#));
    // The browser is told that another session began (the client router, or a service worker), and nothing while one
    // goes on.
    let told = |r| send_on(&app, r, keys.clone()).1.get("x-fyrqo-nav").map(|v| v.to_str().unwrap().to_owned());
    let json = ("content-type", "application/json");
    assert_eq!(told(req("POST", "/login", &[json, ("x-fyrqo-nav", "1")], "{}")).as_deref(), Some("session"));
    assert_eq!(told(req("POST", "/login", &[json], "{}")).as_deref(), Some("session"));
    assert_eq!(told(req("GET", "/me", &[("cookie", session), ("x-fyrqo-nav", "1")], "")), None);
    // A cookie sealed with another key is no session.
    let other = platform(&[("SESSION_SECRET", "z-0123456789abcdef-0123456789abcdef")]);
    assert_eq!(send_on(&app, req("GET", "/me", &[("cookie", session)], ""), other).0, 403);
    // Without keys in production: a request that uses the session fails; the error says what to set.
    let (status, _, body) = send_on(&app, req("GET", "/me", &[], ""), platform(&[]));
    assert_eq!(status, 500);
    assert!(!body.contains("SESSION_SECRET") || body.contains("set SESSION_SECRET"));
}

/// No cache keeps an answer that only the client router understands, whatever the config says of the address: a visitor
/// who opens it without the router would get nothing.
#[test]
fn an_answer_for_the_client_router_is_kept_by_no_cache() {
    use fyrqo::app::{EndpointModule, handler_fn};
    let mut pay = Route::new("/api/pay");
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "GET".to_string(),
        handler_fn(|_ctx| async move { Err(fyrqo::redirect("https://pay.example/order", 303)) }),
    );
    pay.endpoint = Some(e);
    let options: AppOptions = serde_json::from_value(serde_json::json!({
        "headers": [{ "path": "/api/*", "set": { "CDN-Cache-Control": "max-age=300" } }]
    }))
    .unwrap();
    let app = App::builder().route(pay).options(options).build().unwrap();
    let ask = |sent: &[(&str, &str)]| {
        let (status, headers, _) = send(&app, req("GET", "/api/pay", sent, ""));
        let header = |name: &str| headers.get(name).map(|v| v.to_str().unwrap().to_owned());
        (status, header("cache-control"), header("cdn-cache-control"))
    };
    let form = [("x-fyrqo-nav", "1"), HTML, ("idempotency-key", "\"one\"")];
    assert_eq!(ask(&form), (204, Some("private, no-store".into()), None));
    assert_eq!(ask(&[]).2.as_deref(), Some("max-age=300"));
}

#[test]
fn csp_nonces_are_fresh_per_request_and_only_on_fyrqo_scripts() {
    let options: AppOptions = serde_json::from_value(serde_json::json!({
        "navigation": "client",
        "head": "<script src=\"https://cdn.example/a.js\"></script>",
        "headers": [{ "path": "/*", "set": {
            "Content-Security-Policy": "script-src 'self' 'sha256-x' 'nonce-{fyrqo}'"
        } }]
    }))
    .unwrap();
    let manifest: fyrqo::spec::ClientManifest = serde_json::from_value(serde_json::json!({
        "islands": {}, "loader": "", "router": "/_fyrqo/fyrqo-router-x.js", "build": "b1"
    }))
    .unwrap();
    let mut r = Route::new("/");
    // The page's own markup, even a script in it, never gets the nonce.
    r.page = Some(page(|_| "<script>evil()</script>".into()));
    let a = App::builder().options(options).manifest(manifest).route(r).build().unwrap();
    let nonce = |body: &str, h: &fyrqo::http::HeaderMap| {
        let csp = h["content-security-policy"].to_str().unwrap().to_string();
        let at = csp.find("'nonce-").expect("a nonce") + 7;
        let n = csp[at..csp[at..].find('\'').unwrap() + at].to_string();
        assert!(body.contains(&format!("<script nonce=\"{n}\" type=\"module\" src=\"/_fyrqo/fyrqo-router-x.js\">")));
        assert!(body.contains(&format!("<script nonce=\"{n}\" src=\"https://cdn.example/a.js\">")));
        assert!(body.contains("<script>evil()</script>"));
        n
    };
    let (_, h1, b1) = send(&a, req("GET", "/", &[HTML], ""));
    let (_, h2, b2) = send(&a, req("GET", "/", &[HTML], ""));
    let (n1, n2) = (nonce(&b1, &h1), nonce(&b2, &h2));
    assert_ne!(n1, n2);
    assert!(n1.len() >= 22);
}

#[test]
fn rate_limits_answer_429_before_the_handler() {
    use fyrqo::app::{EndpointModule, handler_fn};
    let mut r = Route::new("/api/login");
    let mut e = EndpointModule {
        rate_limit: Some(fyrqo::spec::RateLimitRule { limit: 1, window: 60, key: None, ipv6_prefix: None }),
        ..Default::default()
    };
    e.handlers.insert("POST".to_string(), handler_fn(|_ctx| async move { Ok(json(&HashMap::from([("ok", true)]))) }));
    r.endpoint = Some(e);
    let options: AppOptions =
        serde_json::from_value(serde_json::json!({ "rateLimit": { "/api/*": { "limit": 5, "window": 60 } } })).unwrap();
    let a = App::builder().options(options).route(r).build().unwrap();
    let (status, h, _) = send(&a, req("POST", "/api/login", &[], ""));
    assert_eq!(status, 200);
    let policies: Vec<&str> = h.get_all("ratelimit-policy").iter().map(|v| v.to_str().unwrap()).collect();
    assert_eq!(policies, ["\"/api/*\";q=5;w=60", "\"/api/login\";q=1;w=60"]);
    let (status, h, _) = send(&a, req("POST", "/api/login", &[], ""));
    assert_eq!(status, 429);
    assert_eq!(h["cache-control"], "no-store");
    assert!(h["retry-after"].to_str().unwrap().parse::<u64>().unwrap() <= 60);
}

#[test]
fn an_idempotency_key_replays_the_first_answer() {
    use fyrqo::app::{EndpointModule, handler_fn};
    let runs = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let counter = runs.clone();
    let mut r = Route::new("/api/pay");
    let mut e = EndpointModule { idempotent: Some(60), ..Default::default() };
    e.handlers.insert(
        "POST".to_string(),
        handler_fn(move |ctx| {
            let n = counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            async move {
                let body: serde_json::Value = ctx.json().await?;
                Ok(json(&serde_json::json!({ "paid": body["amount"], "run": n })))
            }
        }),
    );
    r.endpoint = Some(e);
    let a = App::builder().route(r).build().unwrap();
    let pay = |body: &str, key: &str| {
        send(&a, req("POST", "/api/pay", &[("content-type", "application/json"), ("idempotency-key", key)], body))
    };
    let (s1, _, b1) = pay(r#"{"amount":5}"#, "\"k1\"");
    let (s2, h2, b2) = pay(r#"{"amount":5}"#, "\"k1\"");
    assert_eq!((s1, b1.as_str()), (200, r#"{"paid":5,"run":1}"#));
    assert_eq!((s2, b2.as_str()), (200, r#"{"paid":5,"run":1}"#));
    assert!(h2["content-type"].to_str().unwrap().contains("application/json"));
    assert_eq!(pay(r#"{"amount":6}"#, "\"k1\"").0, 422);
    assert_eq!(pay(r#"{"amount":5}"#, "bad key").0, 400);
    assert_eq!(runs.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[test]
fn unexpected_errors_reach_on_error_with_the_request_id() {
    let seen = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let sink = seen.clone();
    let a = App::builder()
        .api(Method::GET, "/boom", |_ctx| async move { Err::<Response, _>(fyrqo::other("database down")) })
        .api(Method::GET, "/gone", |_ctx| async move { Err::<Response, _>(fyrqo::error(410, "Gone")) })
        .on_error(fyrqo::app::error_fn(move |v| {
            sink.lock().unwrap().push(v);
            async { Ok(Value::Undefined) }
        }))
        .build()
        .unwrap();
    assert_eq!(send(&a, req("GET", "/boom", &[("x-request-id", "r-9")], "")).0, 500);
    assert_eq!(send(&a, req("GET", "/gone", &[], "")).0, 410);
    let tp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    assert_eq!(send(&a, req("GET", "/boom", &[("traceparent", tp)], "")).0, 500);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].get("ctx").get("requestId").to_js_string(), "r-9");
    assert_eq!(seen[0].get("error").get("message").to_js_string(), "database down");
    assert_eq!(seen[0].get("status").to_js_string(), "500");
    assert_eq!(seen[0].get("where").to_js_string(), "request");
    assert_eq!(seen[1].get("ctx").get("requestId").to_js_string(), "4bf92f3577b34da6a3ce929d0e0e4736");
}

#[test]
fn an_endpoints_stream_that_breaks_half_way_is_told_to_on_error_once() {
    let seen = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let sink = seen.clone();
    let rows = |fails: bool| {
        let rows = futures_util::stream::iter(0..3);
        Body::stream(futures_util::StreamExt::map(rows, move |row| match row {
            1 if fails => Err("the database is gone".into()),
            row => Ok(format!("row {row}\n").into()),
        }))
    };
    let a = App::builder()
        .api(Method::GET, "/export", move |_ctx| async move {
            Ok(fyrqo::http::Response::builder().status(206).body(rows(true)).unwrap())
        })
        .api(Method::GET, "/whole", move |_ctx| async move { Ok(Response::new(rows(false))) })
        .on_error(fyrqo::app::error_fn(move |v| {
            sink.lock().unwrap().push(v);
            async { Ok(Value::Undefined) }
        }))
        .build()
        .unwrap();
    assert_eq!(send(&a, req("GET", "/whole", &[], "")).2, "row 0\nrow 1\nrow 2\n");
    let export = req("GET", "/export", &[("x-request-id", "r-9")], "");
    let read = block_on(async { a.fetch(export, platform(&[])).await.into_body().bytes(None).await });
    assert_eq!(read.unwrap_err().to_string(), "the database is gone");
    let seen = seen.lock().unwrap();
    let heard: Vec<String> = seen
        .iter()
        .map(|v| {
            let of = |value: Value| value.to_js_string();
            let (error, id) = (v.get("error").get("message"), v.get("ctx").get("requestId"));
            [of(v.get("where")), of(v.get("status")), of(id), of(error)].join(" ")
        })
        .collect();
    assert_eq!(heard, ["stream 206 r-9 the database is gone"]);
}

#[test]
fn audit_events_carry_who_and_the_request_and_fyrqo_writes_its_own() {
    use fyrqo::app::{EndpointModule, handler_fn, load_fn};
    let seen = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    let sink = seen.clone();
    let mut refund = Route::new("/refund");
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "POST".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            ctx.set_local("user", Value::object([("id", Value::from(7u32))]));
            ctx.audit("order.refunded", Value::object([("order", Value::str("o-1"))]));
            Ok(json(&HashMap::from([("ok", true)])))
        }),
    );
    refund.endpoint = Some(e);
    let mut admin = Route::new("/admin");
    let mut e = EndpointModule {
        guard: Some(load_fn(|_ctx: Arc<fyrqo::Ctx>| async move { Ok(Value::Bool(false)) })),
        ..Default::default()
    };
    e.handlers.insert("GET".to_string(), handler_fn(|_ctx: Arc<fyrqo::Ctx>| async move { Ok(fyrqo::text("no", 200)) }));
    admin.endpoint = Some(e);
    let a = App::builder()
        .route(refund)
        .route(admin)
        .audit(fyrqo::app::error_fn(move |v| {
            sink.lock().unwrap().push(v);
            async { Ok(Value::Undefined) }
        }))
        .build()
        .unwrap();
    let json_post = [("x-request-id", "r-1"), ("content-type", "application/json")];
    assert_eq!(send(&a, req("POST", "/refund", &json_post, "{}")).0, 200);
    assert_eq!(send(&a, req("GET", "/admin", &[], "")).0, 403);
    let form = [("origin", "https://evil.example"), ("content-type", "application/x-www-form-urlencoded")];
    assert_eq!(send(&a, req("POST", "/refund", &form, "a=1")).0, 403);
    let seen = seen.lock().unwrap();
    let events: Vec<String> = seen.iter().map(|e| e.get("event").to_js_string()).collect();
    assert_eq!(events, ["order.refunded", "guard.denied", "csrf.refused"]);
    assert_eq!(seen[0].get("requestId").to_js_string(), "r-1");
    assert_eq!(seen[0].get("user").to_js_string(), "7");
    assert_eq!(seen[0].get("details").get("order").to_js_string(), "o-1");
    assert!(seen[0].get("at").to_js_string().ends_with('Z'));
    assert_eq!(seen[1].get("details").get("route").to_js_string(), "/admin");
    assert_eq!(seen[2].get("details").get("path").to_js_string(), "/refund");
}

/// `security.sri`: the import map before any module, `integrity` on the stylesheet and preloads; none on a page
/// without modules.
#[test]
fn sri_puts_the_import_map_first_and_integrity_on_the_build_files() {
    let manifest: fyrqo::spec::ClientManifest = serde_json::from_value(serde_json::json!({
        "islands": { "/like.tsx": "/_fyrqo/like.js" },
        "loader": "",
        "css": { "href": "/_fyrqo/app.css" },
        "integrity": { "/_fyrqo/like.js": "sha384-AAA", "/_fyrqo/app.css": "sha384-BBB" },
        "importMap": "{\"integrity\":{\"/_fyrqo/like.js\":\"sha384-AAA\"}}"
    }))
    .unwrap();
    let mut with_island = Route::new("/");
    with_island.page = Some(PageModule::new(Arc::new(|r: fyrqo::Render, _props: Value| {
        Box::pin(async move {
            let props = Value::object([("client:load", Value::from(true))]);
            r.island("/like.tsx", "Like", props, |_r| async { Ok(Value::html("<button>1</button>")) }, None).await
        })
    })));
    let mut plain = Route::new("/plain");
    plain.page = Some(PageModule::new(Arc::new(|_r: fyrqo::Render, _props: Value| {
        Box::pin(async { Ok(Value::html("<p>text</p>")) })
    })));
    let a = App::builder().manifest(manifest).route(with_island).route(plain).build().unwrap();
    let (_, _, body) = send(&a, req("GET", "/", &[HTML], ""));
    let map = "<script type=\"importmap\">{\"integrity\":{\"/_fyrqo/like.js\":\"sha384-AAA\"}}</script>";
    let at = body.find(map).expect(&body);
    assert!(at < body.find("modulepreload").unwrap(), "{body}");
    assert!(body.contains("<link rel=\"stylesheet\" href=\"/_fyrqo/app.css\" integrity=\"sha384-BBB\">"), "{body}");
    assert!(body.contains("<link rel=\"modulepreload\" href=\"/_fyrqo/like.js\" integrity=\"sha384-AAA\">"), "{body}");
    let (_, _, body) = send(&a, req("GET", "/plain", &[HTML], ""));
    assert!(!body.contains("importmap"), "{body}");
    assert!(body.contains("integrity=\"sha384-BBB\""), "{body}");
}

/// `elements`: a page registers those of its route, and one drawn without a route has a loader of its own.
#[test]
fn a_page_drawn_without_a_route_loads_its_elements() {
    let manifest: fyrqo::spec::ClientManifest = serde_json::from_value(serde_json::json!({
        "islands": { ":elements:/": "/_fyrqo/home.js", ":elements:*": "/_fyrqo/missing.js" },
        "loader": "",
    }))
    .unwrap();
    let page = |html: &'static str| {
        PageModule::new(Arc::new(move |_r: fyrqo::Render, _props: Value| {
            Box::pin(async move { Ok(Value::html(html)) })
        }))
    };
    let mut home = Route::new("/");
    home.page = Some(page("<p>home</p>"));
    let a = App::builder().manifest(manifest).route(home).not_found(page("<x-one></x-one>")).build().unwrap();
    for (path, status, script) in [("/", 200, "home"), ("/nowhere", 404, "missing")] {
        let (s, _, body) = send(&a, req("GET", path, &[HTML], ""));
        let loader = format!("<fyrqo-island data-c=\"/_fyrqo/{script}.js\" data-e=\"Elements\"");
        assert!(s == status && body.contains(&loader), "{path}: {s} {body}");
    }
}

/// `css.split` (RFC 0009): a page links the shared sheet, then its route's own (inlined or linked), with its fonts,
/// as the TS handler does (`packages/fyrqo/test/server/handler.test.ts`).
#[test]
fn css_split_links_the_shared_sheet_then_the_route_own() {
    let manifest: fyrqo::spec::ClientManifest = serde_json::from_value(serde_json::json!({
        "islands": {}, "loader": "",
        "css": { "href": "/_fyrqo/shared.css" },
        "fonts": ["/_fyrqo/a-1.woff2"],
        "routeCss": {
            "/docs": {
                "layouts": [{"href":"/_fyrqo/group.css"}, {"inline":".group{margin:0}</STYLE>"}],
                "css": { "href": "/_fyrqo/docs.css" }, "fonts": ["/_fyrqo/a-2.woff2"]
            },
            "/blog/[slug]": { "css": { "inline": ".post{margin:0}</style>" }, "fonts": [] }
        },
        "integrity": { "/_fyrqo/docs.css": "sha384-DOCS", "/_fyrqo/group.css": "sha384-GROUP" }
    }))
    .unwrap();
    let mut builder = App::builder().manifest(manifest);
    for pattern in ["/", "/docs", "/blog/[slug]"] {
        let mut r = Route::new(pattern);
        r.page = Some(page(|_| "<p>page</p>".into()));
        builder = builder.route(r);
    }
    let a = builder.build().unwrap();
    let font = |n: u8| {
        format!("<link rel=\"preload\" href=\"/_fyrqo/a-{n}.woff2\" as=\"font\" type=\"font/woff2\" crossorigin=\"\">")
    };
    let shared = "<link rel=\"stylesheet\" href=\"/_fyrqo/shared.css\">";
    let (_, _, home) = send(&a, req("GET", "/", &[HTML], ""));
    assert!(home.contains(&format!("{}{shared}<", font(1))), "{home}");
    assert!(!home.contains("docs.css") && !home.contains(".post"), "{home}");
    let (_, _, docs) = send(&a, req("GET", "/docs", &[HTML], ""));
    let own = "<link rel=\"stylesheet\" href=\"/_fyrqo/docs.css\" integrity=\"sha384-DOCS\">";
    let group = "<link rel=\"stylesheet\" href=\"/_fyrqo/group.css\" integrity=\"sha384-GROUP\">";
    let inline = "<style>.group{margin:0}<\\/style></style>";
    assert!(docs.contains(&format!("{}{}{shared}{group}{inline}{own}", font(1), font(2))), "{docs}");
    let (_, _, post) = send(&a, req("GET", "/blog/hello", &[HTML], ""));
    assert!(post.contains(&format!("{shared}<style>.post{{margin:0}}<\\/style></style>")), "{post}");
}

/// `app.beforePaint` (RFC 0014): the build's scripts in order, after the viewport and before any stylesheet, with
/// the request's nonce on the tag only.
#[test]
fn before_paint_scripts_go_first_in_every_page_with_the_nonce_on_the_tag() {
    let manifest: fyrqo::spec::ClientManifest = serde_json::from_value(serde_json::json!({
        "islands": {}, "loader": "", "css": { "href": "/_fyrqo/app.css" },
        "beforePaint": ["document.documentElement.dataset.a=\"<script x\"", "b()"]
    }))
    .unwrap();
    let options: AppOptions = serde_json::from_value(serde_json::json!({
        "headers": [{ "path": "/*", "set": { "Content-Security-Policy": "script-src 'nonce-{fyrqo}'" } }]
    }))
    .unwrap();
    let mut r = Route::new("/");
    r.page = Some(page(|_| "<p>hi</p>".into()));
    let plain = App::builder().manifest(manifest.clone()).route(r.clone()).build().unwrap();
    let (_, _, body) = send(&plain, req("GET", "/", &[HTML], ""));
    let a = body.find("<script>document.documentElement.dataset.a=\"<script x\"</script>").expect(&body);
    let b = body.find("<script>b()</script>").expect(&body);
    assert!(body.find("name=\"viewport\"").unwrap() < a && a < b, "{body}");
    assert!(b < body.find("rel=\"stylesheet\"").unwrap(), "{body}");
    let nonced = App::builder().options(options).manifest(manifest).route(r).build().unwrap();
    let (_, h, body) = send(&nonced, req("GET", "/", &[HTML], ""));
    let csp = h["content-security-policy"].to_str().unwrap().to_string();
    let n = csp.trim_start_matches("script-src 'nonce-").trim_end_matches('\'');
    assert!(
        body.contains(&format!("<script nonce=\"{n}\">document.documentElement.dataset.a=\"<script x\"</script>")),
        "{body}"
    );
}

static KV: std::sync::LazyLock<Arc<dyn fyrqo::data::KvStore>> =
    std::sync::LazyLock::new(|| Arc::new(fyrqo::data::MemoryKv::default()));

#[test]
fn a_kv_session_keeps_only_its_id_in_the_cookie_and_ends_when_its_key_is_gone() {
    let session: fyrqo::spec::SessionOptions = serde_json::from_value(serde_json::json!({ "store": "kv" })).unwrap();
    let app = app_with_session(session);
    let keys = platform(&[("SESSION_SECRET", "k-0123456789abcdef-0123456789abcdef")]);
    let login = |app: &App| {
        let (_, headers, _) =
            send_on(app, req("POST", "/login", &[("content-type", "application/json")], "{}"), keys.clone());
        headers
            .get_all("set-cookie")
            .iter()
            .map(|v| v.to_str().unwrap().to_string())
            .find(|c| c.starts_with("__Host-fyrqo-session="))
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string()
    };
    let me = |cookie: &str| send_on(&app, req("GET", "/me", &[("cookie", cookie)], ""), keys.clone());
    let cookie = login(&app);
    let (status, _, body) = me(&cookie);
    assert_eq!((status, body.as_str()), (200, "{\"user\":\"ada\"}"));
    // The cookie opens to the id and no data; the data is in the store under that id.
    let sealed = fyrqo::router::decode_uri_component(cookie.split_once('=').unwrap().1).unwrap();
    let opened =
        fyrqo::session::open(&sealed, &["k-0123456789abcdef-0123456789abcdef".to_string()], "__Host-fyrqo-session")
            .unwrap();
    let payload: serde_json::Value = serde_json::from_str(&opened).unwrap();
    assert_eq!(payload["d"], serde_json::json!({}));
    assert_eq!(payload["s"], 1);
    let key = format!("{}{}", fyrqo::defaults::SESSION_KV_PREFIX, payload["i"].as_str().unwrap());
    assert_eq!(block_on(KV.get(&key)).unwrap().get("user").to_js_string(), "ada");
    // Deleting the key ends it: the guard refuses.
    block_on(KV.delete(&key)).unwrap();
    assert_eq!(me(&cookie).0, 403);
    // Signing out deletes the key.
    let cookie = login(&app);
    let opened = fyrqo::session::open(
        &fyrqo::router::decode_uri_component(cookie.split_once('=').unwrap().1).unwrap(),
        &["k-0123456789abcdef-0123456789abcdef".to_string()],
        "__Host-fyrqo-session",
    )
    .unwrap();
    let id = serde_json::from_str::<serde_json::Value>(&opened).unwrap()["i"].as_str().unwrap().to_string();
    send_on(
        &app,
        req("POST", "/logout", &[("cookie", &cookie), ("content-type", "application/json")], "{}"),
        keys.clone(),
    );
    let key = format!("{}{id}", fyrqo::defaults::SESSION_KV_PREFIX);
    assert!(matches!(block_on(KV.get(&key)).unwrap(), Value::Null | Value::Undefined));
}

/// A platform that keeps the work handed to `wait_until`, for a test to run after the answer.
#[derive(Default)]
struct KeepsTasks {
    tasks: std::sync::Mutex<Vec<fyrqo::BoxFuture<'static, ()>>>,
}

impl Platform for KeepsTasks {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: fyrqo::BoxFuture<'static, ()>) {
        self.tasks.lock().unwrap().push(task);
    }
    fn now_ms(&self) -> f64 {
        real_now_ms()
    }
    fn sleep(&self, _ms: u64) -> fyrqo::BoxFuture<'static, ()> {
        Box::pin(std::future::pending())
    }
}

#[test]
fn defer_max_tasks_sets_the_bound_with_0_a_response_waits_for_its_own_deferred_work() {
    use fyrqo::app::handler_fn;
    let seen = Arc::new(std::sync::Mutex::new(Vec::<&str>::new()));
    let handler_seen = seen.clone();
    let mut route = Route::new("/x");
    let mut endpoint = fyrqo::EndpointModule::default();
    endpoint.handlers.insert(
        "GET".to_string(),
        handler_fn(move |ctx: Arc<fyrqo::Ctx>| {
            let seen = handler_seen.clone();
            async move {
                let task = seen.clone();
                ctx.defer(Box::pin(async move {
                    task.lock().unwrap().push("deferred");
                    Ok(Value::Undefined)
                }))
                .await;
                seen.lock().unwrap().push("answered");
                Ok(Response::new(Body::from("ok")))
            }
        }),
    );
    route.endpoint = Some(endpoint);
    let options = AppOptions { defer_max_tasks: Some(0), ..AppOptions::default() };
    let app = App::builder().route(route).options(options).build().unwrap();
    let keeps = Arc::new(KeepsTasks::default());
    let res: Response = block_on(app.fetch(req("GET", "/x", &[], ""), keeps.clone()));
    assert_eq!(res.status(), 200);
    // Past the bound the task ran before the answer, and nothing was handed to the host.
    assert_eq!(*seen.lock().unwrap(), ["deferred", "answered"]);
    assert!(keeps.tasks.lock().unwrap().is_empty());
}

#[test]
fn before_and_after_hooks_run_around_a_route_and_deferred_work_after_the_answer() {
    use fyrqo::app::{AfterFn, Before, BeforeFn, after_fn, background_after, before_fn, handler_fn};
    let seen = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let before = |name: &'static str| -> BeforeFn {
        let seen = seen.clone();
        before_fn(move |ctx: Arc<fyrqo::Ctx>| {
            seen.lock().unwrap().push(format!("before {name}"));
            // `?stop=<name>`: that hook answers itself.
            let stop = ctx.query("stop") == Some(name.to_string());
            async move {
                if stop {
                    return Ok(Before::Answer(Response::new(Body::from(format!("stopped by {name}")))));
                }
                Ok(Before::Next(Value::object([("locals", Value::object([(name, Value::Bool(true))]))])))
            }
        })
    };
    let after = |name: &'static str| -> AfterFn {
        let seen = seen.clone();
        after_fn(move |_ctx: Arc<fyrqo::Ctx>, mut r: Response| {
            seen.lock().unwrap().push(format!("after {name}"));
            r.headers_mut().append("x-after", name.parse().unwrap());
            async move { Ok(r) }
        })
    };
    let mut route = Route::new("/x");
    let mut endpoint = fyrqo::EndpointModule::default();
    let handler_seen = seen.clone();
    endpoint.handlers.insert(
        "GET".to_string(),
        handler_fn(move |ctx: Arc<fyrqo::Ctx>| {
            handler_seen.lock().unwrap().push("handler".to_string());
            let audit = handler_seen.clone();
            async move {
                ctx.defer(Box::pin(async move {
                    audit.lock().unwrap().push("deferred".to_string());
                    Ok(Value::Undefined)
                }))
                .await;
                ctx.defer(Box::pin(async { Err(fyrqo::other("lost")) })).await;
                let locals = ctx.locals.lock().unwrap().keys().cloned().collect::<Vec<_>>().join(",");
                Ok(Response::new(Body::from(locals)))
            }
        }),
    );
    endpoint.before = vec![before("route")];
    endpoint.after = vec![after("route")];
    route.endpoint = Some(endpoint);
    route.layouts = vec![Arc::new(LayoutModule {
        render: render(|_| String::new()),
        load: None,
        head: None,
        guard: None,
        before: vec![before("layout")],
        after: vec![after("layout"), background_after(after("background"))],
    })];
    let errors = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let reported = errors.clone();
    let app = App::builder()
        .route(route)
        .before(before("global"))
        .after(after("global"))
        .on_error(Arc::new(move |v: Value| {
            reported.lock().unwrap().push(format!(
                "{} {}",
                v.get("where").to_js_string(),
                v.get("error").get("message").to_js_string()
            ));
            Box::pin(async { Ok(Value::Undefined) })
        }))
        .build()
        .unwrap();
    let keeps = Arc::new(KeepsTasks::default());
    let res: Response = block_on(app.fetch(req("GET", "/x", &[], ""), keeps.clone()));
    let x_after: Vec<_> = res.headers().get_all("x-after").iter().map(|v| v.to_str().unwrap().to_string()).collect();
    assert_eq!(x_after, ["route", "layout", "global"]);
    let body = block_on(async { String::from_utf8(res.into_body().bytes(None).await.unwrap().to_vec()).unwrap() });
    assert_eq!(body, "global,layout,route");
    // Nothing deferred has run before the answer; the background hook saw the response before `layout` and `global`.
    assert_eq!(
        *seen.lock().unwrap(),
        ["before global", "before layout", "before route", "handler", "after route", "after layout", "after global"]
    );
    let tasks: Vec<_> = keeps.tasks.lock().unwrap().drain(..).collect();
    for t in tasks {
        block_on(t);
    }
    // The failed task's report is itself handed to the platform.
    let reports: Vec<_> = keeps.tasks.lock().unwrap().drain(..).collect();
    for t in reports {
        block_on(t);
    }
    {
        let seen = seen.lock().unwrap();
        assert!(seen.contains(&"deferred".to_string()) && seen.contains(&"after background".to_string()));
        assert_eq!(*errors.lock().unwrap(), ["background lost"]);
    }
    // A `before` that answers: the hooks after it and the handler don't run; every `after` still does.
    seen.lock().unwrap().clear();
    let res: Response = block_on(app.fetch(req("GET", "/x?stop=layout", &[], ""), keeps.clone()));
    assert_eq!(res.headers().get_all("x-after").iter().count(), 3);
    let body = block_on(async { String::from_utf8(res.into_body().bytes(None).await.unwrap().to_vec()).unwrap() });
    assert_eq!(body, "stopped by layout");
    assert_eq!(
        *seen.lock().unwrap(),
        ["before global", "before layout", "after route", "after layout", "after global"]
    );
}

struct LanguageHost {
    country: &'static str,
    allow: bool,
}

impl Platform for LanguageHost {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: fyrqo::BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        real_now_ms()
    }
    fn sleep(&self, _ms: u64) -> fyrqo::BoxFuture<'static, ()> {
        Box::pin(futures_util::future::pending())
    }
    fn country(&self) -> Option<String> {
        Some(self.country.to_string())
    }
    fn allow_locale_cookie(&self) -> bool {
        self.allow
    }
}

#[test]
fn locale_country_cookie_on_document_visits_only() {
    use fyrqo::spec::I18nOptionsDetectItem::{Cookie, Country, Url};
    let mut options = translated_options();
    let o = options.i18n.as_mut().unwrap();
    o.neutral_paths = Some(vec!["/".into(), "/about".into()]);
    o.persist_country = Some(true);
    o.detect = vec![Url, Cookie, Country];
    o.countries = Some([("ES".into(), "es".into()), ("US".into(), "en".into())].into_iter().collect());
    let a = translated_with(options);
    let visit = |method: &str, path: &str, country: &'static str, allow: bool, h: &[(&str, &str)]| {
        send_on(&a, req(method, path, h, ""), Arc::new(LanguageHost { country, allow }))
    };
    let (status, h, _) = visit("GET", "/about?ref=test", "ES", true, &[HTML]);
    assert_eq!(status, 302);
    assert_eq!(h["location"], "/es/about?ref=test");
    assert_eq!(h["set-cookie"], "fyrqo-locale=es; Path=/; Max-Age=60; SameSite=Lax");
    assert_eq!(h["cache-control"], "private, no-store");
    let (status, h, _) = visit("GET", "/about", "US", true, &[HTML, ("cookie", "fyrqo-locale=unknown")]);
    assert_eq!(status, 200);
    assert_eq!(h["set-cookie"], "fyrqo-locale=en; Path=/; Max-Age=60; SameSite=Lax");
    assert_eq!(h["vary"], "*");
    let (status, h, _) = visit("GET", "/", "US", true, &[HTML, ("cookie", "fyrqo-locale=es")]);
    assert_eq!(status, 302);
    assert_eq!(h["location"], "/es");
    assert!(!h.contains_key("set-cookie"));
    for (_, headers, _) in [
        visit("GET", "/", "ES", true, &[HTML, ("cookie", "fyrqo-locale=en")]),
        visit("GET", "/es/about", "US", true, &[HTML]),
        visit("GET", "/", "ES", false, &[HTML]),
        visit("GET", "/", "ZZ", true, &[HTML, ("cf-ipcountry", "ES")]),
        visit("GET", "/", "ES", true, &[HTML, ("purpose", "prefetch")]),
        visit("GET", "/", "ES", true, &[HTML, ("sec-purpose", "prefetch;prerender")]),
        visit("GET", "/", "ES", true, &[HTML, ("sec-fetch-dest", "empty")]),
        visit("GET", "/", "ES", true, &[("accept", "text/html;q=0, application/json")]),
        visit("GET", "/", "ES", true, &[HTML, ("user-agent", "SearchBot")]),
        visit("HEAD", "/", "ES", true, &[HTML]),
        visit("GET", "/missing", "US", true, &[HTML]),
        visit("GET", "/api/where", "ES", true, &[]),
    ] {
        assert!(!headers.contains_key("set-cookie"));
    }
}

/// What is sent is answered where it was sent, in the language of that address, as
/// `packages/fyrqo/test/server/i18n.test.ts` checks on the TS runtime.
#[test]
fn what_is_sent_stays_at_its_address_and_in_its_language() {
    use fyrqo::spec::{I18nOptionsDetectItem as Detect, I18nRouting};
    let sent = Arc::new(std::sync::Mutex::new(Vec::new()));
    let site = |change: fn(&mut fyrqo::spec::I18nOptions)| {
        let mut options = translated_options();
        change(options.i18n.as_mut().unwrap());
        let mut b = App::builder().options(options);
        for path in ["/", "/contact"] {
            let mut contact = Route::new(path);
            contact.page = Some(page(|props| format!("<p>{}</p>", props.get("form").to_js_string())));
            let sent = sent.clone();
            b = b.route(contact).action(path, move |ctx| {
                let away = ctx.query("away").is_some();
                sent.lock().unwrap().push(ctx.locale.clone());
                async move { if away { Err(fyrqo::redirect("/about", 303)) } else { Ok("thanks") } }
            });
        }
        b.build().unwrap()
    };
    // Status, `Location`, the page's language, and the languages the action ran in.
    let post = |a: &App, path: &str, headers: &[(&str, &str)], p: Arc<dyn Platform>| {
        sent.lock().unwrap().clear();
        let form = ("content-type", "application/x-www-form-urlencoded");
        let (status, h, body) = send_on(a, req("POST", path, &[&[HTML, form], headers].concat(), "x=1"), p);
        let lang = body.split("<html lang=\"").nth(1).map(|rest| rest[..2].to_string());
        assert_eq!(body.contains("<p>thanks</p>"), status == 200, "{path}: {body}");
        (status, h.get("location").map(|l| l.to_str().unwrap().to_string()), lang, sent.lock().unwrap().clone())
    };
    let answered = |lang: &str| (200, None, Some(lang.to_string()), vec![lang.to_string()]);
    let spanish: &[(&str, &str)] = &[("accept-language", "es-ES,es;q=0.9")];
    let here = || platform(&[]);

    let a = site(|o| o.neutral_paths = Some(vec!["/".into(), "/contact".into()]));
    for path in ["/", "/contact", "/en", "/en/contact"] {
        for reader in [spanish, &[("cookie", "fyrqo-locale=es")]] {
            assert_eq!(post(&a, path, reader, here()), answered("en"), "{path}");
        }
    }
    assert_eq!(post(&a, "/es/contact", &[("accept-language", "en")], here()), answered("es"));
    // The same address asked for by the same reader is still negotiated.
    let (status, h, _) = send(&a, req("GET", "/", &[HTML, spanish[0]], ""));
    assert_eq!((status, h["location"].to_str().unwrap()), (302, "/es"));
    // A redirect of the action stays in that language.
    let to = |path: &str| post(&a, path, spanish, here()).1.unwrap();
    assert_eq!([to("/?away"), to("/es?away")], ["/about", "/es/about"]);
    // An address that names no language is answered in the reader's.
    for change in [
        (|o| o.routing = I18nRouting::Prefix) as fn(&mut fyrqo::spec::I18nOptions),
        |o| o.routing = I18nRouting::Query,
        |o| o.routing = I18nRouting::None,
    ] {
        assert_eq!(post(&site(change), "/contact", spanish, here()), answered("es"));
    }
    // A trusted country does not move it either.
    let a = site(|o| {
        o.detect = vec![Detect::Url, Detect::Cookie, Detect::Country];
        o.countries = Some([("ES".to_string(), "es".to_string())].into_iter().collect());
        o.persist_country = Some(true);
    });
    assert_eq!(post(&a, "/", &[], Arc::new(LanguageHost { country: "ES", allow: true })), answered("en"));
}

/// `trailingSlash: 'always'`: the `url` of a `head` has its slash, and nothing else that the page is given, as
/// `packages/fyrqo/test/server/http.test.ts` checks on the TS runtime.
#[test]
fn a_head_is_given_the_address_of_the_page_and_not_of_a_redirect_to_it() {
    use fyrqo::spec::TrailingSlash;
    let title = |path: &str, slash: TrailingSlash| {
        let mut route = Route::new("/about");
        let mut about = page(|v| esc(&v.get("url").get("pathname")));
        about.head = Some(fyrqo::app::head_fn(|v| {
            let said = format!("{} {}", esc(&v.get("url").get("href")), esc(&v.get("path")));
            Ok(Value::object([("title", Value::str(&said))]))
        }));
        route.page = Some(about);
        let options = AppOptions { trailing_slash: Some(slash), ..AppOptions::default() };
        let a = App::builder().options(options).route(route).build().unwrap();
        let (_, _, body) = send(&a, req("GET", path, &[HTML], ""));
        assert!(body.contains("/about</body>") || body.contains("/about<"), "{body}");
        let (_, rest) = body.split_once("<title>").unwrap();
        rest.split_once("</title>").unwrap().0.to_string()
    };
    assert_eq!(title("/about/?a=1", TrailingSlash::Always), "http://site.test/about/?a=1 /about");
    assert_eq!(title("/about", TrailingSlash::Never), "http://site.test/about /about");
    assert_eq!(title("/about/", TrailingSlash::Ignore), "http://site.test/about /about");
}

/// A prerendered page whose languages share its address says which page it is, to the script that opens the file in
/// the reader's, as `packages/fyrqo/test/server/i18n.test.ts` checks on the TS runtime.
#[test]
fn a_prerendered_page_with_one_address_names_it_for_its_script() {
    use fyrqo::spec::{I18nRouting, TrailingSlash};
    let html = |path: &str, slash: Option<TrailingSlash>| {
        let mut options = translated_options();
        options.trailing_slash = slash;
        let i18n = options.i18n.as_mut().unwrap();
        i18n.routing = I18nRouting::None;
        i18n.script = Some("OPEN_LOCALE()".into());
        let mut about = Route::new("/about");
        about.page = Some(page(|_| "about".into()));
        let missing = page(|_| "missing".into());
        let a = App::builder().route(about).not_found(missing).options(options).build().unwrap();
        let mut asked = req("GET", path, &[HTML], "");
        asked.extensions_mut().insert(fyrqo::ctx::Prerender);
        send(&a, asked).2
    };
    let about = html("/about?x=1", None);
    let start = "<html lang=\"en\" dir=\"ltr\" data-fyrqo-page=\"/about\" data-text-size=\"normal\">";
    assert!(about.contains(start), "{about}");
    assert!(about.contains("<script>SET()</script><script>OPEN_LOCALE()</script>"), "{about}");
    // The address as the app writes it.
    let about = html("/about/", Some(TrailingSlash::Always));
    assert!(about.contains(" data-fyrqo-page=\"/about/\""), "{about}");
    // An address without a page has no files to choose from.
    let missing = html("/nope", None);
    assert!(missing.contains("missing</body>") && missing.contains("SET()"), "{missing}");
    assert!(!missing.contains("OPEN_LOCALE") && !missing.contains("data-fyrqo-page"), "{missing}");
}
