//! `fyrqo::fmt` returns what the TS `fyrqo/fmt` returns (fixtures written by
//! `scripts/gen-fmt-fixtures.ts`).

use fyrqo::{Value, fmt};

#[test]
fn matches_the_typescript_package() {
    let cases: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("fixtures/fmt.json")).expect("fixtures/fmt.json");
    let mut failures = Vec::new();
    for case in &cases {
        let args: Vec<Value> = case["args"].as_array().unwrap().iter().cloned().map(Value::from).collect();
        let out = match case["call"].as_str().unwrap() {
            "number" => fmt::number(&args),
            "plural" => fmt::plural(&args),
            "toTime" => fmt::to_time(&args),
            "date" => fmt::date(&args),
            "bytes" => fmt::bytes(&args),
            other => panic!("unknown fmt function {other}"),
        }
        .unwrap();
        let got = match &out {
            Value::Number(n) if n.is_nan() => serde_json::Value::from("NaN"),
            v => v.to_json_value(),
        };
        if got != case["out"] {
            failures.push(format!("{}({:?}): expected {}, got {}", case["call"], case["args"], case["out"], got));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
