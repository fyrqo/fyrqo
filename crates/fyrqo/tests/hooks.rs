//! RFC 0019 §6 on the Rust runtime: `ctx.route.id`, hooks on channel connections, and `#[fyrqo::before]` /
//! `#[fyrqo::after]` hooks of a crate. The TS runtime's are in `packages/fyrqo/test/server/hooks.test.ts`.

use futures_executor::block_on;
use fyrqo::app::{Before, before_fn, handler_fn, load_fn};
use fyrqo::realtime::Channel;
use fyrqo::{App, Body, Request, Response, Route, TestPlatform, Value};
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

fn req(uri: &str, headers: &[(&str, &str)]) -> Request {
    let mut b = fyrqo::http::Request::builder().method("GET").uri(format!("http://site.test{uri}"));
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::Empty).unwrap()
}

fn text(r: Response) -> String {
    block_on(async { String::from_utf8(r.into_body().bytes(None).await.unwrap().to_vec()).unwrap() })
}

fn fetch(app: &App, request: Request) -> Response {
    block_on(app.fetch(request, Arc::new(TestPlatform::default())))
}

#[test]
fn ctx_route_id_is_the_routes_id_in_hooks_and_handlers_and_null_where_none_matched() {
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let mut route = Route::new("/posts/[slug]");
    route.id = "(app)/posts/[slug]".to_string();
    let mut endpoint = fyrqo::EndpointModule::default();
    endpoint.handlers.insert(
        "GET".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            Ok(fyrqo::json(&json!({ "id": ctx.route_id(), "route": ctx.to_value().get("route").to_json_value() })))
        }),
    );
    route.endpoint = Some(endpoint);
    let global = seen.clone();
    let app = App::builder()
        .route(route)
        .before(before_fn(move |ctx: Arc<fyrqo::Ctx>| {
            global.lock().unwrap().push(format!("{:?}", ctx.route_id()));
            async { Ok(Before::Next(Value::Undefined)) }
        }))
        .build()
        .unwrap();
    let body: serde_json::Value = serde_json::from_str(&text(fetch(&app, req("/posts/hello", &[])))).unwrap();
    assert_eq!(body, json!({ "id": "/posts/[slug]", "route": { "id": "/posts/[slug]" } }));
    assert_eq!(*seen.lock().unwrap(), ["Some(\"/posts/[slug]\")"]);
    // No route matched: no hook runs.
    assert_eq!(fetch(&app, req("/nope", &[])).status(), 404);
    assert_eq!(seen.lock().unwrap().len(), 1);
    assert_eq!(fyrqo::Ctx::detached().route_value().to_json_value(), json!({ "id": null }));
}

/// What `handle` and then the global `before` read as `ctx.route.id` for a request, in an app with an endpoint of a
/// version, a page, a channel and a built-in page.
fn ids_seen(options: serde_json::Value) -> impl Fn(&str, &[(&str, &str)]) -> Vec<Option<String>> {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let mut users = Route::new("/v1/admin/users");
    let mut endpoint = fyrqo::EndpointModule::default();
    endpoint.handlers.insert("GET".to_string(), handler_fn(|_| async { Ok(fyrqo::json(&true)) }));
    users.endpoint = Some(endpoint);
    let mut post = Route::new("/blog/[slug]");
    post.page = Some(empty_page());
    let (first, then) = (seen.clone(), seen.clone());
    let id = |ctx: &fyrqo::Ctx| ctx.route_id().map(str::to_string);
    let app = App::builder()
        .options(serde_json::from_value(options).unwrap())
        .route(users)
        .route(post)
        .channel(Channel::new("chat"))
        .hooks(Arc::new(move |ctx, next| {
            first.lock().unwrap().push(id(&ctx));
            Box::pin(async move { Ok(next.resolve(ctx).await) })
        }))
        .before(before_fn(move |ctx: Arc<fyrqo::Ctx>| {
            then.lock().unwrap().push(id(&ctx));
            async { Ok(Before::Next(Value::Undefined)) }
        }))
        .build()
        .unwrap();
    move |path, headers| {
        seen.lock().unwrap().clear();
        drop(fetch(&app, req(path, headers)));
        seen.lock().unwrap().clone()
    }
}

