//! SQLite drivers: `ctx.db` (SQL with `?` placeholders, transactions and batches) and a persistent `ctx.kv`.

use fyrqo::data::{Database, KvStore, SqlStatement, TxBody, decode, encode, expired, expires_at, run_result};
use fyrqo::{BoxFuture, Result, Value};
use rusqlite::types::{Value as Sql, ValueRef};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

type Conn = Arc<Mutex<rusqlite::Connection>>;

/// One SQLite connection shared by requests (calls run on the blocking pool). A transaction holds `gate`: other
/// statements wait for it, so none lands inside it.
#[derive(Clone)]
pub struct Sqlite {
    conn: Conn,
    gate: Arc<tokio::sync::Mutex<()>>,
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

/// Runs `f` on the connection, on the blocking pool.
async fn with<T: Send + 'static>(
    conn: &Conn,
    f: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T> + Send + 'static,
) -> Result<T> {
    let conn = conn.clone();
    tokio::task::spawn_blocking(move || {
        let c = conn.lock().map_err(|_| fyrqo::other("sqlite: connection poisoned"))?;
        f(&c).map_err(err)
    })
    .await
    .map_err(err)?
}

fn rows(c: &rusqlite::Connection, sql: &str, params: Vec<Sql>) -> rusqlite::Result<Vec<Value>> {
    let mut stmt = c.prepare_cached(sql)?;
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
}

#[allow(clippy::cast_precision_loss)]
fn exec(c: &rusqlite::Connection, sql: &str, params: Vec<Sql>) -> rusqlite::Result<Value> {
    let changes = c.prepare_cached(sql)?.execute(rusqlite::params_from_iter(params))?;
    Ok(run_result(changes as f64, c.last_insert_rowid() as f64))
}

/// Runs `body` in a savepoint: kept when it succeeds, undone when it fails. In and out of a transaction.
fn savepoint<T>(
    c: &rusqlite::Connection,
    name: &str,
    body: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    c.execute_batch(&format!("SAVEPOINT {name}"))?;
    match body(c) {
        Ok(v) => {
            c.execute_batch(&format!("RELEASE {name}"))?;
            Ok(v)
        }
        Err(e) => {
            let _ = c.execute_batch(&format!("ROLLBACK TO {name}; RELEASE {name}"));
            Err(e)
        }
    }
}

fn owned(sql: &str, params: &[Value]) -> (String, Vec<Sql>) {
    (sql.to_string(), params.iter().map(to_sql).collect())
}

/// A batch's statements in one savepoint: all or none.
fn batch_with(c: &rusqlite::Connection, statements: Vec<(String, Vec<Sql>)>) -> rusqlite::Result<Vec<Value>> {
    savepoint(c, "fyrqo_batch", |c| statements.into_iter().map(|(sql, p)| exec(c, &sql, p)).collect())
}

/// `query`, `run`, `dialect` and `batch` of a `Database` whose `with(f)` runs `f` on its connection: the same for
/// the database and a transaction's handle, which differ in when `with` may run.
macro_rules! statements {
    () => {
        fn query<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Vec<Value>>> {
            let (sql, params) = owned(sql, params);
            Box::pin(self.with(move |c| rows(c, &sql, params)))
        }
        fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>> {
            let (sql, params) = owned(sql, params);
            Box::pin(self.with(move |c| exec(c, &sql, params)))
        }
        fn dialect(&self) -> Option<&str> {
            Some("sqlite")
        }
        fn batch<'a>(&'a self, statements: &'a [SqlStatement]) -> Option<BoxFuture<'a, Result<Vec<Value>>>> {
            let owned: Vec<(String, Vec<Sql>)> = statements.iter().map(|s| owned(&s.sql, &s.params)).collect();
            Some(Box::pin(self.with(move |c| batch_with(c, owned))))
        }
    };
}

/// Undoes the transaction when its future is dropped before it ended (a cancelled request). Its handle is ended
/// first, under the connection's lock: a statement of it still on the blocking pool then fails instead of running
/// outside the transaction.
struct Unfinished {
    conn: Conn,
    live: Arc<AtomicBool>,
    sql: Option<String>,
}

