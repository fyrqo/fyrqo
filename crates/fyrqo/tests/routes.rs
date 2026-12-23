//! Typed routes in Rust: the generated `routes.rs` (shared fixture, written by the TS generator
//! from `packages/fyrqo/test/cli/fixtures/typed-app`), `fyrqo::router::Route`, and the typed builder
//! methods. Also `ctx.search` from a `SEARCH <pattern>` operation.

use futures_executor::block_on;
use fyrqo::router::Route as _;
use fyrqo::spec::AppOptionsInvalidSearch;
use fyrqo::{App, AppOptions, Body, Method, PageModule, Request, Response, Route, TestPlatform, Value, json};
use std::collections::HashMap;
use std::sync::Arc;

include!("fixtures/routes.rs");

#[derive(serde::Serialize, fyrqo::Data)]
struct Post {
    title: String,
}

fn page(f: fn(&Value) -> String) -> PageModule {
    PageModule::new(Arc::new(move |_r, props| {
        let html = f(&props);
        Box::pin(async move { Ok(Value::html(html)) })
    }))
}

fn send(app: &App, uri: &str) -> (u16, String) {
    let r: Request = fyrqo::http::Request::builder()
        .uri(format!("http://site.test{uri}"))
        .header("accept", "text/html")
        .body(Body::Empty)
        .unwrap();
    block_on(async {
        let res: Response = app.fetch(r, Arc::new(TestPlatform { env: HashMap::new() })).await;
        let status = res.status().as_u16();
        let body = res.into_body().bytes(None).await.unwrap();
        (status, String::from_utf8(body.to_vec()).unwrap())
    })
}

#[test]
fn generated_routes_have_ids_params_and_hrefs() {
    assert_eq!(routes::BlogSlug::ID, "/blog/[slug]");
    assert_eq!(routes::BlogSlug::href("a b"), "/blog/a%20b");
    assert_eq!(routes::LangPricing::href(None), "/pricing");
    assert_eq!(routes::LangPricing::href(Some("de")), "/de/pricing");
    assert_eq!(routes::DocsPath::href("a/b"), "/docs/a/b");
    assert_eq!(routes::BlogSlugParams { slug: "x".into() }, routes::BlogSlugParams { slug: "x".into() });
}

fn app(invalid: Option<AppOptionsInvalidSearch>) -> App {
    app_with(invalid, Vec::new())
}

/// The same with `after` hooks on the page of `/blog/[slug]`.
fn app_with(invalid: Option<AppOptionsInvalidSearch>, after: Vec<fyrqo::app::AfterFn>) -> App {
    let mut blog = Route::new(routes::BlogSlug::ID);
    let mut p = page(|props| {
        format!("{}|{}", props.get("data").get("title").to_js_string(), props.get("search").get("page").to_js_string())
    });
    p.search = true;
    p.after = after;
    blog.page = Some(p);
    let mut pricing = Route::new(routes::LangPricing::ID);
    pricing.page = Some(page(|props| format!("lang:{}", props.get("data").get("title").to_js_string())));
    let search: fyrqo::schema::Operation = serde_json::from_value(serde_json::json!({
        "query": {
            "type": "object",
            "properties": { "page": { "type": "integer", "minimum": 1, "default": 1 }, "q": { "type": "string" } },
        }
    }))
    .unwrap();
    App::builder()
        .route(blog)
        .route(pricing)
        .page_loader::<routes::BlogSlug, _, _, _>(|ctx, params: routes::BlogSlugParams| async move {
            Ok(Post { title: format!("{}:{}", params.slug, ctx.search().get("q").to_js_string()) })
        })
        .page_loader::<routes::LangPricing, _, _, _>(|_ctx, params| async move {
            Ok(Post { title: params.lang.unwrap_or_else(|| "none".into()) })
        })
        .endpoint::<routes::ApiUsersId, _, _>(Method::GET, |_ctx, params| async move {
            Ok(json(&HashMap::from([("id", params.id)])))
        })
        .operations(HashMap::from([("SEARCH /blog/[slug]".to_string(), search)]))
        .options(AppOptions { invalid_search: invalid, ..AppOptions::default() })
        .build()
        .unwrap()
}

#[test]
fn typed_loaders_and_endpoints_get_their_params() {
    let a = app(None);
    let (status, body) = send(&a, "/blog/hello?q=x&page=3");
    assert_eq!(status, 200);
    assert!(body.contains("hello:x|3"), "{body}");
    assert!(send(&a, "/pricing").1.contains("lang:none"));
    assert!(send(&a, "/de/pricing").1.contains("lang:de"));
    assert_eq!(send(&a, "/api/users/7"), (200, "{\"id\":\"7\"}".to_string()));
}

#[test]
fn search_drops_invalid_values_or_answers_400() {
    let a = app(None);
    // `page=0` breaks `minimum: 1`: dropped, so its default applies.
    let (status, body) = send(&a, "/blog/hello?page=0&q=y");
    assert_eq!(status, 200);
    assert!(body.contains("hello:y|1"), "{body}");
    let strict = app(Some(AppOptionsInvalidSearch::Status400));
    let (status, body) = send(&strict, "/blog/hello?page=abc");
    assert_eq!(status, 400);
    assert!(body.contains("/search/page"), "{body}");
    assert_eq!(send(&strict, "/blog/hello").0, 200);
}

/// A page's own `after` hooks see every answer, also this one, which comes before anything of the page is asked.
#[test]
fn a_page_s_after_hooks_see_the_400_of_its_search() {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let noted = seen.clone();
    let note = fyrqo::app::after_fn(move |_ctx, r: Response| {
        noted.lock().unwrap().push(r.status().as_u16());
        async move { Ok(r) }
    });
    let strict = app_with(Some(AppOptionsInvalidSearch::Status400), vec![note]);
    assert_eq!(send(&strict, "/blog/hello").0, 200);
    assert_eq!(send(&strict, "/blog/hello?page=abc").0, 400);
    assert_eq!(*seen.lock().unwrap(), [200, 400]);
}