const VERSIONS: &str = r#"{ "header": "Api-Version", "prefix": "", "segment": "v{version}", "default": "1" }"#;

#[test]
fn ctx_route_id_in_handle_is_the_route_that_answers_of_a_version_however_it_is_named() {
    let version: serde_json::Value = serde_json::from_str(VERSIONS).unwrap();
    let ids = ids_seen(json!({ "api": { "version": version } }));
    let both = |id: &str| vec![Some(id.to_string()); 2];
    assert_eq!(ids("/v1/admin/users", &[]), both("/v1/admin/users"));
    assert_eq!(ids("/admin/users", &[("api-version", "1")]), both("/v1/admin/users"));
    assert_eq!(ids("/admin/users", &[]), both("/v1/admin/users"));
    assert_eq!(ids("/blog/a", &[]), both("/blog/[slug]"));
    assert_eq!(ids("/_fyrqo/ch/chat", &[("accept", "text/event-stream")]), both("/_fyrqo/ch/chat"));
}

#[test]
fn ctx_route_id_in_handle_is_null_where_no_route_answers() {
    let version: serde_json::Value = serde_json::from_str(VERSIONS).unwrap();
    let ids = ids_seen(json!({
        "api": { "version": version },
        "routes": { "exclude": [{ "path": "/v1/admin" }] },
        "builtins": [{ "path": "/docs/api", "type": "text/html", "body": "docs" }]
    }));
    for path in ["/nope", "/blog/%E0", "/v1/admin/users", "/admin/users", "/docs/api"] {
        assert_eq!(ids(path, &[]), [None], "{path}");
    }
    assert_eq!(ids("/blog/a", &[]).len(), 2);
}

