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
        let path = case["path"].as_str().unwrap();
        assert_eq!(file_for(path, true), case["page"].as_str().unwrap());
        let file = file_for(path, false);
        assert_eq!(file, case["file"].as_str().unwrap());
        assert_eq!(fyrqo::paths::built_address(&format!("/{file}")), case["address"].as_str().unwrap());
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

/// The regex the TS router compiles a pattern to (`match.ts`), which the Rust matcher follows without one.
fn ts_regex(pattern: &str, prefix: bool) -> (regex_lite::Regex, Vec<(String, bool)>) {
    let mut source = String::from("^");
    let mut keys = Vec::new();
    for seg in pattern.split('/').filter(|s| !s.is_empty()) {
        let inner =
            |open: &str, close: &str| seg.strip_prefix(open).and_then(|s| s.strip_suffix(close)).map(str::to_string);
        if let Some(k) = inner("[...", "]") {
            source.push_str("(?:/([^\n\r\u{2028}\u{2029}]*))?");
            keys.push((k, false));
        } else if let Some(k) = inner("[[", "]]") {
            source.push_str("(?:/([^/]+))?");
            keys.push((k, true));
        } else if let Some(k) = inner("[", "]") {
            source.push_str("/([^/]+)");
            keys.push((k, false));
        } else {
            source.push('/');
            source.push_str(&regex_lite::escape(seg));
        }
    }
    source.push_str(if prefix { "(?:/|$)" } else { "/?$" });
    (regex_lite::Regex::new(&source).unwrap(), keys)
}

#[test]
fn matches_what_the_ts_routers_regex_matches() {
    // Every pattern of up to three segments, against paths with empty, doubled and trailing slashes and line ends.
    let kinds = ["a", "b", "[p]", "[[o]]", "[...r]"];
    let mut patterns = vec![String::from("/")];
    for a in kinds {
        patterns.push(format!("/{a}"));
        for b in kinds {
            patterns.push(format!("/{a}/{b}"));
            for c in kinds {
                patterns.push(format!("/{a}/{b}/{c}"));
            }
        }
    }
    // A pattern can't name a param twice; rename the repeats so each is its own key.
    let patterns: Vec<String> = patterns
        .into_iter()
        .map(|p| {
            let mut n = 0;
            p.split('/')
                .map(|s| match s {
                    "[p]" | "[[o]]" | "[...r]" => {
                        n += 1;
                        s.replace(['p', 'o', 'r'].as_ref(), &format!("k{n}"))
                    }
                    s => s.to_string(),
                })
                .collect::<Vec<_>>()
                .join("/")
        })
        .collect();
    let words = ["", "a", "b", "x", "a b", "%20", "x\ny", "x\ry"];
    let mut paths = vec![String::new(), "/".into(), "//".into()];
    for a in words {
        paths.push(format!("/{a}"));
        paths.push(format!("/{a}/"));
        for b in words {
            paths.push(format!("/{a}/{b}"));
            for c in ["a", "", "x/y"] {
                paths.push(format!("/{a}/{b}/{c}"));
            }
        }
    }
    for pattern in &patterns {
        let matcher = Matcher::new([(pattern.clone(), ())]);
        let prefix = PrefixMatcher::new(pattern);
        let (route, keys) = ts_regex(pattern, false);
        let (inside, _) = ts_regex(pattern, true);
        for path in &paths {
            let expected = route.captures(path).map(|m| {
                let mut params = Params::new();
                for (i, (key, optional)) in keys.iter().enumerate() {
                    match m.get(i + 1) {
                        Some(v) => {
                            drop(params.insert(key.clone(), fyrqo::router::decode_uri_component(v.as_str()).unwrap()))
                        }
                        None if !optional => drop(params.insert(key.clone(), String::new())),
                        None => {}
                    }
                }
                params
            });
            let got = matcher.find(path).unwrap().map(|(_, p)| p);
            assert_eq!(got, expected, "{pattern} against {path:?}");
            assert_eq!(prefix.test(path), inside.is_match(path), "{pattern} as a prefix of {path:?}");
        }
    }
}
