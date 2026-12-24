//! The built-in drivers of the native server pass the conformance checks of `fyrqo::data::conformance`, the same
//! checks (by name) the TS drivers pass in `fyrqo/test/drivers`.
#![cfg(feature = "sqlite")]

use fyrqo::data::conformance::{self, KvOptions};
use fyrqo::data::{Database, SqlStatement, TxBody};
use fyrqo::jobs::{DatabaseQueue, JobQueue, MemoryQueue};
use fyrqo::platform::{Platform, TestPlatform};
use fyrqo::spec::JobRecord;
use fyrqo::{BoxFuture, Value};
use fyrqo_server::file_store::FsFiles;
use fyrqo_server::sqlite::{Sqlite, SqliteKv};
use std::sync::Arc;

/// The system clock and tokio's timers.
struct Timers;

impl Platform for Timers {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        drop(task);
    }
    fn now_ms(&self) -> f64 {
        TestPlatform::default().now_ms()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(tokio::time::sleep(std::time::Duration::from_millis(ms)))
    }
}

fn dir() -> std::path::PathBuf {
    let d =
        std::env::temp_dir().join(format!("fyrqo-drivers-{}-{}", std::process::id(), TestPlatform::default().now_ms()));
    std::fs::create_dir_all(&d).unwrap();
    d
}

#[tokio::test(flavor = "multi_thread")]
async fn the_built_in_drivers_pass_the_conformance_checks() {
    fyrqo::platform::set_current(Arc::new(Timers));
    let kv = SqliteKv::open(":memory:").unwrap();
    let failures = conformance::kv_store(&kv, KvOptions::default()).await;
    assert!(failures.is_empty(), "sqlite kv: {failures:#?}");

    let db = Sqlite::open(":memory:").unwrap();
    let failures = conformance::database(&db).await;
    assert!(failures.is_empty(), "sqlite: {failures:#?}");
    let file = dir().join("app.db");
    let failures = conformance::database(&Sqlite::open(file.to_str().unwrap()).unwrap()).await;
    assert!(failures.is_empty(), "sqlite in a file: {failures:#?}");

    let files = FsFiles::new(dir().to_string_lossy().into_owned());
    let failures = conformance::file_store(&files).await;
    assert!(failures.is_empty(), "fs files: {failures:#?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_nested_transaction_is_a_savepoint_and_a_handle_after_its_end_fails() {
    let db = Arc::new(Sqlite::open(":memory:").unwrap());
    db.run("CREATE TABLE t (name TEXT)", &[]).await.unwrap();
    let leaked: Arc<std::sync::Mutex<Option<Arc<dyn Database>>>> = Arc::default();
    let keep = leaked.clone();
    let body: TxBody<'_> = Box::new(move |tx: Arc<dyn Database>| {
        Box::pin(async move {
            tx.run("INSERT INTO t VALUES (?)", &[Value::from("outer")]).await?;
            let undone: TxBody<'_> = Box::new(|inner: Arc<dyn Database>| {
                Box::pin(async move {
                    inner.run("INSERT INTO t VALUES (?)", &[Value::from("inner")]).await?;
                    Err(fyrqo::other("undo inner"))
                })
            });
            assert!(tx.transaction(undone).unwrap().await.is_err());
            let kept: TxBody<'_> = Box::new(|inner: Arc<dyn Database>| {
                Box::pin(async move { inner.run("INSERT INTO t VALUES (?)", &[Value::from("kept")]).await })
            });
            tx.transaction(kept).unwrap().await?;
            *keep.lock().unwrap() = Some(tx);
            Ok(Value::Undefined)
        })
    });
    db.transaction(body).unwrap().await.unwrap();
    let rows = db.query("SELECT name FROM t ORDER BY name", &[]).await.unwrap();
    let names: Vec<String> = rows.iter().map(|r| r.get("name").to_js_string()).collect();
    assert_eq!(names, ["kept", "outer"]);
    let tx = leaked.lock().unwrap().take().unwrap();
    let late = tx.run("INSERT INTO t VALUES (?)", &[Value::from("late")]).await.unwrap_err();
    assert!(late.to_string().contains("this transaction has ended"), "{late}");
}

/// As `packages/fyrqo/test/jobs/queue.test.ts` has it of the TS drivers.
#[tokio::test]
async fn what_is_noted_of_a_run_changes_nothing_once_a_later_one_holds_the_job() {
    let db: Arc<dyn Database> = Arc::new(Sqlite::open(":memory:").unwrap());
    let queues: [Arc<dyn JobQueue>; 2] = [Arc::new(MemoryQueue::new(10, 10)), Arc::new(DatabaseQueue::new(db))];
    for queue in queues {
        queue.push(JobRecord { id: "job".into(), name: "slow".into(), ..JobRecord::default() }).await.unwrap();
        let claim = async |now: f64, until: f64| queue.claim("slow", 1, now, until).await.unwrap().pop();
        let first = claim(1000.0, 2000.0).await.unwrap();
        let second = claim(2001.0, 9000.0).await.unwrap();
        // The queue was told late, or a second time, because it had not answered.
        queue.fail(&first, "boom", Some(2100.0), 2050.0).await.unwrap();
        queue.fail(&first, "boom", None, 2050.0).await.unwrap();
        queue.release(std::slice::from_ref(&first)).await.unwrap();
        assert!(claim(3000.0, 9000.0).await.is_none(), "the second run goes on");
        assert!(queue.failed(5).await.unwrap().is_empty());
        queue.fail(&second, "boom", Some(3500.0), 3000.0).await.unwrap();
        assert_eq!(claim(4000.0, 9000.0).await.unwrap().attempts, 3);
    }
}

/// As on a full disk: SQLite rolls back itself, and there is nothing left to undo.
#[tokio::test(flavor = "multi_thread")]
async fn a_failure_after_which_sqlite_has_rolled_back_itself_keeps_its_message() {
    const BIG: &str = "INSERT INTO t VALUES (zeroblob(100000))";
    fn insert<'a>() -> TxBody<'a> {
        Box::new(|tx: Arc<dyn Database>| Box::pin(async move { tx.run(BIG, &[]).await }))
    }
    let db = Sqlite::open(":memory:").unwrap();
    db.run("CREATE TABLE t (name TEXT)", &[]).await.unwrap();
    db.query("PRAGMA max_page_count = 5", &[]).await.unwrap();
    let nested: TxBody<'_> =
        Box::new(|tx: Arc<dyn Database>| Box::pin(async move { tx.transaction(insert()).unwrap().await }));
    let batch = [SqlStatement { sql: BIG.into(), params: vec![] }];
    for refused in [
        db.run(BIG, &[]).await.unwrap_err(),
        db.batch(&batch).unwrap().await.unwrap_err(),
        db.transaction(insert()).unwrap().await.unwrap_err(),
        db.transaction(nested).unwrap().await.unwrap_err(),
    ] {
        assert!(refused.to_string().contains("disk is full"), "{refused}");
    }
    db.run("INSERT INTO t VALUES ('fits')", &[]).await.unwrap();
    assert_eq!(db.query("SELECT name FROM t", &[]).await.unwrap().len(), 1);
}