#[test]
fn what_handle_resolves_gets_its_own_route_each_time() {
    let mut route = Route::new("/posts/[slug]");
    let mut endpoint = fyrqo::EndpointModule::default();
    let slug = |ctx: Arc<fyrqo::Ctx>| async move { Ok(fyrqo::json(&json!(ctx.param("slug")))) };
    endpoint.handlers.insert("GET".to_string(), handler_fn(slug));
    route.endpoint = Some(endpoint);
    let app = App::builder()
        .route(route)
        .hooks(Arc::new(|ctx, next| {
            Box::pin(async move {
                let (parts, ()) = req("/posts/other", &[]).map(|_| ()).into_parts();
                let url = fyrqo::Url::parse("http://site.test/posts/other").unwrap();
                let other = Arc::new(fyrqo::Ctx::new(parts, url, Body::Empty, ctx.platform.clone()));
                let mut answers = Vec::new();
                for ctx in [ctx.clone(), ctx, other] {
                    let body = next.resolve(ctx).await.into_body().bytes(None).await.unwrap();
                    answers.push(String::from_utf8(body.to_vec()).unwrap());
                }
                Ok(fyrqo::json(&json!(answers)))
            })
        }))
        .build()
        .unwrap();
    assert_eq!(text(fetch(&app, req("/posts/one", &[]))), r#"["\"one\"","\"one\"","\"other\""]"#);
}

/// A page that renders nothing.
fn empty_page() -> fyrqo::PageModule {
    fyrqo::PageModule::new(Arc::new(|_, _| Box::pin(async { Ok(Value::html("")) })))
}

/// `handle` goes on after `resolve` with the request as the route left it, and an answer in place of the route's has the
/// headers and the cookies the route set (`packages/fyrqo/test/server/request-ends.test.ts`).
#[test]
fn handle_goes_on_after_resolve_with_what_the_route_set() {
    let sets = |ctx: &fyrqo::Ctx| {
        ctx.set_header("x-route", "1");
        ctx.set_cookie("seen", "1", &Value::Undefined);
    };
    let mut endpoint = Route::new("/endpoint");
    let mut module = fyrqo::EndpointModule::default();
    module.handlers.insert(
        "GET".to_string(),
        handler_fn(move |ctx: Arc<fyrqo::Ctx>| async move {
            sets(&ctx);
            Ok(fyrqo::json(&true))
        }),
    );
    endpoint.endpoint = Some(module);
    let mut page = Route::new("/page");
    let mut module = empty_page();
    module.load = Some(load_fn(move |ctx: Arc<fyrqo::Ctx>| async move {
        sets(&ctx);
        Ok(Value::Undefined)
    }));
    page.page = Some(module);
    let app = App::builder()
        .route(endpoint)
        .route(page)
        .before(before_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            ctx.set_local("user", Value::str("ada"));
            Ok(Before::Next(Value::Undefined))
        }))
        .hooks(Arc::new(|ctx, next| {
            Box::pin(async move {
                let answer = next.resolve(ctx.clone()).await;
                match ctx.query("late").as_deref() {
                    Some("user") => Ok(fyrqo::response::text(ctx.local("user").to_js_string(), 200)),
                    Some("moved") => Err(fyrqo::redirect("/elsewhere", 303)),
                    Some(_) => Err(fyrqo::error(403, "Too late")),
                    None => Ok(answer),
                }
            })
        }))
        .build()
        .unwrap();
    for path in ["/endpoint", "/page"] {
        assert_eq!(text(fetch(&app, req(&format!("{path}?late=user"), &[]))), "ada", "{path}");
        for (late, status) in [("", 200), ("?late=moved", 303), ("?late=refused", 403)] {
            let answer = fetch(&app, req(&format!("{path}{late}"), &[("accept", "text/html")]));
            assert_eq!(answer.status(), status, "{path}{late}");
            let of =
                |name: &str| answer.headers().get_all(name).iter().map(|v| v.to_str().unwrap()).collect::<Vec<_>>();
            assert_eq!(of("x-route"), ["1"], "{path}{late}");
            assert_eq!(of("set-cookie"), ["seen=1; Path=/; Secure; HttpOnly; SameSite=Lax"], "{path}{late}");
        }
        // Not the page's: it says that the cookie is for this visitor.
        let refused = fetch(&app, req(&format!("{path}?late=refused"), &[]));
        assert_eq!(refused.headers()["cache-control"], "private", "{path}");
    }
}

/// `handle` runs before the route is asked anything, so its error page is that of no route: without the route's style
/// sheet, and without a layout that keeps something (`packages/fyrqo/test/server/error-page-access.test.ts`).
#[test]
fn the_error_page_of_an_error_thrown_in_handle_has_no_route() {
    let loads = Arc::new(AtomicUsize::new(0));
    let loaded = loads.clone();
    let layout = fyrqo::app::LayoutModule {
        render: Arc::new(|_, props: Value| Box::pin(async move { Ok(props.get("children")) })),
        load: Some(Arc::new(move |_| {
            loaded.fetch_add(1, Ordering::Relaxed);
            Box::pin(async { Ok(Value::Null) })
        })),
        head: None,
        guard: None,
        before: Vec::new(),
        after: Vec::new(),
    };
    let page = fyrqo::PageModule::new(Arc::new(|_, _| Box::pin(async { Ok(Value::html("<p>Closed</p>")) })));
    let error = fyrqo::app::Boundary { page, layouts: vec![Arc::new(layout)] };
    let manifest = json!({
        "islands": {}, "loader": "", "css": { "inline": ".all{margin:0}" },
        "routeCss": { "/blog/[slug]": { "css": { "inline": ".post{margin:0}" }, "fonts": [] } }
    });
    let mut post = Route::new("/blog/[slug]");
    post.page = Some(empty_page());
    let app = App::builder()
        .manifest(serde_json::from_value(manifest).unwrap())
        .route(post)
        .fallback(fyrqo::app::Fallback { pattern: "/".into(), error: Some(Arc::new(error)), not_found: None })
        .hooks(Arc::new(|ctx, next| {
            Box::pin(async move {
                if ctx.query("closed").is_some() {
                    return Err(fyrqo::error(403, "Not you"));
                }
                Ok(next.resolve(ctx).await)
            })
        }))
        .build()
        .unwrap();
    let html = [("accept", "text/html")];
    assert!(text(fetch(&app, req("/blog/a", &html))).contains(".post{"));
    let closed = fetch(&app, req("/blog/a?closed", &html));
    assert_eq!(closed.status(), 403);
    let shown = text(closed);
    assert!(shown.contains("<p>Closed</p>") && shown.contains(".all{") && !shown.contains(".post{"), "{shown}");
    assert_eq!(loads.load(Ordering::Relaxed), 0);
}

