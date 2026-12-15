//! `server.static.etag` and `server.static.lastModified`: a static file's validators, each with a switch (RFC 0020).
//! `Last-Modified` is on by default, the `ETag` opt-in (RFC 0031). Off means the header is not sent and the
//! request's is not answered.

use fyrqo::{App, Body, Request};
use fyrqo_server::{ServeOptions, Server};
use std::sync::Arc;

fn server(options: &serde_json::Value) -> Server {
    Server::new(Arc::new(App::builder().build().unwrap()), ServeOptions::from_json(&options.to_string()).unwrap())
}

fn get(headers: &[(&str, &str)]) -> Request {
    let mut b = http::Request::builder().method("GET").uri("/notes.txt").header("host", "ok.test");
    for (k, v) in headers {
        b = b.header(*k, *v);
    }
    b.body(Body::Empty).unwrap()
}

#[tokio::test]
async fn a_static_files_validators_can_be_turned_off() {
    let dir = std::env::temp_dir().join(format!("fyrqo-validators-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("notes.txt"), "0123456789").unwrap();
    let at = dir.to_string_lossy();

    // `etag: true`: both headers, and a 304 for either.
    let on = server(&serde_json::json!({ "static": { "dir": at, "etag": true } }));
    let r = on.fetch(get(&[]), None).await;
    let tag = r.headers()["etag"].to_str().unwrap().to_string();
    let date = r.headers()["last-modified"].to_str().unwrap().to_string();
    assert_eq!(on.fetch(get(&[("if-none-match", &tag)]), None).await.status(), 304);
    assert_eq!(on.fetch(get(&[("if-modified-since", &date)]), None).await.status(), 304);
    assert_eq!(on.fetch(get(&[("range", "bytes=0-3"), ("if-range", &date)]), None).await.status(), 206);

    // By default, no ETag: the date still works.
    let dated = server(&serde_json::json!({ "static": { "dir": at } }));
    let r = dated.fetch(get(&[("if-none-match", &tag)]), None).await;
    assert_eq!(r.status(), 200);
    assert!(!r.headers().contains_key("etag"));
    assert!(r.headers().contains_key("last-modified"));
    assert_eq!(dated.fetch(get(&[("if-modified-since", &date)]), None).await.status(), 304);

    // Both off: neither header, no 304, and `If-Range` never holds, so a range gets the whole file.
    let off = server(&serde_json::json!({ "static": { "dir": at, "etag": false, "lastModified": false } }));
    let r = off.fetch(get(&[("if-none-match", &tag), ("if-modified-since", &date)]), None).await;
    assert_eq!(r.status(), 200);
    assert!(!r.headers().contains_key("etag"));
    assert!(!r.headers().contains_key("last-modified"));
    assert_eq!(off.fetch(get(&[("range", "bytes=0-3"), ("if-range", &date)]), None).await.status(), 200);
    assert_eq!(off.fetch(get(&[("range", "bytes=0-3")]), None).await.status(), 206);

    let _ = std::fs::remove_dir_all(dir);
}
