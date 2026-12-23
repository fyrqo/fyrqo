//! Response validation vectors shared with the TS runtime (`fixtures/responses.json`): an answer that breaks its
//! schema becomes the same problem bytes on both, and any other comes back as it was.

use futures_executor::block_on;
use fyrqo::schema::{Operation, check_response, is_json_type};
use fyrqo::{App, Method, TestPlatform, http, json};
use serde_json::Value as Json;
use std::collections::HashMap;
use std::sync::Arc;

fn cases() -> Vec<Json> {
    let all: Json = serde_json::from_str(include_str!("fixtures/responses.json")).expect("fixtures/responses.json");
    all["cases"].as_array().expect("cases").clone()
}

fn body(r: fyrqo::Response) -> String {
    let bytes = block_on(r.into_body().bytes(None)).expect("body");
    String::from_utf8(bytes.to_vec()).expect("utf-8")
}

#[test]
fn answers_like_the_ts_runtime() {
    for c in cases() {
        let name = c["name"].as_str().unwrap();
        let responses = serde_json::from_value(c["responses"].clone()).expect("responses");
        let op = Operation { responses: Some(responses), ..Operation::default() };
        let mut r = http::Response::new(fyrqo::Body::from(c["body"].as_str().unwrap().to_string()));
        *r.status_mut() = http::StatusCode::from_u16(u16::try_from(c["status"].as_u64().unwrap()).unwrap()).unwrap();
        r.headers_mut().insert("content-type", c["contentType"].as_str().unwrap().parse().unwrap());
        let out = block_on(check_response(&op, c["operation"].as_str().unwrap(), r));
        match c["problem"].as_str() {
            None => {
                assert_eq!(out.status().as_u16(), u16::try_from(c["status"].as_u64().unwrap()).unwrap(), "{name}");
                assert_eq!(body(out), c["body"].as_str().unwrap(), "{name}");
            }
            Some(problem) => {
                assert_eq!(out.status(), 500, "{name}");
                assert_eq!(out.headers()["content-type"], "application/problem+json", "{name}");
                assert_eq!(body(out), problem, "{name}");
            }
        }
    }
}

#[test]
fn an_operation_without_response_schemas_is_not_checked() {
    let r = http::Response::new(fyrqo::Body::from("{".to_string()));
    let out = block_on(check_response(&Operation::default(), "GET /", r));
    assert_eq!(out.status(), 200);
}

#[test]
fn json_media_types() {
    assert!(is_json_type(Some("application/json")));
    assert!(is_json_type(Some("Application/JSON; charset=utf-8")));
    assert!(is_json_type(Some("application/problem+json")));
    assert!(is_json_type(Some("application/vnd.api+json")));
    assert!(!is_json_type(Some("text/json")));
    assert!(!is_json_type(Some("application/jsonl")));
    assert!(!is_json_type(None));
}

/// `GET /api/n/[id]` answers `{ n: <id> }`, a string where the schema says number unless `id` is a number.
fn app(responses: bool) -> App {
    let schemas = serde_json::json!({
        "params": { "type": "object", "properties": { "id": { "type": "string" } } },
        "responses": { "200": { "type": "object", "properties": { "n": { "type": "number" } }, "required": ["n"] } }
    });
    let mut op: Operation = serde_json::from_value(schemas).unwrap();
    if !responses {
        op.responses = None;
    }
    App::builder()
        .api(Method::GET, "/api/n/[id]", |ctx| async move {
            let id = ctx.params.get("id").cloned().unwrap_or_default();
            Ok(match id.parse::<i64>() {
                Ok(n) => json(&serde_json::json!({ "n": n })),
                Err(_) => json(&serde_json::json!({ "n": id })),
            })
        })
        .operations(HashMap::from([("GET /api/n/[id]".to_string(), op)]))
        .build()
        .unwrap()
}

fn get(a: &App, method: &str, path: &str) -> (u16, String) {
    let r = http::Request::builder().method(method).uri(format!("http://site.test{path}")).body(fyrqo::Body::Empty);
    let res = block_on(a.fetch(r.unwrap(), Arc::new(TestPlatform { env: HashMap::new() })));
    (res.status().as_u16(), body(res))
}

#[test]
fn the_app_checks_endpoint_answers_when_operations_json_has_response_schemas() {
    let a = app(true);
    assert_eq!(get(&a, "GET", "/api/n/2"), (200, r#"{"n":2}"#.to_string()));
    let (status, out) = get(&a, "GET", "/api/n/two");
    assert_eq!(status, 500);
    assert_eq!(
        out,
        r#"{"type":"about:blank","title":"Internal Server Error","status":500,"detail":"The 200 response of GET /api/n/[id] does not match its schema.","errors":[{"path":"/n","message":"Expected number"}]}"#
    );
    // HEAD has no body to check.
    assert_eq!(get(&a, "HEAD", "/api/n/two").0, 200);
    // A production build writes no response schemas: answers go out unchecked.
    assert_eq!(get(&app(false), "GET", "/api/n/two"), (200, r#"{"n":"two"}"#.to_string()));
}

#[test]
fn a_file_is_sent_with_nosniff_unless_the_app_set_the_header() {
    // The same answers as `file()` in `packages/fyrqo/test/openapi/data-client.test.ts`.
    let sent = |status: u16, own: &'static [(&'static str, &'static str)], method: &str, ask: (&str, &str)| {
        let a = App::builder()
            .api(Method::GET, "/file", move |ctx| async move {
                let mut r = http::Response::new(fyrqo::Body::from("<b>file"));
                *r.status_mut() = http::StatusCode::from_u16(status).unwrap();
                for (name, value) in own {
                    r.headers_mut().insert(*name, value.parse().unwrap());
                }
                let options = fyrqo::Value::object([("range", fyrqo::Value::Bool(true)), ("etag", "\"v1\"".into())]);
                Ok(fyrqo::download::file(&ctx, r, &options))
            })
            .build()
            .unwrap();
        let r = http::Request::builder().method(method).uri("http://site.test/file").header(ask.0, ask.1);
        let res = block_on(a.fetch(r.body(fyrqo::Body::Empty).unwrap(), Arc::new(TestPlatform::default())));
        let sniff = res.headers().get("x-content-type-options").map(|v| v.to_str().unwrap().to_string());
        (res.status().as_u16(), sniff)
    };
    let nosniff = || Some("nosniff".to_string());
    let any = ("accept", "*/*");
    assert_eq!(sent(200, &[], "GET", any), (200, nosniff()));
    assert_eq!(sent(200, &[], "HEAD", any), (200, nosniff()));
    assert_eq!(sent(200, &[], "GET", ("range", "bytes=1-2")), (206, nosniff()));
    assert_eq!(sent(200, &[], "GET", ("range", "bytes=99-")), (416, nosniff()));
    assert_eq!(sent(200, &[], "GET", ("if-none-match", "\"v1\"")), (304, nosniff()));
    // Encoded by the app: its body goes as it is, the header with it.
    assert_eq!(sent(200, &[("content-encoding", "identity")], "GET", any), (200, nosniff()));
    assert_eq!(sent(200, &[("x-content-type-options", "off")], "GET", any), (200, Some("off".to_string())));
    // Anything but a file's own answer passes through.
    assert_eq!(sent(404, &[], "GET", any), (404, None));
}