/// The app of the channel tests: the global `before` and the channel's own, with what they saw.
fn channel_app(seen: &Arc<Mutex<Vec<String>>>) -> App {
    let (global, own, joined) = (seen.clone(), seen.clone(), seen.clone());
    let channel = Channel::new("chat")
        .before(before_fn(move |ctx: Arc<fyrqo::Ctx>| {
            own.lock().unwrap().push(format!("channel {}", ctx.local("user").to_js_string()));
            let banned = ctx.query("banned").is_some();
            async move {
                if banned {
                    return Err(fyrqo::error(403, "Banned"));
                }
                Ok(Before::Next(Value::object([("locals", Value::object([("room", Value::str("lobby"))]))])))
            }
        }))
        .handler(
            "join",
            fyrqo::realtime::handler_fn(move |conn: fyrqo::realtime::Conn, _v: Value| {
                joined.lock().unwrap().push(format!("join {}", conn.locals().to_json().unwrap_or_default()));
                async { Ok(Value::Undefined) }
            }),
        );
    App::builder()
        .before(before_fn(move |ctx: Arc<fyrqo::Ctx>| {
            global.lock().unwrap().push(format!("global {} {}", ctx.route_id().unwrap_or("-"), ctx.method));
            let anon = ctx.query("anon").is_some();
            async move {
                if anon {
                    return Ok(Before::Answer(fyrqo::response::text("Sign in", 401)));
                }
                Ok(Before::Next(Value::object([("locals", Value::object([("user", Value::str("ada"))]))])))
            }
        }))
        .channel(channel)
        .build()
        .unwrap()
}

#[test]
fn a_channel_connection_runs_the_global_hooks_then_the_channels_and_they_may_refuse_it() {
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let app = channel_app(&seen);
    let sse = [("accept", "text/event-stream")];
    let open = fetch(&app, req("/_fyrqo/ch/chat", &sse));
    assert_eq!(open.headers().get("content-type").unwrap(), "text/event-stream");
    drop(open);
    assert_eq!(
        *seen.lock().unwrap(),
        ["global /_fyrqo/ch/chat GET", "channel ada", r#"join {"user":"ada","room":"lobby"}"#]
    );
    seen.lock().unwrap().clear();
    let anon = fetch(&app, req("/_fyrqo/ch/chat?anon", &sse));
    assert_eq!(anon.status(), 401);
    assert_eq!(text(anon), "Sign in");
    let banned = fetch(&app, req("/_fyrqo/ch/chat?banned", &sse));
    assert_eq!(banned.status(), 403);
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&text(banned)).unwrap(),
        json!({
            "type": "about:blank", "title": "Forbidden", "status": 403, "detail": "Banned", "message": "Banned"
        })
    );
    assert_eq!(*seen.lock().unwrap(), ["global /_fyrqo/ch/chat GET", "global /_fyrqo/ch/chat GET", "channel ada"]);
}

