//! Body codecs (RFC 0031 §6), as `packages/fyrqo/test/server/codecs.test.ts` checks them on the TS runtime: the same
//! negotiation cases (`fixtures/negotiation.json`), the same problem bytes, and the conformance checks.

use futures_executor::block_on;
use fyrqo::codec::{Codec, conformance, data};
use fyrqo::http_rules::negotiate;
use fyrqo::{App, Body, EndpointModule, Route, TestPlatform, Value};
use std::sync::Arc;

/// One JSON value per line, as the TS tests' codec. The attribute checks it is a `Codec` with `Default`.
#[fyrqo::codec("application/x-ndjson")]
#[derive(Default)]
struct Ndjson;

impl Codec for Ndjson {
    fn media_type(&self) -> &str {
        "application/x-ndjson"
    }
    fn decode(&self, body: &[u8]) -> Result<Value, String> {
        let text = String::from_utf8_lossy(body);
        let mut out = Vec::new();
        for (i, line) in text.split('\n').filter(|l| !l.is_empty()).enumerate() {
            let v: serde_json::Value = serde_json::from_str(line).map_err(|_| format!("line {} is not JSON", i + 1))?;
            out.push(Value::from(v));
        }
        Ok(Value::array(out))
    }
    fn encode(&self, data: &Value) -> Result<Vec<u8>, String> {
        let items = match data {
            Value::Array(a) => a.iter().cloned().collect(),
            v => vec![v.clone()],
        };
        Ok(items.iter().map(|v| format!("{}\n", v.to_json().unwrap_or_default())).collect::<String>().into_bytes())
    }
}

#[test]
fn negotiation_picks_what_the_ts_runtime_picks() {
    let all: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/negotiation.json")).expect("fixtures/negotiation.json");
    let offered: Vec<&str> = all["offered"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
    for c in all["cases"].as_array().unwrap() {
        let accept = c["accept"].as_str();
        let pick = c["pick"].as_i64().unwrap();
        let got = negotiate(accept, &offered).map_or(-1, |i| i64::try_from(i).unwrap());
        assert_eq!(got, pick, "Accept: {accept:?}");
    }
}

fn items_app(codecs: bool) -> App {
    let mut e = EndpointModule::default();
    e.handlers.insert(
        "GET".into(),
        fyrqo::app::handler_fn(|_ctx| async { Ok(data(Value::from(serde_json::json!([{ "n": 1 }, { "n": 2 }])))) }),
    );
    let mut r = Route::new("/data");
    r.endpoint = Some(e);
    let b = App::builder().route(r);
    let b = if codecs { b.codec(Arc::new(Ndjson)) } else { b };
    b.build().unwrap()
}

fn get(app: &App, accept: Option<&str>) -> (u16, String, String, String) {
    let mut b = http::Request::builder().uri("/data").header("host", "x");
    if let Some(a) = accept {
        b = b.header("accept", a);
    }
    let r = block_on(app.fetch(b.body(Body::Empty).unwrap(), Arc::new(TestPlatform::default())));
    let h = |n: &str| r.headers().get(n).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let (status, ty, vary) = (r.status().as_u16(), h("content-type"), h("vary"));
    let body = String::from_utf8(block_on(r.into_body().bytes(None)).unwrap().to_vec()).unwrap();
    (status, ty, vary, body)
}

#[test]
fn data_returned_is_written_by_accept() {
    let app = items_app(true);
    let (_, ty, vary, body) = get(&app, Some("application/x-ndjson"));
    assert_eq!(
        (ty.as_str(), vary.as_str(), body.as_str()),
        ("application/x-ndjson", "Accept", "{\"n\":1}\n{\"n\":2}\n")
    );
    let (_, ty, _, body) = get(&app, None);
    assert_eq!((ty.as_str(), body.as_str()), ("application/json; charset=utf-8", r#"[{"n":1},{"n":2}]"#));
    let (status, ty, vary, body) = get(&app, Some("application/json;q=0, application/x-ndjson;q=0"));
    assert_eq!((status, ty.as_str(), vary.as_str()), (406, "application/problem+json", "Accept"));
    // The bytes the TS runtime writes.
    assert_eq!(
        body,
        r#"{"type":"about:blank","title":"Not Acceptable","status":406,"detail":"Accept names none of the types sent here: application/json, application/x-ndjson."}"#
    );
}

#[test]
fn a_type_no_one_reads_and_a_body_that_does_not_decode() {
    let ops = |codecs: &[Arc<dyn Codec>], ty: &str, body: &str| {
        let parts = http::Request::builder().header("content-type", ty).body(()).unwrap().into_parts().0;
        fyrqo::codec::read(codecs, parts.headers.get("content-type").and_then(|v| v.to_str().ok()), body.as_bytes())
    };
    let codecs: Vec<Arc<dyn Codec>> = vec![Arc::new(Ndjson)];
    match ops(&codecs, "application/xml", "<x/>") {
        Some(fyrqo::codec::Read::Unsupported(r)) => {
            assert_eq!(r.status(), 415);
            let body = String::from_utf8(block_on(r.into_body().bytes(None)).unwrap().to_vec()).unwrap();
            assert_eq!(
                body,
                r#"{"type":"about:blank","title":"Unsupported Media Type","status":415,"detail":"Content-Type application/xml is not supported: send application/json, application/x-www-form-urlencoded, multipart/form-data, application/x-ndjson."}"#
            );
        }
        _ => panic!("expected a 415"),
    }
    assert!(matches!(
        ops(&codecs, "application/x-ndjson", "{\"n\":1}\nnope\n"),
        Some(fyrqo::codec::Read::Issue(m)) if m == "Invalid application/x-ndjson: line 2 is not JSON"
    ));
    // The built-in types are read as before.
    for ty in ["application/json", "text/plain", "application/octet-stream", "multipart/form-data; boundary=x", ""] {
        assert!(ops(&codecs, ty, "x").is_none(), "{ty}");
    }
}

#[test]
fn the_conformance_checks_pass_and_say_what_a_broken_codec_breaks() {
    let samples = [
        Value::from(serde_json::json!([{ "n": 1 }, "two", null, [3]])),
        Value::from(serde_json::json!([{ "deep": { "list": [1, 2] } }])),
    ];
    let failures = block_on(conformance::codec(Arc::new(Ndjson), &samples, b"{\"n\":1}\nnot json\n"));
    assert!(failures.is_empty(), "{:?}", failures.iter().map(|f| (f.check, &f.message)).collect::<Vec<_>>());

    /// Loses what it writes.
    struct Lossy;
    impl Codec for Lossy {
        fn media_type(&self) -> &str {
            "application/x-ndjson"
        }
        fn decode(&self, body: &[u8]) -> Result<Value, String> {
            Ndjson.decode(body)
        }
        fn encode(&self, _data: &Value) -> Result<Vec<u8>, String> {
            Ok(b"[]\n".to_vec())
        }
    }
    let failures = block_on(conformance::codec(Arc::new(Lossy), &samples, b"nope"));
    assert_eq!(failures.iter().map(|f| f.check).collect::<Vec<_>>(), vec![conformance::CHECKS[0]]);
}

#[test]
#[should_panic(expected = "is on a codec whose media_type() is")]
fn a_declared_type_must_be_the_codecs_own() {
    let _ = fyrqo::codec::declared("text/csv", Arc::new(Ndjson));
}
