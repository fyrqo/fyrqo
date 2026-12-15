//! The API contract vectors shared with the TS runtime (`fixtures/api.json`): the credential a route's `security`
//! asks for, the `WWW-Authenticate` value of a 401, and the path a version header picks; then the same rules on an
//! app: the 401 problem, `Deprecation` and `Sunset`, and an endpoint picked by its version header.

use futures_executor::block_on;
use fyrqo::api_rules::{CredentialSource, MISSING_CREDENTIAL_TYPE, missing_credential, versioned_path};
use fyrqo::schema::Operation;
use fyrqo::spec::{ApiOptions, SecurityCheck, VersionRule};
use fyrqo::{App, Method, TestPlatform, http, json};
use indexmap::IndexMap;
use serde_json::Value as Json;
use std::collections::HashMap;
use std::sync::Arc;

fn fixture() -> Json {
    serde_json::from_str(include_str!("fixtures/api.json")).expect("fixtures/api.json")
}

/// A request's headers, query and cookies, as a case gives them.
struct Request {
    headers: http::HeaderMap,
    query: String,
}

impl CredentialSource for Request {
    fn header(&self, name: &str) -> Option<String> {
        self.headers.get(name).and_then(|v| v.to_str().ok()).map(str::to_string)
    }
    fn query(&self, name: &str) -> Option<String> {
        fyrqo::url::query_pairs(self.query.trim_start_matches('?')).into_iter().find(|(k, _)| k == name).map(|(_, v)| v)
    }
    fn cookie(&self, name: &str) -> Option<String> {
        fyrqo::http_rules::read_cookie(self.header("cookie").as_deref(), name)
    }
}

#[test]
fn security_vectors() {
    let all = fixture();
    // The marker the typed client sends a request again on: the same on both runtimes.
    assert_eq!(all["missingCredentialType"], MISSING_CREDENTIAL_TYPE);
    let schemes: IndexMap<String, SecurityCheck> = serde_json::from_value(all["schemes"].clone()).expect("schemes");
    for c in all["security"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let mut headers = http::HeaderMap::new();
        for (k, v) in c["headers"].as_object().into_iter().flatten() {
            headers.insert(http::HeaderName::try_from(k.as_str()).unwrap(), v.as_str().unwrap().parse().unwrap());
        }
        let request = Request { headers, query: c["query"].as_str().unwrap_or("").to_string() };
        let security: Vec<String> = serde_json::from_value(c["security"].clone()).unwrap();
        let got = missing_credential(&security, Some(&schemes), &request);
        assert_eq!(got.as_deref(), c["challenge"].as_str(), "{name}");
    }
}

#[test]
fn version_vectors() {
    for c in fixture()["versions"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let rule: VersionRule = serde_json::from_value(c["rule"].clone()).unwrap();
        let got = versioned_path(&rule, c["path"].as_str().unwrap(), c["header"].as_str());
        assert_eq!(got.as_deref(), c["versioned"].as_str(), "{name}");
    }
}

/// `GET /api/me` needs a bearer token and is deprecated; `/v1/hello` and `/v2/hello` are two versions of one.
fn app() -> App {
    app_checking(Some("enforce"))
}

/// The same app, with `api.securityCheck` set to `check` (`None`: the default, `document`).
fn app_checking(check: Option<&str>) -> App {
    let mut api = serde_json::json!({
        "security": { "bearer": { "type": "http", "scheme": "bearer" } },
        "version": { "header": "Api-Version", "prefix": "", "segment": "v{version}" }
    });
    if let Some(check) = check {
        api["securityCheck"] = check.into();
    }
    let api: ApiOptions = serde_json::from_value(api).unwrap();
    let options = fyrqo::options::AppOptions { api: Some(api), ..Default::default() };
    let me = Operation {
        security: Some(vec!["bearer".into()]),
        deprecation: Some("@1814313600".into()),
        sunset: Some("Wed, 30 Jun 2027 00:00:00 GMT".into()),
        ..Operation::default()
    };
    App::builder()
        .options(options)
        .api(Method::GET, "/api/me", |_| async move { Ok(json(&serde_json::json!({ "me": true }))) })
        .api(Method::GET, "/v1/hello", |_| async move { Ok(json(&serde_json::json!({ "v": 1 }))) })
        .api(Method::GET, "/v2/hello", |_| async move { Ok(json(&serde_json::json!({ "v": 2 }))) })
        .operations(HashMap::from([("GET /api/me".to_string(), me)]))
        .build()
        .unwrap()
}

fn get(a: &App, path: &str, headers: &[(&str, &str)]) -> fyrqo::Response {
    let mut r = http::Request::builder().method("GET").uri(format!("http://site.test{path}"));
    for (k, v) in headers {
        r = r.header(*k, *v);
    }
    block_on(a.fetch(r.body(fyrqo::Body::Empty).unwrap(), Arc::new(TestPlatform { env: HashMap::new() })))
}

fn body(r: fyrqo::Response) -> String {
    String::from_utf8(block_on(r.into_body().bytes(None)).unwrap().to_vec()).unwrap()
}

#[test]
fn a_missing_credential_is_a_401_problem_with_its_challenge() {
    let a = app();
    let r = get(&a, "/api/me", &[]);
    assert_eq!(r.status(), 401);
    assert_eq!(r.headers()["www-authenticate"], "Bearer");
    assert_eq!(r.headers()["content-type"], "application/problem+json");
    // The operation's lifecycle headers go on every answer of it, the 401 too.
    assert_eq!(r.headers()["deprecation"], "@1814313600");
    assert_eq!(r.headers()["sunset"], "Wed, 30 Jun 2027 00:00:00 GMT");
    assert_eq!(
        body(r),
        r#"{"type":"tag:fyrqo.com,2026:missing-credential","title":"Unauthorized","status":401,"detail":"The request has no credential this operation accepts."}"#
    );
    let ok = get(&a, "/api/me", &[("authorization", "Bearer t")]);
    assert_eq!(ok.status(), 200);
    assert_eq!(ok.headers()["deprecation"], "@1814313600");
    assert_eq!(ok.headers()["sunset"], "Wed, 30 Jun 2027 00:00:00 GMT");
    assert_eq!(ok.headers()["vary"], "Api-Version");
}

#[test]
fn security_check_document_only_documents_the_schemes() {
    // `document` is the default: written out or not, the request goes on to the app.
    for a in [app_checking(None), app_checking(Some("document"))] {
        let r = get(&a, "/api/me", &[]);
        assert_eq!(r.status(), 200);
        assert!(r.headers().get("www-authenticate").is_none());
        // Deprecation is not security: it is sent all the same.
        assert_eq!(r.headers()["deprecation"], "@1814313600");
        assert_eq!(body(r), r#"{"me":true}"#);
    }
}

#[test]
fn the_version_header_picks_the_endpoint() {
    let a = app();
    assert_eq!(body(get(&a, "/v1/hello", &[])), r#"{"v":1}"#);
    assert_eq!(body(get(&a, "/hello", &[("api-version", "2")])), r#"{"v":2}"#);
    assert_eq!(body(get(&a, "/hello", &[("api-version", "1")])), r#"{"v":1}"#);
    // A path version wins: the header's path does not exist.
    assert_eq!(body(get(&a, "/v1/hello", &[("api-version", "2")])), r#"{"v":1}"#);
    // An unknown version, or none: the path as it is.
    assert_eq!(get(&a, "/hello", &[("api-version", "9")]).status(), 404);
    assert_eq!(get(&a, "/hello", &[]).status(), 404);
    assert_eq!(get(&a, "/hello", &[("api-version", "2")]).headers()["vary"], "Api-Version");
}