/// A header and a cookie a `before` hook sets go out with the answer it gives itself, as they do with the handler's: a
/// 401 needs its `WWW-Authenticate`.
#[test]
fn what_a_before_hook_set_goes_out_with_its_own_answer() {
    let mut endpoint = Route::new("/endpoint");
    let mut module = fyrqo::EndpointModule::default();
    module.handlers.insert("GET".to_string(), handler_fn(|_| async { Ok(fyrqo::response::text("Hello", 200)) }));
    endpoint.endpoint = Some(module);
    let mut page = Route::new("/page");
    page.page = Some(fyrqo::PageModule::new(Arc::new(|_r, _props| Box::pin(async { Ok(Value::html("Hello")) }))));
    let app = App::builder()
        .route(endpoint)
        .route(page)
        .before(before_fn(|ctx: Arc<fyrqo::Ctx>| {
            ctx.set_header("www-authenticate", "Bearer");
            ctx.set_header("x-from", "the hook");
            ctx.set_cookie("seen", "1", &Value::Undefined);
            let signed_in = ctx.header("authorization").is_some();
            async move {
                if signed_in {
                    return Ok(Before::Next(Value::Undefined));
                }
                let mut answer = fyrqo::response::text("Sign in", 401);
                answer.headers_mut().insert("x-from", fyrqo::http::HeaderValue::from_static("the answer"));
                Ok(Before::Answer(answer))
            }
        }))
        .build()
        .unwrap();
    for path in ["/endpoint", "/page"] {
        // The hook's answer, then the route's. What an answer sets itself wins.
        for (token, status, from) in [(&[][..], 401, "the answer"), (&[("authorization", "t")], 200, "the hook")] {
            let answer = fetch(&app, req(path, token));
            let all = |name: &str| {
                answer.headers().get_all(name).iter().map(|v| v.to_str().unwrap().to_string()).collect::<Vec<_>>()
            };
            assert_eq!(answer.status(), status, "{path}");
            assert_eq!(all("www-authenticate"), ["Bearer"], "{path} {status}");
            assert_eq!(all("x-from"), [from], "{path} {status}");
            assert_eq!(all("set-cookie").len(), 1, "{path} {status}");
            assert!(all("set-cookie")[0].starts_with("seen=1;"), "{path} {status}");
        }
    }
}

/// A crate's hooks: the Rust runtime calls them as they are; the TS runtime through the JSON wrapper.
#[fyrqo::before]
pub async fn tenant(ctx: Arc<fyrqo::Ctx>) -> fyrqo::Result<Before> {
    if ctx.header("x-tenant").is_none() {
        ctx.set_header("x-why", "no tenant");
        return Ok(Before::Answer(fyrqo::response::text("Which tenant?", 400)));
    }
    let tenant = Value::str(ctx.header("x-tenant").unwrap_or_default());
    let seen = Value::object([
        ("tenant", tenant),
        ("route", ctx.route_value().get("id")),
        ("path", Value::str(ctx.path())),
        ("user", ctx.local("user")),
        ("slug", Value::from(ctx.param("slug").map(str::to_string))),
    ]);
    Ok(Before::Next(Value::object([("locals", seen)])))
}

#[fyrqo::after]
pub async fn stamp(_ctx: Arc<fyrqo::Ctx>, mut response: Response) -> fyrqo::Result<Response> {
    response.headers_mut().insert("x-stamped", fyrqo::http::HeaderValue::from_static("rust"));
    if response.status() == 500 {
        return Ok(fyrqo::response::text("replaced", 503));
    }
    Ok(response)
}

#[test]
fn crate_hooks_take_the_context_as_json_from_the_ts_runtime() {
    let ctx = json!({
        "method": "GET",
        "url": "http://site.test/es/posts/a?x=1",
        "path": "/posts/a",
        "headers": [["x-tenant", "acme"]],
        "params": { "slug": "a" },
        "locals": { "user": "ada" },
        "route": "/posts/[slug]",
        "locale": "en",
        "requestId": "r1",
    });
    let out = block_on(__fyrqo_export_tenant(vec![ctx.clone()])).unwrap();
    assert_eq!(
        out,
        json!({ "locals": { "tenant": "acme", "route": "/posts/[slug]", "path": "/posts/a", "user": "ada", "slug": "a" }, "headers": [] })
    );
    let mut bare = ctx;
    bare["headers"] = json!([]);
    let out = block_on(__fyrqo_export_tenant(vec![bare.clone()])).unwrap();
    assert_eq!(
        out,
        json!({
            "response": {
                "status": 400,
                "headers": [["content-type", "text/plain;charset=UTF-8"]],
                "body": "Which tenant?"
            },
            "headers": [["x-why", "no tenant"]],
        })
    );
    // An `after` hook gets the status and headers; one that only adds a header gives no body back.
    let kept =
        block_on(__fyrqo_export_stamp(vec![bare.clone(), json!({ "status": 201, "headers": [["a", "b"]] })])).unwrap();
    assert_eq!(kept, json!({ "status": 201, "headers": [["a", "b"], ["x-stamped", "rust"]], "body": null }));
    let replaced = block_on(__fyrqo_export_stamp(vec![bare, json!({ "status": 500, "headers": [] })])).unwrap();
    assert_eq!(replaced["status"], 503);
    assert_eq!(replaced["body"], "replaced");
}

