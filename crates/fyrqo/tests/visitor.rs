//! Who may keep an answer: one made from a visitor's session or cookies is `private`, as in
//! `packages/fyrqo/test/server/visitor.test.ts`.

use futures_executor::block_on;
use fyrqo::app::{EndpointModule, handler_fn};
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

/// The answer's headers, once its body has been read.
fn ask(app: &App, method: &str, path: &str, cookie: &str) -> fyrqo::http::HeaderMap {
    let accept = if path.starts_with("/api") { "application/json" } else { "text/html" };
    let mut request =
        fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{path}")).header("accept", accept);
    if !cookie.is_empty() {
        request = request.header("cookie", cookie);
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

fn said(app: &App, method: &str, path: &str, cookie: &str) -> Option<String> {
    ask(app, method, path, cookie).get("cache-control").map(|v| v.to_str().unwrap().to_owned())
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
