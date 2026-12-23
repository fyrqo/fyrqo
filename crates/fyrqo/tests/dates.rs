//! Compiled `new Date(value).toISOString()` (`fyrqo::js::date_iso`) gives what JavaScript gives, or throws where
//! this runtime can't repeat it (fixtures written by `scripts/gen-date-fixtures.ts`, held to the engine there).

use fyrqo::{Value, js::date_iso};

#[test]
fn strings_read_as_javascript_reads_them() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("fixtures/dates.json")).expect("fixtures/dates.json");
    let mut failures = Vec::new();
    for case in &cases {
        let input = case["input"].as_str().unwrap();
        let want = case["rust"].as_str().unwrap();
        let got = date_iso(&Value::str(input));
        let ok = match (want, &got) {
            ("invalid", Err(e)) => e.to_string() == "RangeError: Invalid time value",
            ("local", Err(e)) => e.to_string().contains("local time zone"),
            ("format", Err(e)) => e.to_string().contains("ECMAScript date-time string format"),
            (iso, Ok(v)) => v.to_js_string() == iso,
            _ => false,
        };
        if !ok {
            failures.push(format!("{input:?}: expected {want}, got {got:?}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn other_values_convert_as_the_date_constructor_does() {
    let iso = |v: Value| date_iso(&v).map(|s| s.to_js_string()).map_err(|e| e.to_string());
    // A number is a time, cut towards zero (TimeClip), never -0.
    assert_eq!(iso(Value::from(0)).unwrap(), "1970-01-01T00:00:00.000Z");
    assert_eq!(iso(Value::Number(1_733_659_200_123.0)).unwrap(), "2024-12-08T12:00:00.123Z");
    assert_eq!(iso(Value::Number(-1.5)).unwrap(), "1969-12-31T23:59:59.999Z");
    assert_eq!(iso(Value::Number(1.7)).unwrap(), "1970-01-01T00:00:00.001Z");
    assert_eq!(iso(Value::Number(-0.5)).unwrap(), "1970-01-01T00:00:00.000Z");
    assert_eq!(iso(Value::Number(8.64e15)).unwrap(), "+275760-09-13T00:00:00.000Z");
    assert_eq!(iso(Value::Number(-8.64e15)).unwrap(), "-271821-04-20T00:00:00.000Z");
    // `null` is 0 and `true` is 1; `undefined` is NaN.
    assert_eq!(iso(Value::Null).unwrap(), "1970-01-01T00:00:00.000Z");
    assert_eq!(iso(Value::Bool(true)).unwrap(), "1970-01-01T00:00:00.001Z");
    // An array reads as its text: `[2020]` is "2020", the year.
    assert_eq!(iso(Value::from(vec![2020])).unwrap(), "2020-01-01T00:00:00.000Z");
    assert_eq!(iso(Value::from(vec!["2026-12-12"])).unwrap(), "2026-12-12T00:00:00.000Z");
    for v in [
        Value::Undefined,
        Value::Number(f64::NAN),
        Value::Number(f64::INFINITY),
        Value::Number(8.64e15 + 1.0),
        Value::Number(-8.64e15 - 1.0),
    ] {
        assert_eq!(iso(v).unwrap_err(), "RangeError: Invalid time value");
    }
    // An object is "[object Object]": not a date.
    assert!(iso(Value::object([("a", Value::from(1))])).unwrap_err().starts_with("RangeError: Invalid time value"));
}
