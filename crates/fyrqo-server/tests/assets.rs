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

#[tokio::test]
async fn a_file_is_compressed_once_however_its_url_is_written() {
    let dir = std::env::temp_dir().join(format!("fyrqo-assets-once-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("_fyrqo")).unwrap();
    let script = "console.log(1)//".repeat(600);
    std::fs::write(dir.join("_fyrqo/app-abc.js"), &script).unwrap();
    let s = server(&serde_json::json!({
        "static": { "dir": dir.to_string_lossy(), "dotfiles": true },
        "compression": true,
    }));
    let mut copies = Vec::new();
    let spellings = ["app-abc.js", "%61pp-abc.js", "a%70p-abc.js", "./app-abc.js", "././app-abc.js"];
    for path in spellings.map(String::from).into_iter().chain((0..20).map(|n| format!("app-abc.js?{n}"))) {
        let mut request = get(&format!("/_fyrqo/{path}"));
        request.headers_mut().insert("accept-encoding", "gzip".parse().unwrap());
        let r = s.fetch(request, None).await;
        assert_eq!((r.status().as_u16(), r.headers()["content-encoding"].to_str().unwrap()), (200, "gzip"), "{path}");
        let Body::Full(bytes) = r.into_body() else { panic!("{path}: a whole body") };
        copies.push(bytes);
    }
    // Not only equal: the very same bytes in memory, which nobody compressed again.
    assert!(copies.iter().all(|c| c.as_ptr() == copies[0].as_ptr()));
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test]
async fn the_well_known_folder_is_not_hidden_and_a_dotfile_in_it_is() {
    let dir = std::env::temp_dir().join(format!("fyrqo-assets-known-{}", std::process::id()));
    for folder in [".well-known/.git", "docs/.well-known"] {
        std::fs::create_dir_all(dir.join(folder)).unwrap();
    }
    let served = [".well-known/security.txt"];
    let hidden = [".env", ".well-known/.env", ".well-known/.git/config", "docs/.well-known/security.txt"];
    for file in served.iter().chain(&hidden) {
        std::fs::write(dir.join(file), "x").unwrap();
    }
    let s = server(&serde_json::json!({ "static": { "dir": dir.to_string_lossy() } }));
    for file in served {
        assert_eq!(text(&s, &format!("/{file}")).await, (200, "x".into()), "{file}");
    }
    for file in hidden {
        assert_eq!(text(&s, &format!("/{file}")).await.0, 404, "{file}");
    }
    let _ = std::fs::remove_dir_all(dir);
}

/// The same cases as `packages/fyrqo/test/serve/static.test.ts`: a page's name is not looked for on the disk.
#[cfg(unix)]
#[tokio::test]
async fn a_server_knows_what_its_folder_held_when_it_started() {
    let [dir, elsewhere] =
        ["names", "shared"].map(|name| std::env::temp_dir().join(format!("fyrqo-held-{name}-{}", std::process::id())));
    let write = |file: &str| {
        let file_at = dir.join(file);
        std::fs::create_dir_all(file_at.parent().unwrap()).unwrap();
        std::fs::write(file_at, file).unwrap();
    };
    for file in ["about.html", "docs/intro.html", "LICENSE", "_fyrqo/a-1.js"] {
        write(file);
    }
    std::fs::create_dir_all(&elsewhere).unwrap();
    std::os::unix::fs::symlink(&elsewhere, dir.join("shared")).unwrap();
    let s = server(&serde_json::json!({ "static": { "dir": dir.to_string_lossy() } }));
    for (path, file) in [("/about", "about.html"), ("/docs/intro", "docs/intro.html"), ("/LICENSE", "LICENSE")] {
        assert_eq!(text(&s, path).await, (200, file.into()), "{path}");
    }
    // Written later: served where the name says that it is a file, or where names come later.
    for file in ["news.html", "_fyrqo/b-2.js", ".well-known/acme-challenge/token"] {
        write(file);
        assert_eq!(text(&s, &format!("/{file}")).await, (200, file.into()), "{file}");
    }
    std::fs::write(elsewhere.join("NOTICE"), "NOTICE").unwrap();
    assert_eq!(text(&s, "/shared/NOTICE").await, (200, "NOTICE".into()));
    // A page is the build's: this server was started before it.
    assert_eq!(text(&s, "/news").await.0, 404);
    for folder in [dir, elsewhere] {
        let _ = std::fs::remove_dir_all(folder);
    }
}

/// What `target` answers: the status, and the body of a file.
async fn text(s: &Server, target: &str) -> (u16, String) {
    let r = s.fetch(get(target), None).await;
    let status = r.status().as_u16();
    let body = r.into_body().bytes(None).await.unwrap();
    (status, String::from_utf8_lossy(&body).into_owned())
}

/// The same cases as `packages/fyrqo/test/serve/static.test.ts`.
#[tokio::test]
async fn a_file_is_found_by_its_address_however_that_is_escaped() {
    let dir = std::env::temp_dir().join(format!("fyrqo-names-{}", std::process::id()));
    for file in [
        "about.html",
        "ar/حول.html",
        "items/a b.html",
        "items/a%3Ab.html",
        "items/a%2Fb.html",
        "items/a/b.html",
        "items/a%3Ab.txt",
        "items/list #1.html",
        "résumé #1.pdf",
    ] {
        let path = dir.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, file).unwrap();
    }
    let at = dir.to_string_lossy();
    let s = server(&serde_json::json!({ "static": { "dir": at, "headers": [
        { "path": "/ar/حول", "set": { "x-called": "1" } },
        { "path": "/ar/%D8%AD%D9%88%D9%84", "set": { "x-address": "1" } },
        { "path": "/items/a%3Ab", "set": { "x-address": "1" } },
        { "path": "/items/list", "set": { "x-other": "1" } },
    ] } }));
    for (target, file) in [
        ("/about", "about.html"),
        ("/ar/%D8%AD%D9%88%D9%84", "ar/حول.html"),
        ("/ar/%d8%ad%d9%88%d9%84", "ar/حول.html"),
        ("/items/a%20b", "items/a b.html"),
        ("/items/%61%20b.html", "items/a b.html"),
        ("/items/a%3Ab", "items/a%3Ab.html"),
        ("/items/a%3ab.txt", "items/a%3Ab.txt"),
        ("/items/list%20%231", "items/list #1.html"),
        ("/r%C3%A9sum%C3%A9%20%231.pdf", "résumé #1.pdf"),
        // An escaped slash is part of a name first, then a folder.
        ("/items/a%2Fb", "items/a%2Fb.html"),
        ("/items/a/b", "items/a/b.html"),
        ("/items%2Fa%20b", "items/a b.html"),
        ("/./about", "about.html"),
        ("/ar/../items/%2E/a%20b", "items/a b.html"),
    ] {
        assert_eq!(text(&s, target).await, (200, file.to_string()), "{target}");
    }
    // A header rule names a file as it is called, or by its address.
    for (target, names) in [
        ("/ar/%d8%ad%d9%88%d9%84", vec!["x-address", "x-called"]),
        ("/items/a%3Ab", vec!["x-address"]),
        ("/about", vec![]),
    ] {
        let r = s.fetch(get(target), None).await;
        let mut sent: Vec<&str> = r.headers().keys().map(|k| k.as_str()).filter(|k| k.starts_with("x-")).collect();
        sent.sort_unstable();
        assert_eq!(sent, names, "{target}");
    }
    let always = server(&serde_json::json!({ "static": { "dir": at, "trailingSlash": "always" } }));
    assert_eq!(text(&always, "/ar/%D8%AD%D9%88%D9%84/").await.1, "ar/حول.html");
    let moved = always.fetch(get("/items/a%3Ab?x=1"), None).await;
    assert_eq!(moved.headers()["location"], "/items/a%3Ab/?x=1");
    let _ = std::fs::remove_dir_all(dir);
}