#[test]
fn crate_hooks_pass_letters_outside_ascii_on_in_headers() {
    // A character of these texts is a byte, as in every header JavaScript reads. A visitor's UTF-8 is text in Rust.
    let ctx = json!({ "method": "GET", "url": "http://site.test/", "headers": [["x-tenant", "Z\u{c3}\u{bc}rich"]] });
    let out = block_on(__fyrqo_export_tenant(vec![ctx.clone()])).unwrap();
    assert_eq!(out["locals"]["tenant"], "Zürich");
    let kept =
        block_on(__fyrqo_export_stamp(vec![ctx, json!({ "status": 200, "headers": [["x-title", "Café"]] })])).unwrap();
    assert_eq!(kept["headers"], json!([["x-title", "Café"], ["x-stamped", "rust"]]));
}

#[test]
fn crate_hooks_are_plain_hooks_on_the_rust_runtime() {
    let mut route = Route::new("/posts/[slug]");
    let mut endpoint = fyrqo::EndpointModule::default();
    endpoint.handlers.insert(
        "GET".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move { Ok(fyrqo::json(&ctx.local("tenant").to_json_value())) }),
    );
    endpoint.before = vec![before_fn(tenant)];
    endpoint.after = vec![fyrqo::app::after_fn(stamp)];
    route.endpoint = Some(endpoint);
    let app = App::builder().route(route).build().unwrap();
    let res = fetch(&app, req("/posts/a", &[("x-tenant", "acme")]));
    assert_eq!(res.headers().get("x-stamped").unwrap(), "rust");
    assert_eq!(text(res), "\"acme\"");
}

/// From the outside in: the app's hooks, then each layout's guard and its hooks, then the endpoint's. So a guard finds on
/// `ctx.locals` what the hooks around it put there (`packages/fyrqo/test/server/access-order.test.ts`).
#[test]
fn a_guard_finds_what_the_hooks_around_it_left_on_locals() {
    let seen = Arc::new(Mutex::new(Vec::<String>::new()));
    let note = |what: &str| {
        let (seen, what) = (seen.clone(), what.to_string());
        move |ctx: &fyrqo::Ctx| {
            let locals: Vec<String> = ctx.locals.lock().unwrap().keys().map(|k| k.to_string()).collect();
            seen.lock().unwrap().push(format!("{what} sees {}", locals.join("+")));
        }
    };
    let guard = |name: &'static str| {
        let told = note(&format!("guard of {name}"));
        load_fn(move |ctx: Arc<fyrqo::Ctx>| {
            told(&ctx);
            let refused = ctx.header("x-refused") == Some(name);
            async move { Ok(Value::Bool(!refused)) }
        })
    };
    let hook = |name: &'static str| {
        let told = note(&format!("hook of {name}"));
        before_fn(move |ctx: Arc<fyrqo::Ctx>| {
            told(&ctx);
            async move { Ok(Before::Next(Value::object([("locals", Value::object([(name, Value::Bool(true))]))]))) }
        })
    };
    let layout = |name: &'static str| {
        Arc::new(fyrqo::app::LayoutModule {
            render: Arc::new(|_, props: Value| Box::pin(async move { Ok(props.get("children")) })),
            load: None,
            head: None,
            guard: Some(guard(name)),
            before: vec![hook(name)],
            after: vec![],
        })
    };
    let mut route = Route::new("/club");
    route.layouts = vec![layout("root"), layout("club")];
    let mut endpoint = fyrqo::EndpointModule { guard: Some(guard("own")), ..Default::default() };
    endpoint.before = vec![hook("own")];
    let told = note("handler");
    endpoint.handlers.insert(
        "GET".to_string(),
        handler_fn(move |ctx: Arc<fyrqo::Ctx>| {
            told(&ctx);
            async { Ok(fyrqo::json(&true)) }
        }),
    );
    route.endpoint = Some(endpoint);
    let app = App::builder().route(route).before(hook("app")).build().unwrap();
    let ran = |headers: &[(&str, &str)]| {
        let status = fetch(&app, req("/club", headers)).status().as_u16();
        (status, std::mem::take(&mut *seen.lock().unwrap()))
    };
    let all = [
        "hook of app sees ",
        "guard of root sees app",
        "hook of root sees app",
        "guard of club sees app+root",
        "hook of club sees app+root",
        "guard of own sees app+root+club",
        "hook of own sees app+root+club",
        "handler sees app+root+club+own",
    ];
    assert_eq!(ran(&[]), (200, all.map(str::to_string).to_vec()));
    for (refused, checks) in [("root", 2), ("club", 4), ("own", 6)] {
        assert_eq!(ran(&[("x-refused", refused)]), (403, all[..checks].iter().map(|s| s.to_string()).collect()));
    }
}

