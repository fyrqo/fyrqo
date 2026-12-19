//! Stores on the Rust runtime (RFC 0016), as a page and an endpoint use them: the request's instance shared by the
//! loader and the render, the state handed to the browser (whole, in a stream, or not at all), and `session`
//! stores saved into the session and read back. The TS side is `packages/fyrqo/test/server`; the parity script
//! compares both runtimes on `examples/rust-app` and `examples/basic`.

use futures_executor::block_on;
use fyrqo::store::{Def, Handoff, Scope, Slots};
use fyrqo::{App, AppOptions, Body, PageModule, Platform, Request, Route, TestPlatform, Value};
use std::sync::Arc;

fn counter() -> fyrqo::Result<Slots> {
    Ok(Slots::new(vec![Value::Number(0.0), Value::str("</script>")]))
}

static CART: Def = Def {
    id: "cart",
    scope: Scope::Request,
    handoff: Handoff::All,
    fields: &[("n", 0), ("note", 1)],
    setup: counter,
    sync: false,
    version: 1.0,
};
static FLAGS: Def = Def { id: "flags", scope: Scope::App, handoff: Handoff::Fields(&["n"]), ..CART };
static QUIET: Def = Def { id: "quiet", handoff: Handoff::Never, ..CART };
static LOCAL: Def = Def { id: "local", scope: Scope::Browser, ..CART };
static WIZARD: Def = Def { id: "wizard", scope: Scope::Session, ..CART };

fn add(store: Arc<fyrqo::store::Instance>, by: f64) {
    store
        .write(|s| {
            let n = fyrqo::js::add(&s.get(0), &Value::Number(by));
            s.set(0, n);
            Ok(Value::Undefined)
        })
        .unwrap();
}

fn req(method: &str, uri: &str, headers: &[(&str, &str)]) -> Request {
    let mut b = fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{uri}"));
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::Empty).unwrap()
}

fn send(app: &App, r: Request, p: Arc<dyn Platform>) -> (fyrqo::http::HeaderMap, String) {
    block_on(async {
        let res = app.fetch(r, p).await;
        let headers = res.headers().clone();
        let body = res.into_body().bytes(None).await.unwrap();
        (headers, String::from_utf8(body.to_vec()).unwrap())
    })
}

fn platform(env: &[(&str, &str)]) -> Arc<dyn Platform> {
    Arc::new(TestPlatform { env: env.iter().map(|(k, v)| ((*k).to_string(), (*v).to_string())).collect() })
}

fn manifest() -> fyrqo::spec::ClientManifest {
    serde_json::from_value(serde_json::json!({ "islands": { "/cart.tsx": "/_fyrqo/cart.js" }, "loader": "L" })).unwrap()
}

/// A page whose loader adds 2 to the request's cart, and whose render uses every kind of store (an island too, when
/// `island`).
fn page_builder(island: bool, client: fyrqo::spec::ClientManifest) -> fyrqo::app::AppBuilder {
    let mut route = Route::new("/");
    route.page = Some(PageModule::new(Arc::new(move |r: fyrqo::Render, _props: Value| {
        Box::pin(async move {
            let cart = r.use_store(&CART, &Value::Undefined)?;
            add(r.use_store(&FLAGS, &Value::Undefined)?, 1.0);
            r.use_store(&QUIET, &Value::Undefined)?;
            r.use_store(&LOCAL, &Value::Undefined)?;
            // Used again: one entry, where it was first used.
            r.use_store(&CART, &Value::Undefined)?;
            let n = cart.get(0).to_js_string();
            if !island {
                return Ok(Value::html(format!("<p>{n}</p>")));
            }
            r.island(
                "/cart.tsx",
                "Cart",
                Value::object(Vec::<(String, Value)>::new()),
                move |_r| async move { Ok(Value::html(format!("<b>{n}</b>"))) },
                None,
            )
            .await
        })
    })));
    App::builder().manifest(client).route(route).loader("/", |ctx| async move {
        add(ctx.use_store(&CART, &Value::Undefined)?, 2.0);
        Ok(Value::Undefined)
    })
}

