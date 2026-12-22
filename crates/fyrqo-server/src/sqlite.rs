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
    // SQLite can write before returning the first row. Drain RETURNING/PRAGMA once, never execute twice.
    let mut stmt = c.prepare_cached(sql)?;
    let before = c.total_changes();
    {
        let mut result = stmt.query(rusqlite::params_from_iter(params))?;
        while result.next()?.is_some() {}
    }
    let changes = if before == c.total_changes() { 0 } else { c.changes() };
    Ok(run_result(changes as f64, c.last_insert_rowid() as f64))
}

/// Runs `body` in a savepoint: kept when it succeeds, undone when it fails. In and out of a transaction.
fn savepoint<T>(
    c: &rusqlite::Connection,
    name: &str,
    body: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    c.execute_batch(&format!("SAVEPOINT {name}"))?;
    // A deferred constraint can fail at RELEASE of the outermost savepoint.
    let result = body(c).and_then(|v| c.execute_batch(&format!("RELEASE {name}")).map(|()| v));
    if result.is_err() {
        let _ = c.execute_batch(&format!("ROLLBACK TO {name}; RELEASE {name}"));
    }
    result
}

fn owned(sql: &str, params: &[Value]) -> Result<(String, Vec<Sql>)> {
    if params.iter().any(|v| matches!(v, Value::Array(_) | Value::Object(_))) {
        return Err(err("SQLite parameters must be scalar. Encode arrays and objects as JSON first."));
    }
    Ok((sql.to_string(), params.iter().map(to_sql).collect()))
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
            Box::pin(async move {
                let (sql, params) = owned(sql, params)?;
                self.with(move |c| rows(c, &sql, params)).await
            })
        }
        fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>> {
            Box::pin(async move {
                let (sql, params) = owned(sql, params)?;
                self.with(move |c| exec(c, &sql, params)).await
            })
        }
        fn dialect(&self) -> Option<&str> {
            Some("sqlite")
        }
        fn batch<'a>(&'a self, statements: &'a [SqlStatement]) -> Option<BoxFuture<'a, Result<Vec<Value>>>> {
            Some(Box::pin(async move {
                let items = statements.iter().map(|s| owned(&s.sql, &s.params)).collect::<Result<Vec<_>>>()?;
                self.with(move |c| batch_with(c, items)).await
            }))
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
    // Held by the blocking task even if its awaiting request is cancelled.
    _gate: Option<tokio::sync::OwnedMutexGuard<()>>,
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
async fn transaction_on(
    conn: &Conn,
    depth: u32,
    sql: [String; 3],
    body: TxBody<'_>,
    gate: Option<tokio::sync::OwnedMutexGuard<()>>,
) -> Result<Value> {
    let [begin, commit, undo] = sql;
    let live = Arc::new(AtomicBool::new(true));
    // Arm the guard inside the blocking task. Cancellation while BEGIN is being executed
    // must still roll back a successfully opened transaction before another caller can enter.
    let mut pending = Unfinished { conn: conn.clone(), live: live.clone(), sql: None, _gate: gate };
    let mut active = with(conn, move |c| {
        c.execute_batch(&begin)?;
        pending.sql = Some(undo);
        Ok(pending)
    })
    .await?;
    let tx: Arc<dyn Database> = Arc::new(SqliteTx { conn: conn.clone(), depth, live: live.clone() });
    let out = body(tx).await;
    live.store(false, Ordering::SeqCst);
    let success = out.is_ok();
    with(conn, move |c| {
        let Some(undo) = active.sql.take() else { return Ok(()) };
        if !success {
            return c.execute_batch(&undo);
        }
        if let Err(e) = c.execute_batch(&commit) {
            let _ = c.execute_batch(&undo);
            return Err(e);
        }
        Ok(())
    })
    .await?;
    out
}

impl Sqlite {
    /// Opens (or creates) a database file; `:memory:` for a temporary one.
    pub fn open(path: &str) -> Result<Sqlite> {
        let conn = rusqlite::Connection::open(path).map_err(err)?;
        if !path.is_empty() && path != fyrqo::defaults::SQLITE_PATH {
            conn.busy_timeout(std::time::Duration::from_millis(fyrqo::defaults::SQLITE_BUSY_TIMEOUT)).map_err(err)?;
            conn.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0)).map_err(err)?;
        }
        Ok(Sqlite { conn: Arc::new(Mutex::new(conn)), gate: Arc::new(tokio::sync::Mutex::new(())) })
    }

    /// Runs `f` once no transaction holds the connection.
    async fn with<T: Send + 'static>(
        &self,
        f: impl FnOnce(&rusqlite::Connection) -> rusqlite::Result<T> + Send + 'static,
    ) -> Result<T> {
        // A database job can be awaiting a statement when the runner claims its next job.
        // Release the gate when the blocking work completes, even if the job isn't polled again yet.
        let gate = self.gate.clone().lock_owned().await;
        with(&self.conn, move |c| {
            let _held = gate;
            f(c)
        })
        .await
    }
}

