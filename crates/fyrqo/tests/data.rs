//! `#[derive(fyrqo::Data)]`: the TS text and JSON Schema of the shared fixture. The CLI's fast
//! scanner must write the same TS from the same source (`packages/fyrqo/test/cli/crates.test.ts`).
//! `FYRQO_UPDATE_FIXTURES=1 cargo test -p fyrqo --test data` rewrites `fixtures/data.json`.
#![allow(dead_code)]

include!("fixtures/data.rs");

fn actual() -> serde_json::Value {
    macro_rules! all {
        ($($t:ident),*) => {
            serde_json::json!({ $(stringify!($t): {
                "ts": <$t as fyrqo::Data>::ts(),
                "schema": <$t as fyrqo::Data>::schema(),
            }),* })
        };
    }
    all!(Post, Tag, Block, Event, Msg, Id, Slug, Point, Page)
}

#[test]
fn derive_matches_the_shared_fixture() {
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/data.json");
    let got = actual();
    if std::env::var_os("FYRQO_UPDATE_FIXTURES").is_some() {
        std::fs::write(file, format!("{}\n", serde_json::to_string_pretty(&got).unwrap())).unwrap();
    }
    let expected: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    for (name, want) in expected.as_object().unwrap() {
        assert_eq!(got[name]["ts"], want["ts"], "ts() of {name}");
        assert_eq!(got[name]["schema"], want["schema"], "schema() of {name}");
    }
    assert_eq!(got.as_object().unwrap().len(), expected.as_object().unwrap().len());
}

#[test]
fn references_and_std_types() {
    use fyrqo::Data;
    assert_eq!(Post::ts_ref(), "Post");
    assert_eq!(<Option<Vec<Option<String>>>>::ts_ref(), "(string | null)[] | null");
    assert_eq!(<std::collections::BTreeMap<String, Tag>>::ts_ref(), "Record<string, Tag>");
    assert_eq!(<Box<[u8]>>::ts_ref(), "number[]");
    assert_eq!(<()>::ts_ref(), "null");
    assert_eq!(fyrqo::types::key("a-b"), "\"a-b\"");
}