#[test]
fn client_navigation_wakes_islands_after_the_store_state_without_waiting_for_the_router() {
    let mut client = manifest();
    client.router = Some("/router.js".into());
    let options = serde_json::from_value(serde_json::json!({ "navigation": "client" })).unwrap();
    let app = page_builder(true, client).options(options).build().unwrap();
    let (_, body) = send(&app, req("GET", "/", &[("accept", "text/html")]), platform(&[]));
    assert!(body.contains(r#"<script type="module" src="/router.js"></script>"#), "{body}");
    let (_, state) = body.split_once(r#"id="fyrqo-state">"#).expect(&body);
    assert!(state.contains(r#"</script><script type="module" async>L</script></body>"#), "{body}");
}

#[test]
fn a_page_hands_the_stores_its_render_used_to_the_browser_before_the_loader() {
    let (_, body) = send(
        &page_builder(true, manifest()).build().unwrap(),
        req("GET", "/", &[("accept", "text/html")]),
        platform(&[]),
    );
    // The loader's cart is the render's; `flags` sends `n` only, the others nothing.
    assert!(body.contains("<b>2</b>"), "{body}");
    let state = body.find("<script type=\"application/json\" id=\"fyrqo-state\">").expect(&body);
    let rest = &body[state..];
    let script = &rest[..rest.find("</script>").unwrap() + 9];
    assert!(
        script.starts_with(
            "<script type=\"application/json\" id=\"fyrqo-state\">[{\"cart\":1,\"flags\":4},{\"n\":2,\"note\":3},2,\"\\u003c/script\\u003e\",{\"n\":"
        ),
        "{script}"
    );
    assert!(rest[script.len()..].starts_with("<script type=\"module\">L</script>"), "{body}");
}

#[test]
fn a_page_without_islands_hands_nothing() {
    let (_, body) = send(
        &page_builder(false, manifest()).build().unwrap(),
        req("GET", "/", &[("accept", "text/html")]),
        platform(&[]),
    );
    assert!(body.contains("<p>2</p>"), "{body}");
    assert!(!body.contains("fyrqo-state"), "{body}");
}

/// Pending on its first poll, so `<Suspense>` streams the region.
struct Later(bool);

impl std::future::Future for Later {
    type Output = ();
    fn poll(mut self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> std::task::Poll<()> {
        if self.0 {
            return std::task::Poll::Ready(());
        }
        self.0 = true;
        cx.waker().wake_by_ref();
        std::task::Poll::Pending
    }
}

#[test]
fn a_stream_sends_the_shells_stores_then_those_a_region_uses_first() {
    let mut route = Route::new("/s");
    route.page = Some(PageModule::new(Arc::new(|r: fyrqo::Render, _props: Value| {
        Box::pin(async move {
            r.use_store(&CART, &Value::Undefined)?;
            let region = r
                .suspense(
                    |r2| {
                        Box::pin(async move {
                            Later(false).await;
                            r2.use_store(&CART, &Value::Undefined)?;
                            r2.use_store(&QUIET, &Value::Undefined)?;
                            let other = r2.use_store(&CART, &Value::str("b"))?;
                            Ok(Value::html(format!("<i>{}</i>", other.id())))
                        })
                    },
                    |_| async { Ok(Value::html("…")) },
                )
                .await?;
            Ok(Value::html(fyrqo::html::esc(&region)))
        })
    })));
    let app = App::builder().route(route).build().unwrap();
    let (_, body) = send(&app, req("GET", "/s", &[("accept", "text/html")]), platform(&[]));
    let shell = "<fyrqo-suspense id=\"fq1\">…</fyrqo-suspense><script type=\"application/json\" id=\"fyrqo-state\">[{\"cart\":1},{\"n\":2,\"note\":3},0,\"\\u003c/script\\u003e\"]</script>";
    assert!(body.contains(shell), "{body}");
    let region = "<template data-fq=\"1\"><i>cart:b</i></template><fyrqo-swap></fyrqo-swap><script type=\"application/json\" data-fyrqo-state>[{\"cart:b\":1},{\"n\":2,\"note\":3},0,\"\\u003c/script\\u003e\"]</script></body></html>";
    assert!(body.ends_with(region), "{body}");
}

#[test]
fn a_session_store_is_saved_into_the_session_and_read_back() {
    use fyrqo::app::{EndpointModule, handler_fn};
    let mut route = Route::new("/wizard");
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "GET".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            Ok(fyrqo::json(&ctx.use_store(&WIZARD, &Value::Undefined)?.snapshot().to_json_value()))
        }),
    );
    e.handlers.insert(
        "POST".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            add(ctx.use_store(&WIZARD, &Value::Undefined)?, 1.0);
            Ok(fyrqo::json(&ctx.session_get("fyrqo:wizard")?.to_json_value()))
        }),
    );
    // A copy that holds a date: unreadable here, so the store starts from its defaults.
    e.handlers.insert(
        "PUT".to_string(),
        handler_fn(|ctx: Arc<fyrqo::Ctx>| async move {
            let form = serde_json::json!([{ "n": 1, "note": 2 }, ["Date", "2026-01-01T00:00:00.000Z"], "x"]);
            ctx.session_set("fyrqo:wizard", &Value::from(form))?;
            Ok(fyrqo::json(&true))
        }),
    );
    route.endpoint = Some(e);
    let options = AppOptions { session: Some(fyrqo::spec::SessionOptions::default()), ..Default::default() };
    let app = App::builder().route(route).options(options).build().unwrap();
    let keys = platform(&[("SESSION_SECRET", "k-0123456789abcdef-0123456789abcdef")]);
    let cookie = |h: &fyrqo::http::HeaderMap| {
        h.get_all("set-cookie")
            .iter()
            .filter_map(|v| v.to_str().ok())
            .find(|c| c.starts_with("__Host-fyrqo-session="))
            .map(|c| c.split(';').next().unwrap_or_default().to_string())
    };
    // Nothing changed: nothing saved, no session made.
    let (h, body) = send(&app, req("GET", "/wizard", &[]), keys.clone());
    assert_eq!(body, r#"{"n":0,"note":"</script>"}"#);
    assert_eq!(cookie(&h), None);
    // An action changes it: the handler still sees the session without it, which gets it when the answer is ready.
    let (h, body) = send(&app, req("POST", "/wizard", &[]), keys.clone());
    assert_eq!(body, "null");
    let first = cookie(&h).expect("a session");
    let (h, body) = send(&app, req("POST", "/wizard", &[("cookie", &first)]), keys.clone());
    // The serialized form, as the TS runtime saves it.
    assert_eq!(body, r#"[{"n":1,"note":2},1,"</script>"]"#);
    let second = cookie(&h).expect("saved again");
    let (_, body) = send(&app, req("GET", "/wizard", &[("cookie", &second)]), keys.clone());
    assert_eq!(body, r#"{"n":2,"note":"</script>"}"#);
    let (h, _) = send(&app, req("PUT", "/wizard", &[("cookie", &second)]), keys.clone());
    let dated = cookie(&h).expect("the date");
    let (_, body) = send(&app, req("GET", "/wizard", &[("cookie", &dated)]), keys);
    assert_eq!(body, r#"{"n":0,"note":"</script>"}"#);
}
