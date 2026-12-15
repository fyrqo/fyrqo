//! The conformance checks a driver passes to behave as the built-in ones do (RFC 0023): the Rust side of
//! `fyrqo/test/drivers`, with checks of the same names (a TS test keeps the two lists in step). Each function runs
//! every check on the store it is given and returns the ones that failed; an empty list is a pass.
//!
//! ```ignore
//! let failures = fyrqo::data::conformance::database(&MyDb::connect(url)?).await;
//! assert!(failures.is_empty(), "{failures:#?}");
//! ```
//!
//! The checks use keys and tables of their own (`fyrqo-conformance-…`) and remove what they wrote. The expiry
//! check waits with the current platform's `sleep` (`fyrqo::platform::set_current`).

use super::{Database, FileStore, KvStore, SqlStatement};
use crate::js::Value;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

/// A check that failed, and what differed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failure {
    pub check: &'static str,
    pub message: String,
}

/// The names of the KV checks, as `kvConformance` of `fyrqo/test/drivers` names them.
pub const KV_CHECKS: &[&str] = &[
    "kv: a missing key is null",
    "kv: values round-trip as JSON",
    "kv: a read is a copy",
    "kv: set replaces the value",
    "kv: keys are exact strings",
    "kv: delete removes, and a missing key is no error",
    "kv: a value with a ttl expires",
    "kv: a value that is not JSON rejects",
];

/// The names of the database checks, as `databaseConformance` names them.
pub const DATABASE_CHECKS: &[&str] = &[
    "db: run inserts and reports one change",
    "db: rows are objects in the order of the columns",
    "db: values round-trip, and undefined is NULL",
    "db: a query without rows is an empty list",
    "db: run counts the rows it changed",
    "db: bad SQL rejects",
    "db: dialect, when given, names the SQL",
    "db: a transaction commits what it ran, and returns its value",
    "db: a transaction that throws rolls back, and the error goes on",
    "db: statements outside a transaction never land in it",
    "db: a batch runs in order and reports each statement",
    "db: a batch with a failing statement changes nothing",
];

/// The names of the file checks (Rust file bodies are text, so the stream checks are TS-only).
pub const FILE_CHECKS: &[&str] = &[
    "files: a missing file is null",
    "files: delete removes, and a missing key is no error",
    "files: list gives the keys under a prefix, sorted",
];

type Outcome = std::result::Result<(), String>;

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A name no other check run uses: the time and a counter.
fn unique() -> String {
    let now = crate::platform::current().map_or(0.0, |p| p.now_ms());
    format!("fyrqo-conformance-{:x}-{}", now as u64, COUNTER.fetch_add(1, Ordering::Relaxed))
}

fn json(v: &Value) -> String {
    v.to_json().unwrap_or_else(|| "undefined".into())
}

/// Equal as JSON, key order included.
fn same(what: &str, actual: &Value, expected: &str) -> Outcome {
    let got = json(actual);
    let want = json(&crate::js::parse(expected).map_err(|e| e.to_string())?);
    if got == want { Ok(()) } else { Err(format!("{what}: expected {want}, got {got}")) }
}

fn ok<T>(what: &str, r: crate::Result<T>) -> std::result::Result<T, String> {
    r.map_err(|e| format!("{what}: {e}"))
}

fn rejects<T>(what: &str, r: crate::Result<T>) -> Outcome {
    if r.is_err() { Ok(()) } else { Err(format!("{what}: expected an error, and it succeeded")) }
}

async fn wait(ms: u64) -> Outcome {
    match crate::platform::current() {
        Some(p) => {
            p.sleep(ms).await;
            Ok(())
        }
        None => Err("no platform to wait with (fyrqo::platform::set_current)".into()),
    }
}

fn record(failures: &mut Vec<Failure>, check: &'static str, outcome: Outcome) {
    if let Err(message) = outcome {
        failures.push(Failure { check, message });
    }
}

