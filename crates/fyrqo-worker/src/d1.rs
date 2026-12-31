//! D1 on Workers: `ctx.db`, and `platform.env.DB` in D1's own words.

use super::other;
use fyrqo::data::Database;
use fyrqo::platform::RawD1;
use fyrqo::{BoxFuture, Value};
use worker::wasm_bindgen::JsValue;

/// D1 for `ctx.db`: rows as objects; `run` gives `{ changes, lastInsertRowid }`.
pub struct D1(pub worker::D1Database);

/// `sql` with its values as D1 takes them. `undefined` is `NULL` for `ctx.db`; D1 itself refuses it (`missing`).
fn statement(db: &D1, sql: &str, params: &[Value], missing: &JsValue) -> fyrqo::Result<worker::D1PreparedStatement> {
    fyrqo::data::scalars(params)?;
    let values: Vec<JsValue> = params
        .iter()
        .map(|p| match p {
            Value::Undefined => missing.clone(),
            Value::Null => JsValue::NULL,
            Value::Bool(b) => JsValue::from_f64(f64::from(u8::from(*b))),
            Value::Number(n) => JsValue::from_f64(*n),
            text => JsValue::from_str(&text.to_js_string()),
        })
        .collect();
    db.0.prepare(sql).bind(&values).map_err(other)
}

#[allow(clippy::cast_precision_loss)]
fn d1_counts(result: &worker::D1Result) -> fyrqo::Result<(f64, f64)> {
    let meta = result.meta().map_err(other)?;
    Ok(meta.map_or((0.0, 0.0), |m| (m.changes.unwrap_or(0) as f64, m.last_row_id.unwrap_or(0) as f64)))
}

impl Database for D1 {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Vec<Value>>> {
        Box::pin(async move {
            let stmt = statement(self, sql, params, &JsValue::NULL)?;
            let rows: Vec<serde_json::Value> = stmt.all().await.map_err(other)?.results().map_err(other)?;
            Ok(rows.into_iter().map(Value::from).collect())
        })
    }
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            let stmt = statement(self, sql, params, &JsValue::NULL)?;
            let (changes, last) = d1_counts(&stmt.run().await.map_err(other)?)?;
            Ok(fyrqo::data::run_result(changes, last))
        })
    }
    fn dialect(&self) -> Option<&str> {
        Some("sqlite")
    }
    /// D1's own batch: one transaction, all or none.
    fn batch<'a>(
        &'a self,
        statements: &'a [fyrqo::data::SqlStatement],
    ) -> Option<BoxFuture<'a, fyrqo::Result<Vec<Value>>>> {
        Some(Box::pin(async move {
            if statements.is_empty() {
                return Ok(Vec::new());
            }
            let prepared = statements
                .iter()
                .map(|s| statement(self, &s.sql, &s.params, &JsValue::NULL))
                .collect::<fyrqo::Result<Vec<_>>>()?;
            let results = self.0.batch(prepared).await.map_err(other)?;
            let told = |r: &worker::D1Result| {
                let (changes, last) = d1_counts(r)?;
                let rows: Vec<serde_json::Value> = r.results().map_err(other)?;
                Ok(fyrqo::data::batch_result(changes, last, rows.into_iter().map(Value::from).collect()))
            };
            results.iter().map(told).collect()
        }))
    }
}

/// `meta` of a D1 result, under D1's own names.
#[allow(clippy::cast_precision_loss)]
fn d1_meta(meta: worker::D1ResultMeta) -> Value {
    let count = |n: Option<usize>| n.map(|n| n as f64).into();
    Value::object([
        ("duration", meta.duration.into()),
        ("changes", count(meta.changes)),
        ("last_row_id", meta.last_row_id.map(|n| n as f64).into()),
        ("changed_db", meta.changed_db.into()),
        ("size_after", count(meta.size_after)),
        ("rows_read", count(meta.rows_read)),
        ("rows_written", count(meta.rows_written)),
    ])
}

impl RawD1 for D1 {
    fn all<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            let result = statement(self, sql, params, &JsValue::UNDEFINED)?.all().await.map_err(other)?;
            let rows: Vec<serde_json::Value> = result.results().map_err(other)?;
            Ok(Value::object([
                ("results", Value::array(rows.into_iter().map(Value::from).collect())),
                ("success", Value::Bool(result.success())),
                ("meta", result.meta().map_err(other)?.map(d1_meta).into()),
            ]))
        })
    }
    fn first<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Value>> {
        Box::pin(async move {
            let stmt = statement(self, sql, params, &JsValue::UNDEFINED)?;
            let row: Option<serde_json::Value> = stmt.first(None).await.map_err(other)?;
            Ok(row.map_or(Value::Null, Value::from))
        })
    }
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, fyrqo::Result<Value>> {
        // One and the same call in D1: `run()` gives the rows of a `RETURNING` too.
        RawD1::all(self, sql, params)
    }
}
