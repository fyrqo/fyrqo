//! `pattern` vectors shared with the TS validator (`fixtures/patterns.json`): the portable ones
//! give the same verdicts on both runtimes, the unsupported ones are what the build rejects.

use fyrqo::{Value, schema::validate};
use serde_json::{Value as Json, json};

fn vectors() -> Json {
    serde_json::from_str(include_str!("fixtures/patterns.json")).expect("fixtures/patterns.json")
}

fn issues(pattern: &str, input: &str) -> usize {
    let schema = json!({ "type": "string", "pattern": pattern });
    validate(&schema, &Value::from(input), "", false).1.len()
}

#[test]
fn portable_patterns_match_like_the_ts_validator() {
    for v in vectors()["portable"].as_array().unwrap() {
        let p = v["pattern"].as_str().unwrap();
        assert!(regex_lite::Regex::new(p).is_ok(), "{p} compiles");
        for s in v["match"].as_array().unwrap() {
            assert_eq!(issues(p, s.as_str().unwrap()), 0, "{p} matches {s}");
        }
        for s in v["reject"].as_array().unwrap() {
            assert_eq!(issues(p, s.as_str().unwrap()), 1, "{p} rejects {s}");
        }
    }
}

#[test]
fn unsupported_patterns_do_not_compile() {
    for v in vectors()["unsupported"].as_array().unwrap() {
        let p = v["pattern"].as_str().unwrap();
        assert!(regex_lite::Regex::new(p).is_err(), "{p} is rejected at build time: regex-lite can't compile it");
    }
}

#[test]
fn formats_match_like_the_ts_validator() {
    for v in vectors()["formats"].as_array().unwrap() {
        let format = v["format"].as_str().unwrap();
        let check = |s: &str| {
            let schema = json!({ "type": "string", "format": format });
            validate(&schema, &Value::from(s), "", false).1.len()
        };
        for s in v["match"].as_array().unwrap() {
            assert_eq!(check(s.as_str().unwrap()), 0, "{format} accepts {s}");
        }
        for s in v["reject"].as_array().unwrap() {
            assert_eq!(check(s.as_str().unwrap()), 1, "{format} rejects {s}");
        }
    }
}
