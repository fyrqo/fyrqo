//! Values go into SQLite and come back as on the TypeScript runtimes: the vectors in
//! `packages/fyrqo/spec/fixtures/sqlite.json`, which they are tested against too
//! (`packages/fyrqo/test/data/sqlite-values.test.ts`).
#![cfg(feature = "sqlite")]

use fyrqo::Value;
use fyrqo::data::Database;
use fyrqo_server::sqlite::Sqlite;
use serde_json::{Value as Json, json};

fn vectors() -> Json {
    serde_json::from_str(include_str!("../../../packages/fyrqo/spec/fixtures/sqlite.json")).expect("fixture parses")
}

fn list(value: &Json) -> &Vec<Json> {
    value.as_array().expect("a list")
}

async fn rows(db: &Sqlite, sql: &str, params: &[Value]) -> Json {
    let rows = db.query(sql, params).await.expect(sql);
    Value::from_serde(&rows).to_json_value()
}

/// Both as the JSON an app would send: `7` and `7.0` are one number to it.
fn same(got: &Json, wanted: Json, what: &str) {
    let text = |json: Json| Value::from(json).to_json_value().to_string();
    assert_eq!(text(got.clone()), text(wanted), "{what}");
}

#[tokio::test]
async fn values_are_kept_as_on_the_other_runtimes() {
    let db = Sqlite::open(":memory:").unwrap();
    db.run("CREATE TABLE seen (written TEXT, kept)", &[]).await.unwrap();
    for case in list(&vectors()["values"]) {
        let value = Value::from(case["value"].clone());
        db.run("DELETE FROM seen", &[]).await.unwrap();
        db.run("INSERT INTO seen VALUES (?, ?)", &[value.clone(), value]).await.unwrap();
        let got = rows(&db, "SELECT written, typeof(kept) AS type, kept FROM seen", &[]).await;
        let kept = match &case["value"] {
            Json::Bool(yes) => json!(i64::from(*yes)),
            Json::Number(n) if n.as_f64() == Some(0.0) => json!(0),
            other => other.clone(),
        };
        same(&got, json!([{ "written": case["text"], "type": case["type"], "kept": kept }]), &case.to_string());
    }
}

#[tokio::test]
async fn whole_numbers_calculate_as_whole_numbers() {
    let db = Sqlite::open(":memory:").unwrap();
    for case in list(&vectors()["queries"]) {
        let params: Vec<Value> = list(&case["params"]).iter().cloned().map(Value::from).collect();
        let sql = case["sql"].as_str().unwrap();
        same(&rows(&db, sql, &params).await, case["rows"].clone(), sql);
    }
}
