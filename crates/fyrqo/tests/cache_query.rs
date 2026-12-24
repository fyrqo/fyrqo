//! `revalidate.query` (RFC 0045 §6): the query parameters that make a copy of their own. The cases of
//! `fixtures/cache-query.json` hold the TS runtime to it too (`packages/fyrqo/test/server/cache-query.test.ts`).

use futures_executor::block_on;
use fyrqo::app::handler_fn;
use fyrqo::cache::Revalidate;
use fyrqo::{App, Body, Route, TestPlatform};
use serde_json::{Value as Json, json};
use std::sync::Arc;

/// What `/news` sees of the address: `ctx.url.search`.
fn route(pattern: &str) -> Route {
    let mut endpoint = fyrqo::EndpointModule::default();
    let search = |ctx: Arc<fyrqo::Ctx>| async move { Ok(fyrqo::json(&ctx.url.search)) };
    endpoint.handlers.insert("GET".to_string(), handler_fn(search));
    let mut route = Route::new(pattern);
    route.endpoint = Some(endpoint);
    route
}

fn get(app: &App, address: &str) -> (String, String) {
    let uri = format!("http://site.test{}", address.split('#').next().unwrap());
    let request = fyrqo::http::Request::builder().uri(uri).body(Body::Empty).unwrap();
    let response = block_on(app.fetch(request, Arc::new(TestPlatform::default())));
    let state = response.headers().get("x-fyrqo-cache").map_or("", |v| v.to_str().unwrap()).to_string();
    let body = block_on(response.into_body().bytes(None)).unwrap();
    (state, serde_json::from_slice(&body).unwrap())
}

/// The steps of a case: what each address answers, and `revalidatePath()` between them.
fn follow(app: &App, case: &Json) {
    for step in case["steps"].as_array().unwrap() {
        let name = &case["name"];
        if let Some(path) = step["forget"].as_str() {
            get(app, &format!("/forget?path={}", path.replace('?', "%3F").replace('&', "%26")));
            continue;
        }
        let address = step["get"].as_str().unwrap();
        let (state, search) = get(app, address);
        assert_eq!(json!([state, search]), json!([step["state"], step["search"]]), "{name}: {address}");
    }
}

fn forget() -> Route {
    let mut route = route("/forget");
    let drop = |ctx: Arc<fyrqo::Ctx>| async move {
        ctx.revalidate_path(&ctx.url.query("path").unwrap()).await;
        Ok(fyrqo::json(&""))
    };
    route.endpoint.as_mut().unwrap().handlers.insert("GET".to_string(), handler_fn(drop));
    route
}

#[test]
fn a_copy_counts_the_parameters_its_route_names() {
    let cases: Json = serde_json::from_str(include_str!("fixtures/cache-query.json")).unwrap();
    for case in cases.as_array().unwrap() {
        let query: Option<Vec<String>> = serde_json::from_value(case["query"].clone()).unwrap();
        // The route's own rule, then the config's for its path.
        let mut own = route("/news");
        own.endpoint.as_mut().unwrap().revalidate =
            Some(Revalidate { after: Some(60.0), query: query.clone(), ..Revalidate::default() });
        follow(&App::builder().route(own).route(forget()).build().unwrap(), case);

        let mut rule = json!({ "after": 60, "tags": [] });
        if let Some(query) = query {
            rule["query"] = json!(query);
        }
        let rules = json!({ "revalidate": rule, "from": { "revalidate": "rules['/news']" } });
        let options = json!({ "rules": [{ "path": "/news", "rules": rules }] });
        let options = serde_json::from_value(options).unwrap();
        follow(&App::builder().options(options).route(route("/news")).route(forget()).build().unwrap(), case);
    }
}
