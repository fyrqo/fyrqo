//! The values and the answers, without a Bun: `crates/fyrqo-server/tests/beside.rs` has both sides at work.

use super::values::{Reader, Unread, request};
use super::*;
use crate::js::own_properties;
use std::sync::Arc;

/// The bytes of `v` alone.
fn written(v: &Value) -> Result<Vec<u8>> {
    let id = "a.ts#slug";
    // Before it are the id with its length, and how many arguments.
    Ok(request(id, std::slice::from_ref(v))?.split_off(4 + id.len() + 4))
}

fn read_back(bytes: &[u8]) -> Value {
    Reader::new(bytes).whole().unwrap_or_else(|_| panic!("{bytes:?} is no value"))
}

#[derive(serde::Deserialize)]
struct Row {
    name: String,
    value: serde_json::Value,
    bytes: String,
}

#[test]
fn both_runtimes_write_the_same_bytes() {
    let table: Vec<Row> =
        serde_json::from_str(include_str!("../../../../packages/fyrqo/test/spec/fixtures/beside.json")).unwrap();
    assert!(table.len() > 25);
    for Row { name, value, bytes } in table {
        let value = crate::serial::parse(&value).unwrap();
        let hex: String = written(&value).unwrap().iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, bytes, "{name}");
        let raw: Vec<u8> =
            (0..bytes.len()).step_by(2).map(|i| u8::from_str_radix(&bytes[i..i + 2], 16).unwrap()).collect();
        assert_eq!(written(&read_back(&raw)).unwrap(), raw, "{name}");
    }
}

#[test]
fn the_fields_go_in_the_order_javascript_has_them() {
    let v = Value::object([("b", 1), ("2", 2), ("a", 3), ("1", 4)].map(|(k, n)| (k, Value::from(n))));
    let Value::Object(back) = read_back(&written(&v).unwrap()) else { panic!("an object") };
    assert_eq!(own_properties(&back).map(|(k, _)| k.as_str()).collect::<Vec<_>>(), ["1", "2", "b", "a"]);
    assert_eq!(back.keys().collect::<Vec<_>>(), ["1", "2", "b", "a"]);
}

#[test]
fn every_nan_is_the_same_and_two_references_become_two_copies() {
    let nan = Value::Number(f64::from_bits(0xfff8_0000_0000_0001));
    assert_eq!(written(&nan).unwrap(), written(&Value::Number(f64::NAN)).unwrap());
    let shared = Value::array(vec![Value::from(1)]);
    let Value::Array(back) = read_back(&written(&Value::array(vec![shared.clone(), shared])).unwrap()) else {
        panic!("a list")
    };
    let [Value::Array(a), Value::Array(b)] = &back[..] else { panic!("two lists") };
    assert!(!Arc::ptr_eq(a, b));
}

#[test]
fn what_is_not_plain_data_is_refused_with_its_place() {
    let file = crate::js::File {
        name: "a.png".into(),
        content_type: "image/png".into(),
        last_modified: 0.0,
        bytes: bytes::Bytes::new(),
    };
    let refused = [
        (Value::html("<b>"), "a rendered element"),
        (Value::Promise(crate::js::Promise::new(async { Ok(Value::Null) })), "a Promise"),
        (Value::File(Arc::new(file)), "a File"),
        (answers::caught(crate::other("no")), "an Error"),
        (answers::caught(crate::error(404, "no")), "an Error"),
        (answers::caught(crate::redirect("/", 303)), "a Response"),
        (crate::Url::new("http", "acme.test", "/").to_value(), "a URL"),
    ];
    for (value, what) in refused {
        let end = "only plain data goes from Rust to JavaScript";
        let e = request("a.ts#slug", &[Value::Null, value.clone()]).unwrap_err();
        assert_eq!(e.to_string(), format!("TypeError: slug() was given {what} as argument 2: {end}"));
        let inside = Value::object([("rows", Value::array(vec![Value::from(1), value]))]);
        let e = request("a.ts#slug", &[inside]).unwrap_err();
        assert_eq!(e.to_string(), format!("TypeError: slug() was given {what} as argument 1, at .rows[1]: {end}"));
    }
}

#[test]
fn an_expression_is_named_by_its_file() {
    let e = request("src/routes/x/+page.tsx#0", &[Value::html("<b>")]).unwrap_err().to_string();
    assert!(
        e.starts_with("TypeError: the JavaScript of src/routes/x/+page.tsx was given a rendered element as"),
        "{e}"
    );
}

