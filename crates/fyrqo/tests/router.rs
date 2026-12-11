//! The Rust matcher returns exactly what the TS matcher returns (fixtures from
//! `scripts/gen-route-fixtures.ts`).

use fyrqo::router::{Matcher, Params, PrefixMatcher, build_path, file_for, href, search_string};
use serde_json::{Value, json};

fn fixtures() -> Value {
    serde_json::from_str(include_str!("fixtures/routes.json")).expect("fixtures")
}

#[test]
fn matches_like_the_ts_router() {
    let f = fixtures();
    let patterns: Vec<String> =
        f["patterns"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_string()).collect();
    // The same answers whatever order the routes are declared in.
    for matcher in [
        Matcher::new(patterns.iter().map(|p| (p.clone(), p.clone()))),
        Matcher::new(patterns.iter().rev().map(|p| (p.clone(), p.clone()))),
    ] {
        check_matches(&f, &matcher);
    }
}

fn check_matches(f: &Value, matcher: &Matcher<String>) {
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

#[test]
fn builds_links_like_href() {
    let f = fixtures();
    for case in f["search"].as_array().unwrap() {
        let search = fyrqo::Value::from(case["search"].clone());
        assert_eq!(search_string(&search), case["query"].as_str().unwrap(), "{case}");
    }
    for case in f["hrefs"].as_array().unwrap() {
        let got = href(
            &fyrqo::Value::from(case["pattern"].clone()),
            &fyrqo::Value::from(case["params"].clone()),
            &fyrqo::Value::from(case["options"].clone()),
        )
        .unwrap();
        assert_eq!(got, case["href"].as_str().unwrap(), "{case}");
    }
    let missing = href(&fyrqo::Value::str("/blog/[slug]"), &fyrqo::Value::Undefined, &fyrqo::Value::Undefined);
    assert!(missing.is_err());
}
