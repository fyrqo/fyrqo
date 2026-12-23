//! Who may keep an answer: one made from a visitor's session or cookies is `private`, as in
//! `packages/fyrqo/test/server/visitor.test.ts`.

use futures_executor::block_on;
use fyrqo::app::{Before, BeforeFn, EndpointModule, LayoutModule, LoadFn, before_fn, handler_fn, load_fn};
use fyrqo::{App, AppOptions, Body, Ctx, PageModule, Platform, Result, Route, TestPlatform, Value, json};
use std::sync::Arc;

const PAGE: &str = "<h1>Page</h1>";

fn page(load: fn(&Ctx) -> Result<()>) -> PageModule {
    let mut page = PageModule::new(Arc::new(|_, _| Box::pin(async { Ok(Value::html(PAGE)) })));
    page.load = Some(Arc::new(move |ctx| Box::pin(async move { load(&ctx).map(|()| Value::Null) })));
    page
}

/// A page with a region that renders when the headers are gone.
fn slow_page() -> PageModule {
    PageModule::new(Arc::new(|r, _| {
        Box::pin(async move {
            let mut waited = false;
            let late = futures_util::future::poll_fn(move |cx| {
                if std::mem::replace(&mut waited, true) {
                    return std::task::Poll::Ready(());
                }
                cx.waker().wake_by_ref();
                std::task::Poll::Pending
            });
            r.suspense(
                move |_| {
                    Box::pin(async move {
                        late.await;
                        Ok(Value::html("late"))
                    })
                },
                |_| async { Ok(Value::html("…")) },
            )
            .await
        })
    }))
}

fn user(ctx: &Ctx) -> Result<()> {
    ctx.session_get("user").map(|_| ())
}

/// Reads the headers itself, as a library for sign-ins does: the server sees no session and no cookie read.
fn guard() -> LoadFn {
    load_fn(|ctx| async move { Ok(Value::Bool(ctx.header("x-user") == Some("ada"))) })
}

fn hook() -> BeforeFn {
    before_fn(|_| async { Ok(Before::Next(Value::Undefined)) })
}

fn app() -> App {
    let mut builder = App::builder();
    let mut open = page(user);
    open.cache = Some("public, max-age=60".into());
    let pages = [
        ("/plain", page(|_| Ok(()))),
        ("/hooked", page(|_| Ok(()))),
        ("/account", page(user)),
        ("/ruled", page(user)),
        ("/open", open),
        ("/slow", slow_page()),
        (
            "/theme",
            page(|ctx| {
                ctx.cookie("theme");
                Ok(())
            }),
        ),
        (
            "/visits",
            page(|ctx| {
                ctx.set_cookie("seen", "1", &Value::Undefined);
                Ok(())
            }),
        ),
        (
            "/moved",
            page(|ctx| match ctx.session_has("user")? {
                Value::Bool(true) => Err(fyrqo::redirect("/account", 303)),
                _ => Ok(()),
            }),
        ),
    ];
    for (path, page) in pages {
        let mut route = Route::new(path);
        route.page = Some(page);
        builder = builder.route(route);
    }
    for (path, cache) in [("/guarded", None), ("/guarded/open", Some("public, no-cache"))] {
        let mut page = page(|_| Ok(()));
        page.guard = Some(guard());
        page.cache = cache.map(Into::into);
        let mut route = Route::new(path);
        route.page = Some(page);
        builder = builder.route(route);
    }
    for (path, guard, before) in [("/folder/0", Some(guard()), vec![]), ("/folder/1", None, vec![hook()])] {
        let mut route = Route::new(path);
        route.layouts = vec![Arc::new(LayoutModule {
            render: Arc::new(|_, props| Box::pin(async move { Ok(props.get("children")) })),
            load: None,
            head: None,
            guard,
            before,
            after: Vec::new(),
        })];
        route.page = Some(page(|_| Ok(())));
        builder = builder.route(route);
    }
    let mut route = Route::new("/api/guarded");
    let mut endpoint = EndpointModule { guard: Some(guard()), ..EndpointModule::default() };
    for method in ["GET", "POST"] {
        endpoint.handlers.insert(method.to_string(), handler_fn(|_: Arc<Ctx>| async move { Ok(json(&1)) }));
    }
    route.endpoint = Some(endpoint);
    builder = builder.route(route);
    let mut me = Route::new("/api/me");
    let mut endpoint = EndpointModule::default();
    for method in ["GET", "POST"] {
        endpoint.handlers.insert(
            method.to_string(),
            handler_fn(|ctx: Arc<Ctx>| async move { Ok(json(&ctx.session_get("user")?.to_js_string())) }),
        );
    }
    me.endpoint = Some(endpoint);
    let mut login = Route::new("/login");
    let mut endpoint = EndpointModule::default();
    endpoint.handlers.insert(
        "POST".to_string(),
        handler_fn(|ctx: Arc<Ctx>| async move {
            ctx.session_set("user", &Value::str("ada"))?;
            Ok(json(&true))
        }),
    );
    login.endpoint = Some(endpoint);
    let options: AppOptions = serde_json::from_value(serde_json::json!({
        "session": {},
        "headers": [{ "path": "/ruled", "set": { "cache-control": "max-age=5" } }],
    }))
    .unwrap();
    builder
        .route(me)
        .route(login)
        .options(options)
        .hooks(Arc::new(|ctx, next| {
            Box::pin(async move {
                if ctx.url.pathname == "/hooked" {
                    ctx.session_get("user")?;
                }
                Ok(next.resolve(ctx.clone()).await)
            })
        }))
        .build()
        .unwrap()
}