#[test]
fn a_value_too_deep_or_too_large_is_an_error() {
    let deep = (0..100_000).fold(Value::Null, |v, _| Value::array(vec![v]));
    let e = written(&deep).unwrap_err().to_string();
    assert_eq!(e, "RangeError: slug() was given a value that is nested too deep as argument 1");
    let bytes: Vec<u8> = [6, 1, 0, 0, 0].repeat(100_000).into_iter().chain([1]).collect();
    assert!(matches!(Reader::new(&bytes).whole(), Err(Unread::Deep)));
    let large = Value::str("a".repeat(20 << 20));
    let e = written(&Value::array(vec![large.clone(), large])).unwrap_err().to_string();
    assert_eq!(e, "RangeError: slug() was given more than 32 MiB");
    // One list, many times over: it ends at the limit, not after all of it.
    let wide = (0..40).fold(Value::array(vec![Value::Null]), |v, _| Value::array(vec![v.clone(), v]));
    assert_eq!(written(&wide).unwrap_err().to_string(), "RangeError: slug() was given more than 32 MiB");
}

#[test]
fn bytes_that_are_no_value_are_an_error() {
    let good = written(&Value::object([("a", Value::array(vec![Value::from(1), Value::str("é")]))])).unwrap();
    for end in 0..good.len() {
        assert!(Reader::new(&good[..end]).whole().is_err(), "{end}");
    }
    let wrong: [&[u8]; 5] = [&[8], &[1, 1], &[5, 1, 0, 0, 0, 0xff], &[6, 255, 255, 255, 255, 1], &[7, 1, 0, 0, 0, 1]];
    for bytes in wrong {
        assert!(Reader::new(bytes).whole().is_err(), "{bytes:?}");
    }
    // Any single byte changed gives a value or an error, never a panic.
    for i in 0..good.len() {
        for byte in 0..=255 {
            let mut bytes = good.clone();
            bytes[i] = byte;
            let _ = Reader::new(&bytes).whole();
        }
    }
}

fn answer(how: u8, value: &Value) -> Result<Value> {
    let bytes = [vec![how], written(value).unwrap()].concat();
    read(&bytes).unwrap_or_else(|_| panic!("no answer"))
}

#[test]
fn an_answer_is_what_the_function_did() {
    assert_eq!(answer(answered::VALUE, &Value::from(1)).unwrap().to_number(), 1.0);
    let said = |status: f64| Value::object([("status", Value::from(status)), ("message", Value::str("No"))]);
    assert!(
        matches!(answer(answered::THROWN, &said(403.0)), Err(Error::Http { status: 403, message }) if message == "No")
    );
    let e = answer(answered::THROWN, &said(-5.0)).unwrap_err().to_string();
    assert_eq!(e, "RangeError: The status of a response is 200 to 599, not -5");
    // A returned one is no error for a `catch` on the way.
    let returned = answer(answered::RETURNED, &said(403.0)).unwrap();
    assert!(matches!(answers::given(returned), Err(answers::Exit::Returned(Error::Http { status: 403, .. }))));

    let header = |name: &str, value: &str| Value::array(vec![Value::str(name), Value::str(value)]);
    let headers =
        Value::array(vec![header("location", "/new"), header("set-cookie", "a=1"), header("set-cookie", "b=2")]);
    let moved = Value::object([("status", Value::from(308)), ("headers", headers)]);
    let Err(Error::Response(r)) = answer(answered::THROWN, &moved) else { panic!("a response") };
    assert_eq!((r.status().as_u16(), &r.headers()["location"]), (308, &http::HeaderValue::from_static("/new")));
    assert_eq!(r.headers().get_all("set-cookie").iter().count(), 2);
    assert!(r.body().is_empty());
}

#[test]
fn an_error_keeps_its_name_and_message() {
    let failed = |name: &str, message: &str| {
        let said = Value::object([("name", Value::str(name)), ("message", Value::str(message))]);
        answers::caught(answer(answered::FAILED, &said).unwrap_err())
    };
    for (name, message) in [("Error", "no slug"), ("TypeError", ""), ("ParseError", "line 1\nline 2"), ("", "a")] {
        let e = failed(name, message);
        assert_eq!((e.get("name").to_js_string(), e.get("message").to_js_string()), (name.into(), message.into()));
    }
    // Names that a program makes up without an end are not all kept.
    let long = "x".repeat(1000);
    assert_eq!(failed(&long, "a").get("name").to_js_string(), "Error");
    for i in 0..crate::defaults::BESIDE_ERROR_NAMES {
        failed(&format!("Made{i}"), "a");
    }
    assert_eq!(failed("OneMore", "a").get("name").to_js_string(), "Error");
    assert_eq!(failed("ParseError", "a").get("name").to_js_string(), "ParseError");
}

#[test]
fn a_host_without_javascript_says_so() {
    let platform = Arc::new(crate::TestPlatform::default());
    let call = Box::pin(call("src/lib/slug.ts#slug", vec![Value::from(1)]));
    let e = futures_executor::block_on(crate::platform::scope(platform, call)).unwrap_err().to_string();
    assert_eq!(
        e,
        "src/lib/slug.ts#slug is JavaScript, and this server runs none: only fyrqo-server on Linux and macOS does"
    );
}
