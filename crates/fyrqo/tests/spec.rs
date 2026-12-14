//! The shared fixtures in `packages/fyrqo/test/spec/fixtures` (also validated against the JSON Schema
//! by the TS tests) deserialize into the generated types and survive a round trip.

use fyrqo::spec::{AppOptions, ClientManifest, ContractSchemas, Css, Driver, Operation, Prerender, Toggle};
use indexmap::IndexMap;
use serde::{Serialize, de::DeserializeOwned};

macro_rules! fixture {
    ($name:literal) => {
        include_str!(concat!("../../../packages/fyrqo/test/spec/fixtures/", $name))
    };
}

/// Parses, writes back, parses again: the second value equals the first.
fn round_trip<T: DeserializeOwned + Serialize + PartialEq + std::fmt::Debug>(json: &str) -> T {
    let a: T = serde_json::from_str(json).expect("fixture parses");
    let b: T = serde_json::from_str(&serde_json::to_string(&a).unwrap()).unwrap();
    assert_eq!(a, b);
    a
}

#[test]
fn app_options() {
    let o: AppOptions = round_trip(fixture!("options.json"));
    let routes = o.routes.as_ref().expect("routes");
    assert_eq!(routes.include.as_ref().map(|i| i[0].path.as_str()), Some("/api"));
    assert!(routes.exclude.as_ref().is_some_and(|e| e[0].exact));
    assert_eq!(o.prerender, Some(Toggle::Off));
    assert_eq!(o.cors_options().map(|c| c.max_age), Some(Some(600)));
    assert_eq!(o.data.as_ref().and_then(|d| d.kv.as_ref()).map(|k| k.driver), Some(Driver::CloudflareKv));
    let m: AppOptions = round_trip(fixture!("options-minimal.json"));
    assert_eq!(m.prerender, Some(Toggle::On(Prerender::Eager)));
    assert!(m.cors_options().is_none() && m.trusted_origins.is_empty() && !m.dev);
}

#[test]
fn client_manifest() {
    let m: ClientManifest = round_trip(fixture!("manifest.json"));
    assert!(matches!(m.css, Some(Css::Href { .. })));
    let i: ClientManifest = round_trip(fixture!("manifest-inline.json"));
    assert!(matches!(i.css, Some(Css::Inline { .. })));
}

#[test]
fn operations_and_channels() {
    let ops: IndexMap<String, Operation> = round_trip(fixture!("operations.json"));
    assert!(ops["GET /api/users/[id]"].params.is_some());
    let ch: IndexMap<String, ContractSchemas> = round_trip(fixture!("channels.json"));
    assert!(ch["chat"].rpc.contains_key("history"));
}

#[test]
fn unknown_values_are_refused() {
    assert!(serde_json::from_str::<AppOptions>(r#"{"routes":{"include":["/api"]}}"#).is_err());
    assert!(serde_json::from_str::<AppOptions>(r#"{"cors":{"origins":["*"],"typo":1}}"#).is_err());
    assert!(serde_json::from_str::<AppOptions>(r#"{"data":{"kv":{"driver":"redis"}}}"#).is_err());
}