/// Options of [`kv_store`].
#[derive(Debug, Clone, Copy)]
pub struct KvOptions {
    /// The ttl (seconds) the expiry check sets, then waits out; `None` skips the wait (a store whose shortest TTL
    /// is long, like Workers KV's 60 seconds).
    pub ttl: Option<f64>,
}

impl Default for KvOptions {
    fn default() -> Self {
        KvOptions { ttl: Some(0.05) }
    }
}

/// Runs the KV checks on `kv`: JSON values, copies, overwrite, delete, expiry, refused values.
pub async fn kv_store(kv: &dyn KvStore, options: KvOptions) -> Vec<Failure> {
    let mut failures = Vec::new();
    let prefix = unique();
    let key = |k: &str| format!("{prefix}:{k}");
    let mut used: Vec<String> = Vec::new();
    for (i, check) in KV_CHECKS.iter().enumerate() {
        let outcome = kv_check(kv, i, &key, &mut used, options).await;
        record(&mut failures, check, outcome);
    }
    for k in used {
        let _ = kv.delete(&k).await;
    }
    failures
}

async fn kv_check(
    kv: &dyn KvStore,
    which: usize,
    key: &impl Fn(&str) -> String,
    used: &mut Vec<String>,
    options: KvOptions,
) -> Outcome {
    let mut k = |name: &str| {
        let full = key(name);
        used.push(full.clone());
        full
    };
    match which {
        0 => same("get of a key never set", &ok("get", kv.get(&k("none")).await)?, "null"),
        1 => {
            let values = [
                r#"{"n":1,"list":[1,"x",true,null],"nested":{"a":{"b":"c"}}}"#,
                "[3,2,1]",
                r#""text with \"quotes\", \\ and ü""#,
                "0",
                "-1.5",
                "true",
                "false",
                r#""""#,
            ];
            for (i, text) in values.iter().enumerate() {
                let name = k(&format!("v{i}"));
                let v = crate::js::parse(text).map_err(|e| e.to_string())?;
                ok("set", kv.set(&name, &v, None).await)?;
                same(&format!("get after set({text})"), &ok("get", kv.get(&name).await)?, text)?;
            }
            Ok(())
        }
        2 => {
            let name = k("copy");
            ok("set", kv.set(&name, &crate::js::parse(r#"{"n":1}"#).map_err(|e| e.to_string())?, None).await)?;
            let _first = ok("get", kv.get(&name).await)?;
            same("a second read", &ok("get", kv.get(&name).await)?, r#"{"n":1}"#)
        }
        3 => {
            let name = k("k");
            ok("set", kv.set(&name, &Value::from("first"), None).await)?;
            ok("set", kv.set(&name, &crate::js::parse(r#"{"second":true}"#).map_err(|e| e.to_string())?, None).await)?;
            same("get after two sets", &ok("get", kv.get(&name).await)?, r#"{"second":true}"#)
        }
        4 => {
            let (upper, lower) = (k("Case/with spaces:ü"), k("case/with spaces:ü"));
            ok("set", kv.set(&upper, &Value::Number(1.0), None).await)?;
            ok("set", kv.set(&lower, &Value::Number(2.0), None).await)?;
            same("the first key", &ok("get", kv.get(&upper).await)?, "1")?;
            same("the key differing in case", &ok("get", kv.get(&lower).await)?, "2")
        }
        5 => {
            let name = k("gone");
            ok("set", kv.set(&name, &Value::Number(1.0), None).await)?;
            ok("delete", kv.delete(&name).await)?;
            same("get after delete", &ok("get", kv.get(&name).await)?, "null")?;
            ok("delete of a key never set", kv.delete(&k("never-set")).await)
        }
        6 => {
            let (short, kept) = (k("short"), k("kept"));
            ok("set", kv.set(&short, &Value::from("soon gone"), Some(options.ttl.unwrap_or(3600.0))).await)?;
            same("get before the ttl ends", &ok("get", kv.get(&short).await)?, r#""soon gone""#)?;
            ok("set", kv.set(&kept, &Value::from("stays"), None).await)?;
            let Some(ttl) = options.ttl else { return Ok(()) };
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            wait((ttl * 1000.0) as u64 + 50).await?;
            same("get after the ttl", &ok("get", kv.get(&short).await)?, "null")?;
            same("a key set without a ttl", &ok("get", kv.get(&kept).await)?, r#""stays""#)
        }
        _ => rejects("set(undefined)", kv.set(&k("undef"), &Value::Undefined, None).await),
    }
}

/// Runs the database checks on `db`: rows, values, `run` results, errors, and `transaction`, `batch` and
/// `dialect` when the driver has them.
pub async fn database(db: &dyn Database) -> Vec<Failure> {
    let mut failures = Vec::new();
    for (i, check) in DATABASE_CHECKS.iter().enumerate() {
        let table = unique().replace('-', "_");
        let outcome =
            match db.run(&format!("CREATE TABLE {table} (id INTEGER PRIMARY KEY, name TEXT, score REAL)"), &[]).await {
                Ok(_) => {
                    let out = db_check(db, i, &table).await;
                    let _ = db.run(&format!("DROP TABLE {table}"), &[]).await;
                    out
                }
                Err(e) => Err(format!("CREATE TABLE: {e}")),
            };
        record(&mut failures, check, outcome);
    }
    failures
}

fn values(items: &[Value]) -> Vec<Value> {
    items.to_vec()
}

fn changes(what: &str, r: &Value, n: f64) -> Outcome {
    if r.get("changes").to_number() != n {
        return Err(format!("{what}: expected {n} changes, got {}", json(&r.get("changes"))));
    }
    if !matches!(r.get("lastInsertRowid"), Value::Number(_)) {
        return Err(format!("{what}: lastInsertRowid is not a number"));
    }
    Ok(())
}

async fn names(db: &dyn Database, t: &str) -> std::result::Result<Value, String> {
    let rows = ok("query", db.query(&format!("SELECT name FROM {t} ORDER BY id"), &[]).await)?;
    Ok(Value::array(rows.iter().map(|r| r.get("name")).collect()))
}

async fn insert(db: &dyn Database, t: &str, id: f64, name: &str) -> Outcome {
    ok(
        "insert",
        db.run(&format!("INSERT INTO {t} (id, name) VALUES (?, ?)"), &[Value::Number(id), Value::from(name)]).await,
    )
    .map(|_| ())
}

async fn db_check(db: &dyn Database, which: usize, t: &str) -> Outcome {
    let insert3 = format!("INSERT INTO {t} (id, name, score) VALUES (?, ?, ?)");
    match which {
        0 => {
            let r = ok(
                "insert",
                db.run(&insert3, &values(&[Value::Number(1.0), Value::from("a"), Value::Number(1.5)])).await,
            )?;
            changes("insert", &r, 1.0)
        }
        1 => {
            ok("insert", db.run(&insert3, &[Value::Number(1.0), Value::from("Ann"), Value::Number(2.5)]).await)?;
            let rows = ok("query", db.query(&format!("SELECT score, name, id FROM {t}"), &[]).await)?;
            same("the row", &Value::array(rows), r#"[{"score":2.5,"name":"Ann","id":1}]"#)
        }
        2 => {
            let text = "quotes ' \" and ü, 🦀";
            ok("insert", db.run(&insert3, &[Value::Number(1.0), Value::from(text), Value::Number(-0.25)]).await)?;
            ok("insert", db.run(&insert3, &[Value::Number(2.0), Value::Null, Value::Undefined]).await)?;
            let rows = ok("query", db.query(&format!("SELECT id, name, score FROM {t} ORDER BY id"), &[]).await)?;
            let want = format!(
                r#"[{{"id":1,"name":{},"score":-0.25}},{{"id":2,"name":null,"score":null}}]"#,
                json(&Value::from(text))
            );
            same("the rows", &Value::array(rows), &want)
        }
        3 => {
            let rows =
                ok("query", db.query(&format!("SELECT id FROM {t} WHERE id = ?"), &[Value::Number(42.0)]).await)?;
            same("no rows", &Value::array(rows), "[]")
        }
        4 => {
            for id in [1.0, 2.0, 3.0] {
                insert(db, t, id, "x").await?;
            }
            let r = ok(
                "update",
                db.run(&format!("UPDATE {t} SET name = ? WHERE id > ?"), &[Value::from("y"), Value::Number(1.0)]).await,
            )?;
            changes("update", &r, 2.0)?;
            let r = ok("delete", db.run(&format!("DELETE FROM {t} WHERE id = ?"), &[Value::Number(3.0)]).await)?;
            changes("delete", &r, 1.0)
        }
        5 => {
            rejects("a query on a missing table", db.query(&format!("SELECT * FROM {t}_missing"), &[]).await)?;
            rejects("a statement with a syntax error", db.run(&format!("INSERT INTO {t} VALUES ("), &[]).await)
        }
        6 => match db.dialect() {
            Some("") => Err("dialect: expected a name, got \"\"".into()),
            _ => Ok(()),
        },
        7 => transaction_commits(db, t).await,
        8 => transaction_rolls_back(db, t).await,
        9 => outside_waits(db, t).await,
        10 => batch_in_order(db, t).await,
        _ => batch_atomic(db, t).await,
    }
}

async fn transaction_commits(db: &dyn Database, t: &str) -> Outcome {
    let table = t.to_string();
    let body: super::TxBody<'_> = Box::new(move |tx: Arc<dyn Database>| {
        Box::pin(async move {
            tx.run(&format!("INSERT INTO {table} (id, name) VALUES (?, ?)"), &[Value::Number(1.0), Value::from("in")])
                .await?;
            let inside = names(tx.as_ref(), &table).await.map_err(crate::other)?;
            if json(&inside) != r#"["in"]"# {
                return Err(crate::other(format!("a read inside the transaction: got {}", json(&inside))));
            }
            Ok(Value::from("value"))
        })
    });
    let Some(run) = db.transaction(body) else { return Ok(()) };
    same("what transaction() returned", &ok("transaction", run.await)?, r#""value""#)?;
    same("the rows after commit", &names(db, t).await?, r#"["in"]"#)
}

async fn transaction_rolls_back(db: &dyn Database, t: &str) -> Outcome {
    let table = t.to_string();
    let body: super::TxBody<'_> = Box::new(move |tx: Arc<dyn Database>| {
        Box::pin(async move {
            tx.run(
                &format!("INSERT INTO {table} (id, name) VALUES (?, ?)"),
                &[Value::Number(1.0), Value::from("undone")],
            )
            .await?;
            Err(crate::other("undo"))
        })
    });
    let Some(run) = db.transaction(body) else { return Ok(()) };
    match run.await {
        Ok(_) => return Err("a transaction that throws: expected an error, and it succeeded".into()),
        Err(e) if !e.to_string().contains("undo") => {
            return Err(format!("the rejection: expected the error the transaction threw, got {e}"));
        }
        Err(_) => {}
    }
    same("the rows after rollback", &names(db, t).await?, "[]")
}

async fn outside_waits(db: &dyn Database, t: &str) -> Outcome {
    let table = t.to_string();
    let body: super::TxBody<'_> = Box::new(move |tx: Arc<dyn Database>| {
        Box::pin(async move {
            tx.run(
                &format!("INSERT INTO {table} (id, name) VALUES (?, ?)"),
                &[Value::Number(1.0), Value::from("undone")],
            )
            .await?;
            // Meanwhile a statement outside starts: it must not be rolled back with the transaction.
            wait(10).await.map_err(crate::other)?;
            Err(crate::other("undo"))
        })
    });
    let Some(run) = db.transaction(body) else { return Ok(()) };
    let params = [Value::Number(2.0), Value::from("outside")];
    let sql = format!("INSERT INTO {t} (id, name) VALUES (?, ?)");
    let outside = async {
        // Started once the transaction has.
        wait(1).await?;
        ok("the statement outside", db.run(&sql, &params).await).map(|_| ())
    };
    let (inside, outside) = futures_util::future::join(run, outside).await;
    rejects("a transaction that throws", inside)?;
    outside?;
    same("the rows", &names(db, t).await?, r#"["outside"]"#)
}

fn statement(sql: String, params: &[Value]) -> SqlStatement {
    SqlStatement { sql, params: params.to_vec() }
}

async fn batch_in_order(db: &dyn Database, t: &str) -> Outcome {
    let insert = format!("INSERT INTO {t} (id, name) VALUES (?, ?)");
    let statements = [
        statement(insert.clone(), &[Value::Number(1.0), Value::from("a")]),
        statement(insert, &[Value::Number(2.0), Value::from("b")]),
        statement(format!("UPDATE {t} SET name = ? WHERE id = ?"), &[Value::from("c"), Value::Number(1.0)]),
    ];
    let Some(run) = db.batch(&statements) else { return Ok(()) };
    let results = ok("batch", run.await)?;
    if results.len() != 3 {
        return Err(format!("results: expected 3, got {}", results.len()));
    }
    for (i, r) in results.iter().enumerate() {
        changes(&format!("statement {}", i + 1), r, 1.0)?;
    }
    same("the rows", &names(db, t).await?, r#"["c","b"]"#)?;
    match db.batch(&[]) {
        Some(empty) => same("an empty batch", &Value::array(ok("batch", empty.await)?), "[]"),
        None => Err("batch: offered once, then not".into()),
    }
}

async fn batch_atomic(db: &dyn Database, t: &str) -> Outcome {
    let insert = format!("INSERT INTO {t} (id, name) VALUES (?, ?)");
    let statements = [
        statement(insert.clone(), &[Value::Number(1.0), Value::from("a")]),
        statement(insert, &[Value::Number(1.0), Value::from("same id")]),
    ];
    let Some(run) = db.batch(&statements) else { return Ok(()) };
    rejects("a batch whose second statement fails", run.await)?;
    same("the rows", &names(db, t).await?, "[]")
}

/// Runs the file checks on `files` (text bodies): missing files, delete, and listing by prefix.
pub async fn file_store(files: &dyn FileStore) -> Vec<Failure> {
    let mut failures = Vec::new();
    for (i, check) in FILE_CHECKS.iter().enumerate() {
        let prefix = format!("{}/", unique());
        let outcome = file_check(files, i, &prefix).await;
        if let Ok(keys) = files.list(&prefix).await {
            for k in keys {
                let _ = files.delete(&k).await;
            }
        }
        record(&mut failures, check, outcome);
    }
    failures
}

async fn file_check(files: &dyn FileStore, which: usize, prefix: &str) -> Outcome {
    let key = |k: &str| format!("{prefix}{k}");
    match which {
        0 => match ok("get", files.get_text(&key("none.txt")).await)? {
            None => Ok(()),
            Some(t) => Err(format!("get of a key never put: expected null, got {t:?}")),
        },
        1 => {
            ok("put", files.put(&key("gone"), "x", None).await)?;
            ok("delete", files.delete(&key("gone")).await)?;
            if ok("get", files.get_text(&key("gone")).await)?.is_some() {
                return Err("get after delete: expected null".into());
            }
            ok("delete of a key never put", files.delete(&key("never-put")).await)
        }
        _ => {
            for k in ["b/2", "a", "b/1", "c"] {
                ok("put", files.put(&key(k), k, Some("text/plain")).await)?;
            }
            let list = |keys: Vec<String>| Value::array(keys.into_iter().map(Value::from).collect());
            let want = |ks: &[&str]| json(&Value::array(ks.iter().map(|k| Value::from(key(k))).collect()));
            same("list(prefix)", &list(ok("list", files.list(&key("b/")).await)?), &want(&["b/1", "b/2"]))?;
            same(
                "list(the whole prefix)",
                &list(ok("list", files.list(&key("")).await)?),
                &want(&["a", "b/1", "b/2", "c"]),
            )?;
            same("list(a prefix with no keys)", &list(ok("list", files.list(&key("z")).await)?), "[]")
        }
    }
}