impl Database for Sqlite {
    statements!();
    fn transaction<'a>(&'a self, body: TxBody<'a>) -> Option<BoxFuture<'a, Result<Value>>> {
        Some(Box::pin(async move {
            let held = self.gate.clone().lock_owned().await;
            let sql = ["BEGIN IMMEDIATE".to_string(), "COMMIT".to_string(), "ROLLBACK".to_string()];
            transaction_on(&self.conn, 1, sql, body, Some(held)).await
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
            transaction_on(&self.conn, self.depth + 1, sql, body, None).await
        }))
    }
}

/// `ctx.kv` in a SQLite table (`fyrqo_kv`), so values survive restarts.
pub struct SqliteKv {
    db: Sqlite,
    writes: std::sync::atomic::AtomicU64,
}

impl SqliteKv {
    pub fn open(path: &str) -> Result<SqliteKv> {
        let db = Sqlite::open(path)?;
        db.conn
            .lock()
            .map_err(|_| fyrqo::other("sqlite: connection poisoned"))?
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS fyrqo_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires REAL);
                CREATE INDEX IF NOT EXISTS fyrqo_kv_expiry ON fyrqo_kv(expires) WHERE expires IS NOT NULL",
            )
            .map_err(err)?;
        Ok(SqliteKv { db, writes: std::sync::atomic::AtomicU64::new(0) })
    }

    fn sweep_due(&self) -> bool {
        self.writes
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            .wrapping_add(1)
            .is_multiple_of(fyrqo::defaults::SQLITE_KV_SWEEP_WRITES)
    }

    fn sweep(c: &rusqlite::Connection, now: f64) -> rusqlite::Result<()> {
        c.prepare_cached("DELETE FROM fyrqo_kv WHERE rowid IN (SELECT rowid FROM fyrqo_kv WHERE expires <= ? ORDER BY expires LIMIT ?)")?
            .execute(rusqlite::params![now,i64::try_from(2*fyrqo::defaults::SQLITE_KV_SWEEP_WRITES).unwrap_or(i64::MAX)])?;
        Ok(())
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
    #[allow(clippy::cast_precision_loss)]
    fn increment<'a>(&'a self, key: &'a str, ttl: u64) -> BoxFuture<'a, Result<u64>> {
        let key = key.to_owned();
        let now = expires_at(Some(0.0)).unwrap_or_default();
        let expires = expires_at(Some(ttl as f64));
        let sweep = self.sweep_due();
        Box::pin(async move {
            self.db
                .with(move |c| {
                    if sweep {
                        Self::sweep(c, now)?;
                    }
                    c.prepare_cached(
                        "INSERT INTO fyrqo_kv(key,value,expires) VALUES (?, '1', ?)
                  ON CONFLICT(key) DO UPDATE SET value=CASE WHEN expires<=? THEN 1 ELSE CAST(value AS INTEGER)+1 END,
                  expires=excluded.expires RETURNING CAST(value AS INTEGER)",
                    )?
                    .query_row(rusqlite::params![key, expires, now], |r| r.get::<_, i64>(0))
                })
                .await
                .map(i64::unsigned_abs)
        })
    }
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
        let sweep = if self.sweep_due() { expires_at(Some(0.0)) } else { None };
        Box::pin(async move {
            let text = text?;
            self.db
                .with(move |c| {
                    if let Some(now) = sweep {
                        Self::sweep(c, now)?;
                    }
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

    #[test]
    fn failed_release_rolls_back_and_run_consumes_rows() {
        assert!(owned("SELECT ?", &[Value::array(Vec::new())]).is_err());
        assert!(owned("SELECT ?", &[Value::object([("key", Value::Null)])]).is_err());
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys=ON;
          CREATE TABLE a(id INTEGER PRIMARY KEY);
          CREATE TABLE b(id INTEGER REFERENCES a DEFERRABLE INITIALLY DEFERRED)",
        )
        .unwrap();
        assert!(batch_with(&db, vec![("INSERT INTO b VALUES (1)".into(), vec![])]).is_err());
        assert!(db.is_autocommit());
        exec(&db, "INSERT INTO a VALUES (1) RETURNING id", vec![]).unwrap();
        exec(&db, "PRAGMA journal_mode=WAL", vec![]).unwrap();
        assert!(rows(&db, "SELECT * FROM b", vec![]).unwrap().is_empty());
        assert_eq!(rows(&db, "SELECT * FROM a", vec![]).unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_finished_statement_releases_the_gate_before_its_job_is_polled_again() {
        let db = Sqlite::open(":memory:").unwrap();
        let (done, started) = tokio::sync::oneshot::channel();
        let (release, wait) = std::sync::mpsc::channel();
        let job = db.with(move |_| {
            let _ = done.send(());
            let _ = wait.recv();
            Ok(())
        });
        tokio::pin!(job);
        assert!(futures_util::poll!(&mut job).is_pending());
        started.await.unwrap();
        release.send(()).unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(3), db.query("SELECT 1", &[])).await.unwrap().unwrap();
        job.await.unwrap();
    }

    #[tokio::test]
    async fn cancelling_a_pending_begin_cannot_leave_an_open_transaction() {
        let db = Sqlite::open(":memory:").unwrap();
        let conn = db.conn.clone();
        let (locked, ready) = tokio::sync::oneshot::channel();
        let (release, wait) = std::sync::mpsc::channel();
        let held = tokio::task::spawn_blocking(move || {
            let _held = conn.lock().unwrap();
            let _ = locked.send(());
            let _ = wait.recv();
        });
        ready.await.unwrap();
        let mut tx = db.transaction(Box::new(|_| Box::pin(async { Ok(Value::Null) }))).unwrap();
        assert!(futures_util::poll!(&mut tx).is_pending());
        drop(tx);
        assert!(db.gate.try_lock().is_err());
        release.send(()).unwrap();
        held.await.unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_secs(3), db.with(|c| Ok(c.is_autocommit())))
                .await
                .unwrap()
                .unwrap()
        );
    }

    #[tokio::test]
    async fn writes_collect_expired_rows_without_reads() {
        fyrqo::platform::set_current(std::sync::Arc::new(fyrqo::platform::TestPlatform::default()));
        let kv = SqliteKv::open(":memory:").unwrap();
        kv.set("stale", &Value::Null, Some(0.0)).await.unwrap();
        for n in 0..fyrqo::defaults::SQLITE_KV_SWEEP_WRITES {
            kv.increment(&n.to_string(), 60).await.unwrap();
        }
        let left: i64 = kv
            .db
            .with(|c| c.query_row("SELECT count(*) FROM fyrqo_kv WHERE key='stale'", [], |r| r.get(0)))
            .await
            .unwrap();
        assert_eq!(left, 0);
    }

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
