//! Several stores on one SQLite file (`ctx.db`, `ctx.kv`, another program): reads pass, and writes take turns. And a
//! caller that nobody polls while it waits holds nobody up: a late region of a page is polled only while its visitor
//! reads.
#![cfg(feature = "sqlite")]

use futures_util::poll;
use fyrqo::Value;
use fyrqo::data::{Database, KvStore, TxBody};
use fyrqo_server::sqlite::{Sqlite, SqliteKv};
use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Notify;
use tokio::task::JoinHandle;

/// `app.db` in a folder of its own, which goes with it.
struct TempFile(std::path::PathBuf);

impl TempFile {
    fn new(name: &str) -> TempFile {
        let dir = std::env::temp_dir().join(format!("fyrqo-sqlite-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        TempFile(dir)
    }
    fn path(&self) -> String {
        self.0.join("app.db").to_str().unwrap().to_string()
    }
    /// `ctx.db` with a table and `ctx.kv` with a value, both on this file.
    async fn stores(&self) -> (Arc<Sqlite>, Arc<SqliteKv>) {
        let db = Arc::new(Sqlite::open(&self.path()).unwrap());
        db.run("CREATE TABLE stock (n INTEGER)", &[]).await.unwrap();
        db.run("INSERT INTO stock VALUES (10)", &[]).await.unwrap();
        let kv = Arc::new(SqliteKv::open(&self.path()).unwrap());
        kv.set("session", &Value::from("old"), None).await.unwrap();
        (db, kv)
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn ms(n: u64) {
    tokio::time::sleep(Duration::from_millis(n)).await;
}

/// `f`, which must not have to wait for long.
async fn soon<T>(what: &str, f: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(2), f).await.unwrap_or_else(|_| panic!("{what}: still waiting"))
}

/// A transaction that takes one from the stock, waits until it is told to end, and takes another one.
async fn open_transaction(db: &Arc<Sqlite>) -> (Arc<Notify>, JoinHandle<()>) {
    let (opened, end) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let (db, told, wait) = (db.clone(), opened.clone(), end.clone());
    let task = tokio::spawn(async move {
        let body: TxBody<'_> = Box::new(move |tx| {
            Box::pin(async move {
                tx.run("UPDATE stock SET n = n - 1", &[]).await?;
                told.notify_one();
                wait.notified().await;
                tx.run("UPDATE stock SET n = n - 1", &[]).await
            })
        });
        db.transaction(body).unwrap().await.unwrap();
    });
    opened.notified().await;
    (end, task)
}

async fn stock(db: &Sqlite) -> f64 {
    db.query("SELECT n FROM stock", &[]).await.unwrap()[0].get("n").to_number()
}

#[tokio::test(flavor = "multi_thread")]
async fn kv_reads_pass_an_open_transaction_and_kv_writes_go_before_the_next_one() {
    let file = TempFile::new("turns");
    let (db, kv) = file.stores().await;
    let order = Arc::new(Mutex::new(Vec::new()));
    let (end, first) = open_transaction(&db).await;
    let second = {
        let (db, order) = (db.clone(), order.clone());
        tokio::spawn(async move {
            let body: TxBody<'_> = Box::new(|tx| {
                Box::pin(async move {
                    ms(100).await;
                    tx.run("UPDATE stock SET n = n - 1", &[]).await
                })
            });
            db.transaction(body).unwrap().await.unwrap();
            order.lock().unwrap().push("second transaction");
        })
    };
    ms(20).await;
    let set = {
        let (kv, order) = (kv.clone(), order.clone());
        tokio::spawn(async move {
            kv.set("session", &Value::from("new"), None).await.unwrap();
            order.lock().unwrap().push("set");
        })
    };
    ms(20).await;
    let seen = soon("a read", kv.get("session")).await.unwrap();
    assert_eq!(seen.as_str(), Some("old"), "what is committed");
    end.notify_one();
    for task in [first, set, second] {
        soon("a write", task).await.unwrap();
    }
    assert_eq!(*order.lock().unwrap(), ["set", "second transaction"]);
    assert_eq!(kv.get("session").await.unwrap().as_str(), Some("new"));
    assert_eq!(stock(&db).await, 7.0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_statement_that_nobody_polls_while_it_waits_holds_nobody_up() {
    let file = TempFile::new("unpolled");
    let (db, kv) = file.stores().await;
    let one = Value::from(1);
    let (end, first) = open_transaction(&db).await;
    let mut read = db.query("SELECT n FROM stock", &[]);
    let mut write = kv.set("a", &one, None);
    assert!(poll!(&mut read).is_pending());
    assert!(poll!(&mut write).is_pending());
    ms(20).await;
    end.notify_one();
    first.await.unwrap();
    soon("the next statement", db.run("UPDATE stock SET n = 0", &[])).await.unwrap();
    soon("the next ctx.kv write", kv.set("b", &one, None)).await.unwrap();
    // They were first in line, and their answers are there when somebody asks.
    assert_eq!(soon("the read", read).await.unwrap()[0].get("n").to_number(), 8.0);
    soon("the write", write).await.unwrap();
    assert_eq!(kv.get("a").await.unwrap().to_number(), 1.0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_statement_dropped_while_it_waits_never_runs() {
    let file = TempFile::new("dropped");
    let (db, kv) = file.stores().await;
    let gone = Value::from("gone");
    let (end, first) = open_transaction(&db).await;
    let mut run = db.run("UPDATE stock SET n = 100", &[]);
    let mut set = kv.set("session", &gone, None);
    assert!(poll!(&mut run).is_pending());
    assert!(poll!(&mut set).is_pending());
    ms(20).await;
    drop((run, set));
    end.notify_one();
    first.await.unwrap();
    kv.set("other", &gone, None).await.unwrap();
    assert_eq!(stock(&db).await, 8.0);
    assert_eq!(kv.get("session").await.unwrap().as_str(), Some("old"));
}

#[tokio::test(flavor = "multi_thread")]
async fn while_another_program_writes_reads_pass_and_writes_wait() {
    let file = TempFile::new("program");
    let (db, kv) = file.stores().await;
    let other = rusqlite::Connection::open(file.path()).unwrap();
    other.execute_batch("BEGIN IMMEDIATE").unwrap();
    let set = {
        let kv = kv.clone();
        tokio::spawn(async move { kv.set("session", &Value::from("new"), None).await })
    };
    ms(50).await;
    assert_eq!(soon("a ctx.kv read", kv.get("session")).await.unwrap().as_str(), Some("old"));
    let run = {
        let db = db.clone();
        tokio::spawn(async move { db.run("UPDATE stock SET n = 5", &[]).await })
    };
    ms(50).await;
    assert!(!set.is_finished() && !run.is_finished());
    other.execute_batch("COMMIT").unwrap();
    soon("the ctx.kv write", set).await.unwrap().unwrap();
    soon("the ctx.db write", run).await.unwrap().unwrap();
    assert_eq!(kv.get("session").await.unwrap().as_str(), Some("new"));
    assert_eq!(stock(&db).await, 5.0);
}

#[test]
fn several_programs_open_a_new_file_at_once() {
    for n in 0..20 {
        let file = TempFile::new(&format!("open-{n}"));
        let together = std::sync::Barrier::new(8);
        std::thread::scope(|s| {
            for _ in 0..8 {
                s.spawn(|| {
                    together.wait();
                    Sqlite::open(&file.path()).unwrap();
                });
            }
        });
    }
}

/// What the copy of a file has, alone, without the ones SQLite keeps beside it.
async fn titles_in_a_copy(file: &str) -> Vec<Value> {
    let copy = format!("{file}.copy");
    std::fs::copy(file, &copy).unwrap();
    Sqlite::open(&copy).unwrap().query("SELECT title FROM posts", &[]).await.unwrap()
}

#[tokio::test]
async fn a_file_that_exists_keeps_its_journal_mode_and_one_that_can_only_be_read_is_read() {
    let file = TempFile::new("mode");
    let path = file.path();
    let first = rusqlite::Connection::open(&path).unwrap();
    first.execute_batch("CREATE TABLE posts (title TEXT)").unwrap();
    drop(first);
    let db = Sqlite::open(&path).unwrap();
    db.run("INSERT INTO posts VALUES ('hello')", &[]).await.unwrap();
    let mode = db.query("PRAGMA journal_mode", &[]).await.unwrap();
    assert_eq!(mode[0].get("journal_mode").as_str(), Some("delete"));
    // So a plain copy of the file has everything, as it always had.
    assert_eq!(titles_in_a_copy(&path).await[0].get("title").as_str(), Some("hello"));
    drop(db);
    let mut only_read = std::fs::metadata(&path).unwrap().permissions();
    only_read.set_readonly(true);
    std::fs::set_permissions(&path, only_read).unwrap();
    let rows = Sqlite::open(&path).unwrap().query("SELECT title FROM posts", &[]).await.unwrap();
    assert_eq!(rows[0].get("title").as_str(), Some("hello"));
}

#[tokio::test]
async fn a_new_file_is_in_wal_mode_and_sqlite_writes_a_whole_copy_of_it_while_it_is_in_use() {
    let file = TempFile::new("backup");
    let db = Sqlite::open(&file.path()).unwrap();
    db.run("CREATE TABLE posts (title TEXT)", &[]).await.unwrap();
    db.run("INSERT INTO posts VALUES ('hello')", &[]).await.unwrap();
    let mode = db.query("PRAGMA journal_mode", &[]).await.unwrap();
    assert_eq!(mode[0].get("journal_mode").as_str(), Some("wal"));
    let backup = file.0.join("backup.db").to_str().unwrap().to_string();
    db.run(&format!("VACUUM INTO '{backup}'"), &[]).await.unwrap();
    assert_eq!(titles_in_a_copy(&backup).await[0].get("title").as_str(), Some("hello"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_kv_write_inside_a_transaction_on_the_same_file_fails_instead_of_waiting_for_ever() {
    let file = TempFile::new("inside");
    let (db, kv) = file.stores().await;
    let started = Instant::now();
    let inside = kv.clone();
    let body: TxBody<'_> = Box::new(move |tx| {
        Box::pin(async move {
            tx.run("UPDATE stock SET n = n - 1", &[]).await?;
            let seen = inside.get("session").await?;
            let refused = inside.set("session", &Value::from("new"), None).await.unwrap_err();
            Ok(Value::from(format!("{} | {refused}", seen.to_js_string())))
        })
    });
    let out = db.transaction(body).unwrap().await.unwrap().to_js_string();
    assert!(out.starts_with("old | ") && out.contains("database is locked"), "{out}");
    let waited = started.elapsed();
    let limit = Duration::from_millis(fyrqo::defaults::SQLITE_BUSY_TIMEOUT);
    assert!(waited > limit.mul_f64(0.9) && waited < limit * 2, "{waited:?}");
    // The transaction itself went through, and ctx.kv works again.
    assert_eq!(stock(&db).await, 9.0);
    kv.set("session", &Value::from("new"), None).await.unwrap();
    assert_eq!(kv.get("session").await.unwrap().as_str(), Some("new"));
}

#[tokio::test]
async fn a_new_file_gets_its_folder_which_a_fresh_checkout_lacks() {
    let file = TempFile::new("folder");
    let folder = file.0.join("data").join("shop");
    let path = folder.join("app.db").to_str().unwrap().to_string();
    SqliteKv::open(&path).unwrap().set("session", &Value::from("new"), None).await.unwrap();
    let kv = SqliteKv::open(&path).unwrap();
    assert_eq!(kv.get("session").await.unwrap().as_str(), Some("new"));
    // What keeps the folder from being made is named, with its path.
    std::fs::write(folder.join("notes"), "").unwrap();
    let below = folder.join("notes").join("app.db");
    let error = Sqlite::open(below.to_str().unwrap()).err().expect("no folder below a file").to_string();
    assert!(error.contains("notes"), "{error}");
}

/// The test starts itself again as a server in a folder of its own, with relative paths, and reads what that says.
#[tokio::test]
async fn a_server_says_where_it_begins_with_empty_data() {
    const STARTED: &str = "FYRQO_TEST_STARTED_WITH_DATA";
    if std::env::var(STARTED).is_ok() {
        let data = serde_json::json!({
            "kv": { "driver": "sqlite" },
            "db": { "driver": "sqlite", "path": "data/app.db" },
            "files": { "driver": "fs", "path": ".data/files" },
        });
        fyrqo_server::start::with_data(fyrqo::App::builder(), serde_json::from_value(data).unwrap()).unwrap();
        return;
    }
    let file = TempFile::new("started");
    let start = || {
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "a_server_says_where_it_begins_with_empty_data", "--nocapture"])
            .current_dir(&file.0)
            .env(STARTED, "1")
            .output()
            .unwrap();
        assert!(child.status.success(), "{}", String::from_utf8_lossy(&child.stdout));
        let said = String::from_utf8(child.stderr).unwrap();
        said.lines().filter(|line| line.starts_with("[fyrqo] ")).map(String::from).collect::<Vec<_>>()
    };
    let at = file.0.canonicalize().unwrap();
    let folder = format!("[fyrqo] new, empty folder for ctx.files: {}/.data/files", at.display());
    assert_eq!(start(), [format!("[fyrqo] new, empty database: {}/data/app.db", at.display()), folder.clone()]);
    // The folder is made with the first file.
    assert_eq!(start(), [folder]);
    std::fs::create_dir_all(file.0.join(".data/files")).unwrap();
    assert_eq!(start(), [""; 0]);
}
