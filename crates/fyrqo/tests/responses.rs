//! Response validation vectors shared with the TS runtime (`fixtures/responses.json`): an answer that breaks its
//! schema becomes the same problem bytes on both, and any other comes back as it was.

use futures_executor::block_on;
use fyrqo::schema::{Operation, check_response, is_json_type};
use fyrqo::{App, Body, Ctx, Error, Method, Response, TestPlatform, Value, bridge, http, json, response};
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

/// The ways compiled code sets a header: `ctx.setHeader()`, `response.headers.set()`, and the `headers` of `json()` and
/// `new Response()`, as an object and as pairs.
const WAYS: [&str; 5] = ["ctx", "set", "json", "response", "pairs"];

fn answer(ctx: &Ctx, way: &str, name: &str, value: &str) -> fyrqo::Result<Response> {
    let headers = match way {
        "pairs" => Value::array(vec![Value::array(vec![name.into(), value.into()])]),
        _ => Value::object([(name, Value::from(value))]),
    };
    let init = Value::object([("headers", headers)]);
    let mut r = fyrqo::text("ok", 200);
    match way {
        "ctx" => ctx.try_set_header(name, value)?,
        "set" => bridge::set_header(&mut r, name, value)?,
        "json" => return bridge::json_response(&"ok".into(), &init),
        _ => return bridge::response(&"ok".into(), &init),
    }
    Ok(r)
}

#[test]
fn a_header_is_sent_as_on_the_ts_runtime_however_it_is_set() {
    let values = [("Café", &b"Caf\xe9"[..]), (" padded \r\n", b"padded"), ("a\tb", b"a\tb"), ("", b"")];
    for (way, (value, bytes)) in WAYS.into_iter().flat_map(|way| values.map(|v| (way, v))) {
        let handler = move |ctx: Arc<Ctx>| async move { answer(&ctx, way, "X-Title", value) };
        let app = App::builder().api(Method::GET, "/", handler).build().unwrap();
        let request = http::Request::get("http://site.test/").body(Body::Empty).unwrap();
        let sent = block_on(app.fetch(request, Arc::new(TestPlatform::default())));
        assert_eq!(sent.headers().get("x-title").map(|v| v.as_bytes()), Some(bytes), "{way}: {value:?}");
    }
    // What the response had by itself gives way, and a name may come again.
    let pairs = [("content-type", "text/csv"), ("x-a", "1"), ("x-a", "2")];
    let pairs = pairs.map(|(k, v)| Value::array(vec![k.into(), v.into()]));
    let init = Value::object([("headers", Value::array(pairs.to_vec()))]);
    let sent = bridge::json_response(&"ok".into(), &init).unwrap();
    let all = |name: &str| sent.headers().get_all(name).iter().map(|v| v.to_str().unwrap()).collect::<Vec<_>>();
    assert_eq!((all("content-type"), all("x-a")), (vec!["text/csv"], vec!["1", "2"]));
}

#[test]
fn a_header_or_a_status_that_cannot_be_sent_is_an_error() {
    let file = ("content-disposition", "attachment; filename=\"日本.html\"");
    let why = "TypeError: The value of the header content-disposition has a character that no header can hold: '日'";
    let ctx = Ctx::detached();
    for way in WAYS {
        assert_eq!(answer(&ctx, way, file.0, file.1).unwrap_err().to_string(), why, "{way}");
        for (name, value) in [("x-a", "😀"), ("x-a", "a\nb"), ("x-a", "a\0b"), ("x y", "a"), ("é", "a"), ("", "a")] {
            let refused = answer(&ctx, way, name, value);
            assert!(matches!(refused, Err(Error::Thrown { name: "TypeError", .. })), "{way}: {name:?}: {value:?}");
        }
    }
    let sent = |status: Value| {
        let sent = bridge::response(&"ok".into(), &Value::object([("status", status)]));
        sent.map(|r| r.status().as_u16()).map_err(|e| e.to_string())
    };
    for (status, code) in [(Value::Undefined, 200), (201.into(), 201), (599.5.into(), 599), ("404".into(), 404)] {
        assert_eq!(sent(status), Ok(code));
    }
    for status in [-1.0, 0.0, 99.0, 199.0, 600.0, 1000.0, 65_736.0, f64::NAN] {
        assert!(sent(status.into()).is_err_and(|e| e.starts_with("RangeError: ")), "{status}");
    }
}

#[test]
fn a_status_without_a_body_is_sent_without_one() {
    let sent = |way: &'static str, status: u16| {
        let handler = move |_| async move {
            let init = Value::object([("status", f64::from(status).into())]);
            match way {
                "json" => bridge::json_response(&"ok".into(), &init),
                "text" => bridge::response(&"ok".into(), &init),
                _ => Ok(fyrqo::text("ok", status)), // a crate's own
            }
        };
        let app = App::builder().api(Method::GET, "/", handler).build().unwrap();
        let request = http::Request::get("http://site.test/").body(Body::Empty).unwrap();
        let sent = block_on(app.fetch(request, Arc::new(TestPlatform::default())));
        let typed = sent.headers().contains_key("content-type");
        (sent.status().as_u16(), typed, body(sent))
    };
    for status in [204, 205, 304] {
        assert_eq!(sent("json", status), (status, true, String::new()));
        assert_eq!(sent("text", status), (status, false, String::new()));
        assert_eq!(sent("crate", status).2, "", "{status}");
    }
    assert_eq!(sent("json", 201), (201, true, "\"ok\"".to_string()));
    assert_eq!(sent("text", 404), (404, true, "ok".to_string()));
}

#[test]
fn a_redirect_escapes_its_address_and_refuses_a_line_break() {
    let escaped = "/%E6%97%A5%E6%9C%AC?q=caf%C3%A9&r=%2F";
    for (to, sent) in [("/a", "/a"), (" /a\n", "/a"), ("/日本?q=café&r=%2F", escaped)] {
        assert_eq!(response::try_redirect(to, 303).unwrap().headers()["location"], sent);
    }
    assert!(matches!(fyrqo::redirect("/a\nb", 303), Error::Thrown { name: "TypeError", .. }));
    assert_eq!(response::redirect("/a\nb", 303).status(), 500);
}
