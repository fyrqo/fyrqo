//! `ctx.path()` (RFC 0045 §1): the path routes and their rules are chosen by, the same for each address of a page. The
//! cases of `fixtures/ctx-path.json` hold the TS runtime to it too (`packages/fyrqo/test/server/ctx-path.test.ts`).

use futures_executor::block_on;
use fyrqo::app::handler_fn;
use fyrqo::{App, Body, Route, TestPlatform};
use serde_json::Value as Json;
use std::sync::{Arc, Mutex};

fn route(pattern: &str) -> Route {
    let mut endpoint = fyrqo::EndpointModule::default();
    let path = |ctx: Arc<fyrqo::Ctx>| async move { Ok(fyrqo::json(&ctx.to_value().get("path").to_js_string())) };
    endpoint.handlers.insert("GET".to_string(), handler_fn(path));
    let mut route = Route::new(pattern);
    route.endpoint = Some(endpoint);
    route
}

#[test]
fn ctx_path_is_the_path_the_route_is_found_by() {
    let apps: Json = serde_json::from_str(include_str!("fixtures/ctx-path.json")).unwrap();
    for app in apps.as_array().unwrap() {
        let seen = Arc::new(Mutex::new(Vec::new()));
        let hook = seen.clone();
        let built = App::builder()
            .options(serde_json::from_value(app["options"].clone()).unwrap())
            .route(route("/"))
            .route(route("/pricing"))
            .route(route("/teams/[id]"))
            .hooks(Arc::new(move |ctx, next| {
                hook.lock().unwrap().push(ctx.path().to_string());
                Box::pin(async move { Ok(next.resolve(ctx).await) })
            }))
            .build()
            .unwrap();
        for case in app["cases"].as_array().unwrap() {
            let (address, path) = (case[0].as_str().unwrap(), case[1].as_str().unwrap());
            let uri = if address.starts_with('/') { format!("http://site.test{address}") } else { address.into() };
            let request = fyrqo::http::Request::builder().uri(uri).body(Body::Empty).unwrap();
            let response = block_on(built.fetch(request, Arc::new(TestPlatform::default())));
            assert_eq!(seen.lock().unwrap().pop().as_deref(), Some(path), "{} {address}", app["name"]);
            if response.status() == 200 {
                let body = block_on(response.into_body().bytes(None)).unwrap();
                assert_eq!(body, serde_json::to_vec(path).unwrap(), "{} {address}", app["name"]);
            }
        }
    }
}
