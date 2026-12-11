//! Requests that try to reach past what they name: another path through `Host`, another
//! response's body through the compression cache, another site through a redirect, another
//! client's channel session through its public id.

use fyrqo::{App, Body, PageModule, Request, Route, Value};
use fyrqo_server::{ServeOptions, Server};
use std::sync::Arc;

fn page(text: &'static str) -> PageModule {
    PageModule::new(Arc::new(move |_r, _p| Box::pin(async move { Ok(Value::html(text.to_string())) })))
}

fn app() -> App {
    let mut admin = Route::new("/admin");
    admin.page = Some(page("ADMIN-PAGE"));
    let mut public = Route::new("/public");
    public.page = Some(page("PUBLIC-PAGE"));
    let not_found: &'static str = Box::leak(format!("<h1>Not found</h1>{}", "x".repeat(2000)).into_boxed_str());
    App::builder().route(admin).route(public).not_found(page(not_found)).build().unwrap()
}

fn server(app: App, options: serde_json::Value) -> Server {
    Server::new(Arc::new(app), ServeOptions::from_json(&options.to_string()).unwrap())
}

fn request(method: &str, target: &str, headers: &[(&str, &str)]) -> Request {
    let mut b = http::Request::builder().method(method).uri(target);
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::Empty).unwrap()
}

#[tokio::test]
async fn a_post_to_a_hashed_asset_path_cannot_replace_the_asset() {
    let dir = std::env::temp_dir().join(format!("fyrqo-security-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("_fyrqo")).unwrap();
    let asset = format!("console.log('real asset');{}", "/*pad*/".repeat(200));
    std::fs::write(dir.join("_fyrqo/app-abc.js"), &asset).unwrap();
    let s = server(app(), serde_json::json!({ "static": { "dir": dir.to_string_lossy() } }));
    let headers = [("host", "ok.test"), ("accept", "text/html"), ("accept-encoding", "gzip")];
    let posted = s.fetch(request("POST", "/_fyrqo/app-abc.js", &headers), None).await;
    assert_eq!(posted.status(), 404);
    let r = s.fetch(request("GET", "/_fyrqo/app-abc.js", &headers), None).await;
    assert_eq!(r.status(), 200);
    assert!(r.headers()["content-type"].to_str().unwrap().contains("javascript"));
    let gz = r.into_body().bytes(None).await.unwrap();
    let mut body = String::new();
    std::io::Read::read_to_string(&mut flate2::read::GzDecoder::new(&gz[..]), &mut body).unwrap();
    assert_eq!(body, asset);
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn the_trailing_slash_redirect_stays_on_this_site() {
    let s = server(app(), serde_json::json!({}));
    for (target, to) in [("//evil.example/a/", "/evil.example/a"), ("/public/?x=1", "/public?x=1"), ("///", "/")] {
        let r = s.fetch(request("GET", target, &[("host", "ok.test"), ("accept", "text/html")]), None).await;
        assert_eq!((r.status().as_u16(), r.headers()["location"].to_str().unwrap()), (308, to), "{target}");
    }
}
