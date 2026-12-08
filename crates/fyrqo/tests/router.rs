//! The Rust matcher returns exactly what the TS matcher returns (fixtures from
//! `scripts/gen-route-fixtures.ts`).

use fyrqo::router::{Matcher, Params, PrefixMatcher, build_path, file_for};
use serde_json::{Value, json};

fn fixtures() -> Value {
    serde_json::from_str(include_str!("fixtures/routes.json")).expect("fixtures")
}

#[test]
fn matches_like_the_ts_router() {
    let f = fixtures();
    let patterns: Vec<String> =
        f["patterns"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_string()).collect();
    let matcher = Matcher::new(patterns.iter().map(|p| (p.clone(), p.clone())));
    for case in f["matches"].as_array().unwrap() {
        let path = case["path"].as_str().unwrap();
        let got = matcher.find(path);
        if case.get("error").is_some() {
            assert!(got.is_err(), "{path} should be malformed");
            continue;
        }
        let got = got.expect("not malformed");
        let expected_route = case["route"].as_str();
        assert_eq!(got.as_ref().map(|(r, _)| r.as_str()), expected_route, "route for {path}");
        if let Some((_, params)) = got {
            let params: serde_json::Map<String, Value> = params.into_iter().map(|(k, v)| (k, json!(v))).collect();
            assert_eq!(Value::Object(params), case["params"], "params for {path}");
        }
    }
}

#[test]
fn builds_paths_prefixes_and_files_like_the_ts_router() {
    let f = fixtures();
    for case in f["builds"].as_array().unwrap() {
        let params: Params = case["params"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string()))
            .collect();
        assert_eq!(build_path(case["pattern"].as_str().unwrap(), &params).unwrap(), case["path"].as_str().unwrap());
    }
    for case in f["prefixes"].as_array().unwrap() {
        let m = PrefixMatcher::new(case["pattern"].as_str().unwrap());
        assert_eq!(m.test(case["path"].as_str().unwrap()), case["inside"].as_bool().unwrap(), "{case}");
    }
    for case in f["files"].as_array().unwrap() {
        assert_eq!(file_for(case["path"].as_str().unwrap(), true), case["file"].as_str().unwrap());
    }
    assert!(build_path("/blog/[slug]", &Params::new()).is_err());
}