impl Drop for Unfinished {
    fn drop(&mut self) {
        let Some(sql) = self.sql.take() else { return };
        if let Ok(c) = self.conn.lock() {
            self.live.store(false, Ordering::SeqCst);
            let _ = c.execute_batch(&sql);
        }
    }
}

/// Runs `body` between `begin` and `commit` (or `undo` when it fails), on `conn`, with a handle of `depth`.
async fn transaction_on<'a>(conn: &Conn, depth: u32, sql: [String; 3], body: TxBody<'a>) -> Result<Value> {
    let [begin, commit, undo] = sql;
    with(conn, move |c| c.execute_batch(&begin)).await?;
    let live = Arc::new(AtomicBool::new(true));
    let mut unfinished = Unfinished { conn: conn.clone(), live: live.clone(), sql: Some(undo.clone()) };
    let tx: Arc<dyn Database> = Arc::new(SqliteTx { conn: conn.clone(), depth, live: live.clone() });
    let out = body(tx).await;
    live.store(false, Ordering::SeqCst);
    unfinished.sql = None;
    match out {
        Ok(v) => match with(conn, move |c| c.execute_batch(&commit)).await {
            Ok(()) => Ok(v),
            Err(e) => {
                let _ = with(conn, move |c| c.execute_batch(&undo)).await;
                Err(e)
            }
        },
        Err(e) => {
            let _ = with(conn, move |c| c.execute_batch(&undo)).await;
            Err(e)
        }
    }
}

impl Sqlite {
    /// Opens (or creates) a database file; `:memory:` for a temporary one.
    pub fn open(path: &str) -> Result<Sqlite> {
        let conn = rusqlite::Connection::open(path).map_err(err)?;
        Ok(Sqlite { conn: Arc::new(Mutex::new(conn)), gate: Arc::new(tokio::sync::Mutex::new(())) })
    }

    /// Runs `f` once no transaction holds the connection.
    async fn with<T: Send + 'static>(
        &self,
        f: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T> + Send + 'static,
    ) -> Result<T> {
        let _free = self.gate.lock().await;
        with(&self.conn, f).await
    }
}

impl Database for Sqlite {
    statements!();
    fn transaction<'a>(&'a self, body: TxBody<'a>) -> Option<BoxFuture<'a, Result<Value>>> {
        Some(Box::pin(async move {
            let _held = self.gate.lock().await;
            let sql = ["BEGIN IMMEDIATE".to_string(), "COMMIT".to_string(), "ROLLBACK".to_string()];
            transaction_on(&self.conn, 1, sql, body).await
        }))
    }
}

/// A transaction's handle: statements on the held connection; a nested transaction is a savepoint. Used after its
/// transaction ended, it fails.
struct SqliteTx {
    conn: Conn,
    depth: u32,
    live: Arc<AtomicBool>,
}

const ENDED: &str = "ctx.db: this transaction has ended; use ctx.db";

impl SqliteTx {
    /// Runs `f` on the held connection while the transaction lasts: checked under the connection's lock, so a
    /// statement never runs after the transaction ended (committed, rolled back, or dropped).
    async fn with<T: Send + 'static>(
        &self,
        f: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T> + Send + 'static,
    ) -> Result<T> {
        let live = self.live.clone();
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let c = conn.lock().map_err(|_| fyrqo::other("sqlite: connection poisoned"))?;
            if !live.load(Ordering::SeqCst) {
                return Err(fyrqo::other(ENDED));
            }
            f(&c).map_err(err)
        })
        .await
        .map_err(err)?
    }
}

impl Database for SqliteTx {
    statements!();
    fn transaction<'a>(&'a self, body: TxBody<'a>) -> Option<BoxFuture<'a, Result<Value>>> {
        Some(Box::pin(async move {
            if !self.live.load(Ordering::SeqCst) {
                return Err(fyrqo::other(ENDED));
            }
            let name = format!("fyrqo_tx{}", self.depth);
            let sql =
                [format!("SAVEPOINT {name}"), format!("RELEASE {name}"), format!("ROLLBACK TO {name}; RELEASE {name}")];
            transaction_on(&self.conn, self.depth + 1, sql, body).await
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
