//! SQLite drivers: `ctx.db` (SQL with `?` placeholders) and a persistent `ctx.kv`.

use fyrqo::data::{Database, KvStore, decode, encode, expired, expires_at};
use fyrqo::{BoxFuture, Result, Value};
use rusqlite::types::{Value as Sql, ValueRef};
use std::sync::{Arc, Mutex};

/// One SQLite connection shared by requests (calls run on the blocking pool).
#[derive(Clone)]
pub struct Sqlite {
    conn: Arc<Mutex<rusqlite::Connection>>,
}

fn err(e: impl std::fmt::Display) -> fyrqo::Error {
    fyrqo::other(format!("sqlite: {e}"))
}

#[allow(clippy::cast_possible_truncation)]
fn to_sql(v: &Value) -> Sql {
    match v {
        Value::Undefined | Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(i64::from(*b)),
        Value::Number(n) if n.fract() == 0.0 && n.abs() < 9.0e15 => Sql::Integer(*n as i64),
        Value::Number(n) => Sql::Real(*n),
        other => Sql::Text(other.to_js_string()),
    }
}

#[allow(clippy::cast_precision_loss)]
fn from_sql(v: ValueRef<'_>) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::Number(i as f64),
        ValueRef::Real(r) => Value::Number(r),
        ValueRef::Text(t) => Value::str(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(b) => Value::array(b.iter().map(|x| Value::from(*x)).collect()),
    }
}

impl Sqlite {
    /// Opens (or creates) a database file; `:memory:` for a temporary one.
    pub fn open(path: &str) -> Result<Sqlite> {
        let conn = rusqlite::Connection::open(path).map_err(err)?;
        Ok(Sqlite { conn: Arc::new(Mutex::new(conn)) })
    }

    async fn with<T: Send + 'static>(
        &self,
        f: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T> + Send + 'static,
    ) -> Result<T> {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let c = conn.lock().map_err(|_| fyrqo::other("sqlite: connection poisoned"))?;
            f(&c).map_err(err)
        })
        .await
        .map_err(err)?
    }
}

impl Database for Sqlite {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Vec<Value>>> {
        let (sql, params) = (sql.to_string(), params.iter().map(to_sql).collect::<Vec<_>>());
        Box::pin(self.with(move |c| {
            let mut stmt = c.prepare_cached(&sql)?;
            let names: Vec<String> = stmt.column_names().map(str::to_string).collect();
            let mut rows = stmt.query(rusqlite::params_from_iter(params))?;
            let mut out = Vec::new();
            while let Some(row) = rows.next()? {
                let mut fields = Vec::with_capacity(names.len());
                for (i, name) in names.iter().enumerate() {
                    fields.push((name.clone(), from_sql(row.get_ref(i)?)));
                }
                out.push(Value::object(fields));
            }
            Ok(out)
        }))
    }
    #[allow(clippy::cast_precision_loss)]
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>> {
        let (sql, params) = (sql.to_string(), params.iter().map(to_sql).collect::<Vec<_>>());
        Box::pin(self.with(move |c| {
            let changes = c.prepare_cached(&sql)?.execute(rusqlite::params_from_iter(params))?;
            Ok(Value::object([
                ("changes", Value::from(changes)),
                ("lastInsertRowid", Value::Number(c.last_insert_rowid() as f64)),
            ]))
        }))
    }
}

/// `ctx.kv` in a SQLite table (`fyrqo_kv`), so values survive restarts.
pub struct SqliteKv {
    db: Sqlite,
}

impl SqliteKv {
    pub fn open(path: &str) -> Result<SqliteKv> {
        let db = Sqlite::open(path)?;
        db.conn
            .lock()
            .map_err(|_| fyrqo::other("sqlite: connection poisoned"))?
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS fyrqo_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires REAL)",
            )
            .map_err(err)?;
        Ok(SqliteKv { db })
    }

    /// Deletes `key` only while it still holds the expired row a read saw (`expires`): a refresh
    /// written since then keeps its new value.
    async fn drop_expired(&self, key: String, expires: Option<f64>) -> Result<()> {
        self.db
            .with(move |c| {
                c.prepare_cached("DELETE FROM fyrqo_kv WHERE key = ? AND expires = ?")?
                    .execute(rusqlite::params![key, expires])
            })
            .await?;
        Ok(())
    }
}

impl KvStore for SqliteKv {
    fn get<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<Value>> {
        let key = key.to_string();
        Box::pin(async move {
            let k = key.clone();
            let row: Option<(String, Option<f64>)> = self
                .db
                .with(move |c| {
                    let mut s = c.prepare_cached("SELECT value, expires FROM fyrqo_kv WHERE key = ?")?;
                    let mut rows = s.query([k])?;
                    Ok(match rows.next()? {
                        Some(r) => Some((r.get(0)?, r.get(1)?)),
                        None => None,
                    })
                })
                .await?;
            match row {
                Some((_, e)) if expired(e) => {
                    self.drop_expired(key, e).await?;
                    Ok(Value::Null)
                }
                Some((v, _)) => decode(&v),
                None => Ok(Value::Null),
            }
        })
    }
    fn set<'a>(&'a self, key: &'a str, value: &'a Value, ttl: Option<f64>) -> BoxFuture<'a, Result<()>> {
        let (key, text, expires) = (key.to_string(), encode(value), expires_at(ttl));
        Box::pin(async move {
            let text = text?;
            self.db
                .with(move |c| {
                    c.prepare_cached("INSERT OR REPLACE INTO fyrqo_kv (key, value, expires) VALUES (?, ?, ?)")?
                        .execute(rusqlite::params![key, text, expires])
                })
                .await?;
            Ok(())
        })
    }
    fn delete<'a>(&'a self, key: &'a str) -> BoxFuture<'a, Result<()>> {
        let key = key.to_string();
        Box::pin(async move {
            self.db.with(move |c| c.prepare_cached("DELETE FROM fyrqo_kv WHERE key = ?")?.execute([key])).await?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn an_expired_read_never_erases_a_refresh_written_before_its_cleanup() {
        fyrqo::platform::set_current(std::sync::Arc::new(fyrqo::platform::TestPlatform::default()));
        let kv = SqliteKv::open(":memory:").unwrap();
        kv.set("k", &Value::from("old"), Some(0.001)).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        let seen: Option<f64> = kv
            .db
            .with(|c| c.query_row("SELECT expires FROM fyrqo_kv WHERE key = 'k'", [], |r| r.get(0)))
            .await
            .unwrap();
        assert!(expired(seen));
        // The refresh lands between the read and its cleanup.
        kv.set("k", &Value::from("fresh"), None).await.unwrap();
        kv.drop_expired("k".into(), seen).await.unwrap();
        assert_eq!(kv.get("k").await.unwrap().as_str(), Some("fresh"));
        // With nothing written in between, the cleanup does delete.
        kv.set("gone", &Value::from(1), Some(0.001)).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        assert!(matches!(kv.get("gone").await.unwrap(), Value::Null));
        let left: i64 = kv.db.with(|c| c.query_row("SELECT count(*) FROM fyrqo_kv", [], |r| r.get(0))).await.unwrap();
        assert_eq!(left, 1);
    }
}
