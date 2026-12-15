//! The serialized form's fixtures, shared with the TS tests (`packages/fyrqo/test/spec/fixtures/serial.json`):
//! the Rust runtime writes the same bytes for the same value.

use fyrqo::js::Value;
use fyrqo::serial::{parse, stringify};

/// The values the fixtures name (`build: "both"`), made here as the TS tests make theirs.
fn built(name: &str) -> Option<Value> {
    Some(match name {
        "undefined alone" => Value::Undefined,
        "-0 alone" => Value::Number(-0.0),
        "values JSON has no node for" => Value::array(vec![
            Value::Undefined,
            Value::Number(f64::NAN),
            Value::Number(f64::INFINITY),
            Value::Number(f64::NEG_INFINITY),
            Value::Number(-0.0),
        ]),
        "one array in two places" => {
            let shared = Value::array(vec![Value::str("a")]);
            Value::object([("x", shared.clone()), ("y", shared)])
        }
        _ => return None,
    })
}

#[test]
fn writes_the_fixtures_bytes() {
    let text = include_str!("../../../packages/fyrqo/test/spec/fixtures/serial.json");
    let fixtures: serde_json::Value = serde_json::from_str(text).unwrap();
    let mut checked = 0;
    for case in fixtures["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let encoded = case["encoded"].as_str().unwrap();
        let value = if let Some(json) = case.get("json") {
            Value::from(json.clone())
        } else if case["build"] == "both" {
            built(name).unwrap_or_else(|| panic!("no value for {name}"))
        } else {
            continue;
        };
        assert_eq!(stringify(&value).unwrap(), encoded, "{name}");
        checked += 1;
    }
    assert_eq!(checked, 11);
}

/// A `session` store's copy is read back (RFC 0016): every fixture a `Value` can hold reads to the value it was
/// written from, and the others (dates, maps, sets, holes, cycles) are an error, never a different value.
#[test]
fn reads_the_fixtures_back() {
    let text = include_str!("../../../packages/fyrqo/test/spec/fixtures/serial.json");
    let fixtures: serde_json::Value = serde_json::from_str(text).unwrap();
    let (mut read, mut refused) = (0, 0);
    for case in fixtures["cases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let form: serde_json::Value = serde_json::from_str(case["encoded"].as_str().unwrap()).unwrap();
        if case.get("json").is_some() || case["build"] == "both" {
            let back = parse(&form).unwrap_or_else(|e| panic!("{name}: {e}"));
            assert_eq!(stringify(&back).unwrap(), case["encoded"].as_str().unwrap(), "{name}");
            read += 1;
        } else {
            assert!(parse(&form).is_err(), "{name}");
            refused += 1;
        }
    }
    assert_eq!((read, refused), (11, 6));
}
