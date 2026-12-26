//! Recursive schemas: the time of a check follows the size of the value, whatever its branches do. The cases are
//! shared with the TypeScript runtime (`packages/fyrqo/test/openapi/recursion.test.ts`).
use fyrqo::{Value, schema::validate};
use serde_json::{Value as Json, json};
use std::time::{Duration, Instant};

/// Far more than any case needs, also in a debug build. A check that looks at a branch again on each level takes
/// minutes.
const LIMIT: Duration = Duration::from_secs(2);

fn put(around: &Json, inner: &Json) -> Json {
    match around {
        Json::String(s) if s == "$" => inner.clone(),
        Json::Array(a) => a.iter().map(|x| put(x, inner)).collect(),
        Json::Object(o) => o.iter().map(|(k, x)| (k.clone(), put(x, inner))).collect(),
        x => x.clone(),
    }
}

fn timed(schema: &Json, input: Json) -> (Value, Json) {
    let input = Value::from(input);
    let start = Instant::now();
    let (value, issues) = validate(schema, &input, "", false);
    assert!(start.elapsed() < LIMIT, "{:?} for {schema}", start.elapsed());
    (value, issues.iter().map(|i| json!({ "path": i.path, "message": i.message })).collect())
}

#[test]
fn shared_cases() {
    let fixture: Json = serde_json::from_str(include_str!("fixtures/recursion.json")).unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        for (i, v) in case["values"].as_array().unwrap().iter().enumerate() {
            let mut input = v["leaf"].clone();
            for _ in 0..v["times"].as_u64().unwrap() {
                input = put(&v["around"], &input);
            }
            let (value, issues) = timed(&case["schema"], input);
            assert_eq!(issues, v["issues"], "{} {i}", case["name"]);
            if let Some(text) = v["value"].as_str() {
                assert_eq!(value.to_json().as_deref(), Some(text), "{} {i}", case["name"]);
            }
        }
    }
}

fn rules(kind: &str) -> Vec<Json> {
    let fixture: Json = serde_json::from_str(include_str!("fixtures/schema-rules.json")).unwrap();
    fixture[kind].as_array().unwrap().clone()
}

#[test]
fn a_reference_that_never_goes_into_a_value_is_refused() {
    for schema in rules("endless") {
        for value in [json!("x"), json!({ "a": [{}] })] {
            let (_, issues) = timed(&schema, value);
            assert_eq!(issues[0]["message"], "Schema depth exceeded", "{schema}");
        }
    }
}

#[test]
fn a_rule_that_is_not_checked_is_refused_by_name() {
    let run = |case: &Json| {
        let key = case[0].as_str().unwrap();
        let (_, issues) = validate(&json!({ key: case[1] }), &Value::from(json!({ "a": 1 })), "", false);
        (format!("Unsupported JSON Schema keyword or value: {key}"), issues)
    };
    for case in rules("unsupported") {
        let (message, issues) = run(&case);
        assert_eq!(issues.iter().map(|i| &i.message).collect::<Vec<_>>(), [&message]);
    }
    for case in rules("idle") {
        assert_eq!(run(&case).1, [], "{case}");
    }
}

/// The same numbers for a seed on each run.
struct Random(u32);

impl Random {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0 as usize % n
    }
    fn some<T>(&mut self, mut make: impl FnMut(&mut Self) -> T) -> Vec<T> {
        (0..=self.below(3)).map(|_| make(self)).collect()
    }
}

/// A schema with references to `A`, `B` and `C`. `inside` a list or object it may recurse.
fn any_schema(r: &mut Random, size: u32, inside: bool) -> Json {
    if inside && r.below(9) < 4 {
        return json!({ "$ref": format!("#/$defs/{}", ["A", "B", "C"][r.below(3)]) });
    }
    if size == 0 {
        return match r.below(3) {
            0 => json!({ "type": "integer", "minimum": 1 }),
            1 => json!({ "type": ["string", "null"], "maxLength": 1 }),
            _ => json!({ "const": "x" }),
        };
    }
    let child = |r: &mut Random, inside| any_schema(r, size - 1, inside);
    let branches = ["anyOf", "oneOf", "allOf"][r.below(3)];
    match r.below(4) {
        0 => json!({ "type": "array", "items": child(r, true) }),
        1 => json!({ branches: r.some(|r| child(r, inside)) }),
        2 => json!({ "properties": { "a": child(r, true), "b": child(r, true) }, "not": child(r, inside) }),
        _ => json!({
            "type": "object",
            "properties": { "a": child(r, true), "b": child(r, true) },
            branches: r.some(|r| child(r, inside)),
        }),
    }
}

/// A value of at most `room` lists and objects, one inside another up to `depth`.
fn any_value(r: &mut Random, depth: usize, room: &mut usize) -> Json {
    if depth == 0 || *room == 0 {
        return [json!("x"), json!("yy"), json!(1), json!(0), json!(null)][r.below(5)].clone();
    }
    *room -= 1;
    let mut less = |r: &mut Random| {
        let depth = depth.saturating_sub(if r.below(5) < 3 { 1 } else { 4 });
        any_value(r, depth, room)
    };
    if r.below(3) == 0 { r.some(less).into() } else { json!({ "a": less(r), "b": less(r), "z": less(r) }) }
}

/// As in `packages/fyrqo/test/openapi/recursion.test.ts`.
#[test]
fn a_constant_is_compared_64_levels_deep() {
    let issues = |levels: usize, inner: &str| {
        let text = format!("{}{inner}{}", "[".repeat(levels), "]".repeat(levels));
        let value = fyrqo::js::json_parse(&text).unwrap();
        validate(&json!({ "const": value.to_json_value() }), &value, "", false).1.len()
    };
    assert_eq!(
        [issues(63, "[]"), issues(64, "1"), issues(64, "[]"), issues(64, "{}"), issues(65, "1")],
        [0, 0, 1, 1, 1]
    );
}

#[test]
fn a_deep_value_is_checked_in_the_time_of_its_size() {
    for seed in 1..80 {
        let mut r = Random(seed * 7919);
        let [a, b, c] = std::array::from_fn(|_| any_schema(&mut r, 3, false));
        let schema = json!({ "$ref": "#/$defs/A", "$defs": { "A": a, "B": b, "C": c } });
        for depth in [20, 40, 60] {
            timed(&schema, any_value(&mut r, depth, &mut 400));
        }
    }
}