/// The answer's headers, once its body has been read. `sent`: what the request says of the visitor.
fn ask_with(app: &App, method: &str, path: &str, sent: (&str, &str)) -> fyrqo::http::HeaderMap {
    let accept = if path.starts_with("/api") { "application/json" } else { "text/html" };
    let uri = format!("http://site.test{path}");
    let mut request =
        fyrqo::http::Request::builder().method(method).uri(uri).header("accept", accept).header("x-user", "ada");
    if !sent.1.is_empty() {
        request = request.header(sent.0, sent.1);
    }
    let env = [("SESSION_SECRET".to_string(), "k-0123456789abcdef-0123456789abcdef".to_string())].into();
    let platform: Arc<dyn Platform> = Arc::new(TestPlatform { env });
    block_on(async {
        let response = app.fetch(request.body(Body::Empty).unwrap(), platform).await;
        let headers = response.headers().clone();
        response.into_body().bytes(None).await.unwrap();
        headers
    })
}

fn ask(app: &App, method: &str, path: &str, cookie: &str) -> fyrqo::http::HeaderMap {
    ask_with(app, method, path, ("cookie", cookie))
}

fn cache_control(headers: &fyrqo::http::HeaderMap) -> Option<String> {
    headers.get("cache-control").map(|v| v.to_str().unwrap().to_owned())
}

fn said(app: &App, method: &str, path: &str, cookie: &str) -> Option<String> {
    cache_control(&ask(app, method, path, cookie))
}

#[test]
fn an_answer_made_from_the_visitors_session_or_cookies_is_private_any_other_as_before() {
    let app = app();
    let signed_in = ask(&app, "POST", "/login", "");
    let sid = signed_in["set-cookie"].to_str().unwrap().split(';').next().unwrap();
    for (path, nobody, visitor) in [
        ("/plain", Some("no-cache"), Some("no-cache")),
        ("/account", Some("no-cache"), Some("private, no-cache")),
        ("/hooked", Some("no-cache"), Some("private, no-cache")),
        // Something of the page may still ask for the session when its headers are gone.
        ("/slow", Some("no-cache"), Some("private, no-cache")),
        // What the app says itself: in the page, or in the config.
        ("/open", Some("public, max-age=60"), Some("public, max-age=60")),
        ("/ruled", Some("max-age=5"), Some("max-age=5")),
        ("/moved", Some("no-cache"), None),
        ("/api/me", None, Some("private")),
    ] {
        assert_eq!(said(&app, "GET", path, "").as_deref(), nobody, "{path}");
        assert_eq!(said(&app, "GET", path, sid).as_deref(), visitor, "{path}");
        assert_eq!(said(&app, "HEAD", path, sid).as_deref(), visitor, "{path}");
    }
    // A cookie that no session is in is nobody's.
    assert_eq!(said(&app, "GET", "/account", "__Host-fyrqo-session=v1.no").as_deref(), Some("no-cache"));
    // An answer to a form is kept by nobody anyway.
    assert_eq!(said(&app, "POST", "/api/me", sid), None);
}

#[test]
fn what_a_guard_lets_a_visitor_with_cookies_or_credentials_in_to_is_private() {
    let app = app();
    for (path, guest, visitor) in [
        ("/guarded", Some("no-cache"), Some("private, no-cache")),
        ("/folder/0", Some("no-cache"), Some("private, no-cache")),
        // A hook may only count visits: there the app says it.
        ("/folder/1", Some("no-cache"), Some("no-cache")),
        ("/guarded/open", Some("public, no-cache"), Some("public, no-cache")),
        ("/api/guarded", None, Some("private")),
    ] {
        assert_eq!(said(&app, "GET", path, "").as_deref(), guest, "{path}");
        for sent in [("cookie", "token=1"), ("authorization", "Basic YTpi")] {
            assert_eq!(cache_control(&ask_with(&app, "GET", path, sent)).as_deref(), visitor, "{path} {sent:?}");
        }
    }
    assert_eq!(said(&app, "POST", "/api/guarded", "token=1"), None);
}

#[test]
fn a_cookie_that_is_read_or_given_makes_it_private_too() {
    let app = app();
    for (path, cookie, expected) in [
        ("/theme", "", "no-cache"),
        ("/theme", "other=1", "no-cache"),
        ("/theme", "theme=dark", "private, no-cache"),
        ("/plain", "theme=dark", "no-cache"),
        ("/visits", "", "private, no-cache"),
    ] {
        assert_eq!(said(&app, "GET", path, cookie).as_deref(), Some(expected), "{path} {cookie}");
    }
}