/// What the hooks around a guard set goes out with its refusal, whichever way it refuses. Where a page and an endpoint
/// share an address, the guard's own answer and the 405 say that they vary by `Accept`, as every other answer there
/// (`packages/fyrqo/test/server/access-order.test.ts`).
#[test]
fn a_refusal_goes_out_with_what_the_hooks_around_the_guard_set() {
    let guard = load_fn(|ctx: Arc<fyrqo::Ctx>| {
        let way = ctx.header("x-way").map(str::to_string);
        async move {
            match way.as_deref() {
                Some("false") => Ok(Value::Bool(false)),
                Some("error") => Err(fyrqo::error(401, "Sign in")),
                Some("redirect") => Err(fyrqo::Error::Response(fyrqo::response::redirect("/login", 303))),
                _ => Ok(Value::Undefined),
            }
        }
    });
    let layout = Arc::new(fyrqo::app::LayoutModule {
        render: Arc::new(|_, props: Value| Box::pin(async move { Ok(props.get("children")) })),
        load: None,
        head: None,
        guard: Some(guard),
        before: vec![],
        after: vec![],
    });
    let route = |path: &str, page: bool, method: Option<&str>| {
        let mut route = Route::new(path);
        route.layouts = vec![layout.clone()];
        route.page = page.then(empty_page);
        route.endpoint = method.map(|method| {
            let mut endpoint = fyrqo::EndpointModule::default();
            endpoint.handlers.insert(method.to_string(), handler_fn(|_| async { Ok(fyrqo::json(&true)) }));
            endpoint
        });
        route
    };
    let app = App::builder()
        .route(route("/page", true, None))
        .route(route("/api", false, Some("GET")))
        .route(route("/both", true, Some("GET")))
        .route(route("/post", true, Some("POST")))
        .before(before_fn(|ctx: Arc<fyrqo::Ctx>| {
            ctx.set_header("x-from", "the hook");
            ctx.set_cookie("seen", "1", &Value::Undefined);
            async { Ok(Before::Next(Value::Undefined)) }
        }))
        .build()
        .unwrap();
    let answers = |path: &str| {
        ["false", "error", "redirect", "pass"].map(|way| {
            let r = fetch(&app, req(path, &[("accept", "application/json"), ("x-way", way)]));
            let header = |name: &str| r.headers().get(name).map_or("-", |v| v.to_str().unwrap()).to_string();
            assert_eq!(header("x-from"), "the hook", "{path} {way}");
            assert!(header("set-cookie").starts_with("seen=1;"), "{path} {way}");
            format!("{} {} {}", r.status().as_u16(), header("location"), header("vary"))
        })
    };
    // A browser gets the error page in place of the JSON of a refusal, so that varies by `Accept` everywhere.
    let alone = ["403 - Accept", "401 - Accept", "303 /login -", "200 - -"];
    assert_eq!(answers("/page"), alone);
    assert_eq!(answers("/api"), alone);
    // Beside an endpoint without `GET`, the page is the one answer.
    assert_eq!(answers("/post"), alone);
    assert_eq!(answers("/both"), ["403 - Accept", "401 - Accept", "303 /login Accept", "200 - Accept"]);
}

