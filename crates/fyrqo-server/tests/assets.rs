//! `assetsPrefix`: an app may have its build files under another URL prefix than `/_fyrqo/`. The build
//! writes that prefix into `serve.json` (`static.immutablePrefix`), and the file server reads it from
//! there: the default folder is only the default.

use fyrqo::defaults as d;
use fyrqo::{App, Body, Request};
use fyrqo_server::{ServeOptions, Server};
use std::sync::Arc;

fn server(options: &serde_json::Value) -> Server {
    Server::new(Arc::new(App::builder().build().unwrap()), ServeOptions::from_json(&options.to_string()).unwrap())
}

fn get(target: &str) -> Request {
    http::Request::builder().method("GET").uri(target).header("host", "ok.test").body(Body::Empty).unwrap()
}

async fn cache_control(s: &Server, target: &str) -> String {
    let r = s.fetch(get(target), None).await;
    assert_eq!(r.status(), 200, "{target}");
    r.headers()["cache-control"].to_str().unwrap().to_string()
}

#[tokio::test]
async fn files_under_the_apps_prefix_are_cached_for_good_and_the_default_folder_is_a_folder() {
    let dir = std::env::temp_dir().join(format!("fyrqo-assets-{}", std::process::id()));
    for folder in ["assets/img", "_fyrqo"] {
        std::fs::create_dir_all(dir.join(folder)).unwrap();
    }
    for file in ["assets/app-abc.js", "assets/img/logo.abc.svg", "_fyrqo/app-abc.js", "robots.txt"] {
        std::fs::write(dir.join(file), "x").unwrap();
    }
    let at = dir.to_string_lossy();

    // As the build writes it for `assetsPrefix: '/assets/'`.
    let moved = server(&serde_json::json!({ "static": { "dir": at, "immutablePrefix": "/assets/" } }));
    assert_eq!(cache_control(&moved, "/assets/app-abc.js").await, d::CACHE_IMMUTABLE);
    assert_eq!(cache_control(&moved, "/assets/img/logo.abc.svg").await, d::CACHE_IMMUTABLE);
    assert_eq!(cache_control(&moved, "/_fyrqo/app-abc.js").await, d::CACHE_REVALIDATE);
    assert_eq!(cache_control(&moved, "/robots.txt").await, d::CACHE_REVALIDATE);

    // Without it, the default.
    let default = server(&serde_json::json!({ "static": { "dir": at } }));
    assert_eq!(cache_control(&default, "/_fyrqo/app-abc.js").await, d::CACHE_IMMUTABLE);
    assert_eq!(cache_control(&default, "/assets/app-abc.js").await, d::CACHE_REVALIDATE);

    let _ = std::fs::remove_dir_all(dir);
}