#[fyrqo::export]
pub fn nth(n: usize) -> usize {
    [1, 2, 3][n]
}

#[test]
fn a_panic_gets_the_error_answer_with_the_after_hooks_and_handle_error_hears_of_it() {
    let heard = Arc::new(Mutex::new(Vec::<String>::new()));
    let reports = heard.clone();
    let app = App::builder()
        .api(fyrqo::Method::GET, "/function", |_ctx| async move {
            Ok(fyrqo::json(
                &fyrqo::bridge::call_export("nth", __fyrqo_export_nth, &[Value::from(7)]).await?.to_json_value(),
            ))
        })
        .api(fyrqo::Method::GET, "/handler", |_ctx| async move { panic!("in the handler") })
        .api(fyrqo::Method::GET, "/fine", |_ctx| async move { Ok(fyrqo::text("fine", 200)) })
        // It runs before a route, and before a channel opens.
        .channel(Channel::new("room"))
        .before(before_fn(|ctx| async move {
            assert!(ctx.header("x-before").is_none(), "in before");
            Ok(Before::Next(Value::Undefined))
        }))
        // The route's hooks run last first: this one before the one that panics.
        .after(fyrqo::app::after_fn(|ctx, r: Response| async move {
            assert!(ctx.header("x-after").is_none(), "in the hook");
            Ok(r)
        }))
        .after(fyrqo::app::after_fn(|_ctx, mut r: Response| async move {
            r.headers_mut().insert("x-stamp", "1".parse().unwrap());
            Ok(r)
        }))
        .hooks(fyrqo::app::hook_fn(|ctx: Arc<fyrqo::Ctx>, next: fyrqo::Next| async move {
            assert!(ctx.header("x-handle").is_none(), "in handle");
            Ok(next.resolve(ctx).await)
        }))
        .on_error(fyrqo::app::error_fn(move |v| {
            reports.lock().unwrap().push(v.get("error").get("message").to_js_string());
            async { Ok(Value::Undefined) }
        }))
        .build()
        .unwrap();
    let out_of = "index out of bounds: the len is 3 but the index is 7";
    for (path, header, stamp, says) in [
        ("/function", "x-none", "1", format!("a Rust function panicked: {out_of}")),
        ("/handler", "x-none", "1", "the route panicked: in the handler".to_string()),
        ("/fine", "x-before", "1", "the route panicked: in before".to_string()),
        ("/_fyrqo/ch/room", "x-before", "-", "a `before` hook panicked: in before".to_string()),
        ("/fine", "x-after", "-", "an `after` hook panicked: in the hook".to_string()),
        ("/fine", "x-handle", "-", "the `handle` hook panicked: in handle".to_string()),
    ] {
        let r = fetch(&app, req(path, &[("accept", "application/json"), (header, "1")]));
        let of = |name: &str| r.headers().get(name).map_or("-", |v| v.to_str().unwrap()).to_string();
        assert_eq!((r.status().as_u16(), of("x-stamp").as_str()), (500, stamp), "{path} {header}");
        assert_eq!(of("content-type"), "application/problem+json", "{path} {header}");
        let body: serde_json::Value = serde_json::from_str(&text(r)).unwrap();
        assert_eq!(body["message"], "Something went wrong");
        assert_eq!(std::mem::take(&mut *heard.lock().unwrap()), [says]);
    }
    assert_eq!(text(fetch(&app, req("/fine", &[]))), "fine");
}
