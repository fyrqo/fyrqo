//! The `database` driver: jobs in a table of any [`Database`] (`ctx.db`: SQLite, D1, the app's own), safe for several
//! workers and instances, claimed with a conditional update. The tables and statements are those of
//! `packages/fyrqo/src/jobs/sql.ts`, so a TypeScript server and a Rust one can share a queue (the parity fixture
//! compares the text).

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use super::queue::{JobQueue, QueueCount};
use crate::data::Database;
use crate::spec::JobRecord;
use crate::{BoxFuture, Result, Value};

/// The statements, by the names `sql.ts` gives them.
pub const SQL: &[(&str, &str)] = &[
    (
        "createJobs",
        "CREATE TABLE IF NOT EXISTS fyrqo_jobs (id TEXT PRIMARY KEY, name TEXT NOT NULL, payload TEXT, state TEXT NOT NULL, attempts BIGINT NOT NULL, run_at BIGINT NOT NULL, held_until BIGINT NOT NULL, job_key TEXT UNIQUE, request_id TEXT, error TEXT, created_at BIGINT NOT NULL, failed_at BIGINT)",
    ),
    ("createIndex", "CREATE INDEX IF NOT EXISTS fyrqo_jobs_due ON fyrqo_jobs (name, state, run_at)"),
    (
        "createLocks",
        "CREATE TABLE IF NOT EXISTS fyrqo_job_locks (lock_key TEXT PRIMARY KEY, held_until BIGINT NOT NULL)",
    ),
    (
        "insert",
        "INSERT INTO fyrqo_jobs (id, name, payload, state, attempts, run_at, held_until, job_key, request_id, created_at) VALUES (?, ?, ?, 'queued', ?, ?, 0, ?, ?, ?) ON CONFLICT DO NOTHING",
    ),
    ("byKey", "SELECT id FROM fyrqo_jobs WHERE job_key = ?"),
    (
        "due",
        "SELECT id FROM fyrqo_jobs WHERE name = ? AND state = 'queued' AND run_at <= ? AND held_until <= ? ORDER BY run_at LIMIT ?",
    ),
    // One statement: a job is taken and known, or it still waits. Who comes second finds it held.
    (
        "take",
        "UPDATE fyrqo_jobs SET held_until = ?, attempts = attempts + 1 WHERE state = 'queued' AND held_until <= ? AND id IN (SELECT id FROM fyrqo_jobs WHERE name = ? AND state = 'queued' AND run_at <= ? AND held_until <= ? ORDER BY run_at LIMIT ?) RETURNING id, name, payload, attempts, run_at, created_at, job_key, request_id, error, failed_at",
    ),
    ("complete", "DELETE FROM fyrqo_jobs WHERE id = ?"),
    // Not once a later run holds the job: its worker would lose it, and a third one would take it beside.
    ("again", "UPDATE fyrqo_jobs SET run_at = ?, held_until = 0, error = ? WHERE id = ? AND attempts <= ?"),
    (
        "dead",
        "UPDATE fyrqo_jobs SET state = 'failed', job_key = NULL, held_until = 0, error = ?, failed_at = ? WHERE id = ? AND attempts <= ?",
    ),
    ("release", "UPDATE fyrqo_jobs SET held_until = 0, attempts = attempts - 1 WHERE id = ? AND attempts = ?"),
    (
        "names",
        "SELECT name, COUNT(*) AS jobs FROM fyrqo_jobs WHERE state = 'queued' AND run_at <= ? AND held_until <= ? GROUP BY name",
    ),
    // From the index alone: it reads no job, however many there are.
    (
        "counts",
        "SELECT name, state, COUNT(*) AS jobs FROM fyrqo_jobs WHERE state = 'failed' OR run_at <= ? GROUP BY name, state",
    ),
    (
        "failed",
        "SELECT id, name, payload, attempts, run_at, created_at, job_key, request_id, error, failed_at FROM fyrqo_jobs WHERE state = 'failed' ORDER BY failed_at DESC LIMIT ?",
    ),
    (
        "retry",
        "UPDATE fyrqo_jobs SET state = 'queued', attempts = 0, run_at = ?, held_until = 0, error = NULL, failed_at = NULL WHERE id = ? AND state = 'failed'",
    ),
    ("unlockTick", "DELETE FROM fyrqo_job_locks WHERE lock_key = ? AND held_until = ?"),
    ("unlock", "DELETE FROM fyrqo_job_locks WHERE held_until <= ?"),
    ("lock", "INSERT INTO fyrqo_job_locks (lock_key, held_until) VALUES (?, ?) ON CONFLICT DO NOTHING"),
];

fn sql(name: &str) -> &'static str {
    SQL.iter().find(|(n, _)| *n == name).map_or("", |(_, s)| s)
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::to_string)
}

/// Why a job cannot run when somebody has repaired its row by hand, and not well.
const UNREADABLE: &str = "its payload in the queue is not JSON";

/// Whether the payload of a row can be read, if it has one.
fn readable(row: &Value) -> bool {
    row.get("payload").as_str().is_none_or(|t| serde_json::from_str::<serde::de::IgnoredAny>(t).is_ok())
}

/// A row of the jobs table as a job record. A payload that cannot be read is left out.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn record(row: &Value) -> JobRecord {
    JobRecord {
        id: row.get("id").to_js_string(),
        name: row.get("name").to_js_string(),
        payload: row.get("payload").as_str().and_then(|t| serde_json::from_str(t).ok()),
        attempts: row.get("attempts").to_number().max(0.0) as u64,
        run_at: row.get("run_at").to_number(),
        created_at: row.get("created_at").to_number(),
        key: text(&row.get("job_key"))
            .map(|k| k.strip_prefix(&super::scoped_key(&row.get("name").to_js_string(), "")).unwrap_or(&k).to_owned()),
        request_id: text(&row.get("request_id")),
        error: text(&row.get("error")),
        failed_at: match row.get("failed_at") {
            Value::Null | Value::Undefined => None,
            v => Some(v.to_number()),
        },
    }
}

fn changes(result: &Value) -> f64 {
    result.get("changes").to_number()
}

fn ms(t: f64) -> Value {
    Value::Number(t.floor())
}

/// The job and its run, as the statements that end the run know them.
#[allow(clippy::cast_precision_loss)]
fn run_of(job: &JobRecord) -> [Value; 2] {
    [Value::str(job.id.as_str()), Value::Number(job.attempts as f64)]
}

/// Jobs in `db` (tables `fyrqo_jobs` and `fyrqo_job_locks`, made on first use).
pub struct DatabaseQueue {
    db: Arc<dyn Database>,
    /// Whether the tables are made: a failed start is tried again on the next use. Two first uses at once both
    /// make them, which `IF NOT EXISTS` allows.
    ready: AtomicBool,
}

impl DatabaseQueue {
    pub fn new(db: Arc<dyn Database>) -> DatabaseQueue {
        DatabaseQueue { db, ready: AtomicBool::new(false) }
    }
    async fn init(&self) -> Result<()> {
        if !self.ready.load(Ordering::Acquire) {
            for name in ["createJobs", "createIndex", "createLocks"] {
                self.db.run(sql(name), &[]).await?;
            }
            self.ready.store(true, Ordering::Release);
        }
        Ok(())
    }
    async fn insert(&self, job: &JobRecord) -> Result<f64> {
        let payload = job.payload.as_ref().map_or(Value::Null, |p| Value::str(p.to_string()));
        let opt = |v: &Option<String>| v.as_deref().map_or(Value::Null, Value::str);
        #[allow(clippy::cast_precision_loss)]
        let params = [
            Value::str(job.id.as_str()),
            Value::str(job.name.as_str()),
            payload,
            Value::Number(job.attempts as f64),
            ms(job.run_at),
            opt(&job.key.as_deref().map(|k| super::scoped_key(&job.name, k))),
            opt(&job.request_id),
            ms(job.created_at),
        ];
        Ok(changes(&self.db.run(sql("insert"), &params).await?))
    }
}

impl JobQueue for DatabaseQueue {
    fn push(&self, job: JobRecord) -> BoxFuture<'_, Result<String>> {
        Box::pin(async move {
            self.init().await?;
            // Twice at most: the job holding the key may finish between the insert and the lookup.
            for _ in 0..2 {
                let Some(key) = &job.key else {
                    self.insert(&job).await?;
                    return Ok(job.id);
                };
                if self.insert(&job).await? > 0.0 {
                    return Ok(job.id);
                }
                if let Some(held) =
                    self.db.query(sql("byKey"), &[Value::str(super::scoped_key(&job.name, key))]).await?.first()
                {
                    return Ok(held.get("id").to_js_string());
                }
            }
            Err(crate::other(format!("[fyrqo] jobs: {} was not queued (key {:?})", job.name, job.key)))
        })
    }
    fn claim<'a>(&'a self, name: &'a str, limit: usize, now: f64, until: f64) -> BoxFuture<'a, Result<Vec<JobRecord>>> {
        Box::pin(async move {
            self.init().await?;
            #[allow(clippy::cast_precision_loss)]
            let due = [Value::str(name), ms(now), ms(now), Value::Number(limit as f64)];
            // Most of the time there is none. That is a read, which waits for no writer.
            let line = self.db.query(sql("due"), &due).await?;
            if line.is_empty() {
                return Ok(Vec::new());
            }
            let take = [vec![ms(until), ms(now)], due.to_vec()].concat();
            let mut out = Vec::new();
            for row in self.db.query(sql("take"), &take).await? {
                let job = record(&row);
                if readable(&row) {
                    out.push(job);
                    continue;
                }
                eprintln!("[fyrqo] job {name}: {} is a dead letter: {UNREADABLE}", job.id);
                // One that is not noted now is met again after its lease.
                let _ = self.fail(&job, UNREADABLE, None, now).await;
            }
            // An update answers in an order of its own.
            out.sort_by_key(|job| line.iter().position(|row| row.get("id").to_js_string() == job.id));
            Ok(out)
        })
    }
    fn complete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            self.init().await?;
            self.db.run(sql("complete"), &[Value::str(id)]).await.map(|_| ())
        })
    }
    fn fail<'a>(
        &'a self,
        job: &'a JobRecord,
        error: &'a str,
        run_at: Option<f64>,
        now: f64,
    ) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            self.init().await?;
            let [id, attempts] = run_of(job);
            match run_at {
                None => self.db.run(sql("dead"), &[Value::str(error), ms(now), id, attempts]).await?,
                Some(at) => self.db.run(sql("again"), &[ms(at), Value::str(error), id, attempts]).await?,
            };
            Ok(())
        })
    }
    fn release<'a>(&'a self, jobs: &'a [JobRecord]) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            self.init().await?;
            for job in jobs {
                self.db.run(sql("release"), &run_of(job)).await?;
            }
            Ok(())
        })
    }
    fn failed(&self, limit: usize) -> BoxFuture<'_, Result<Vec<JobRecord>>> {
        Box::pin(async move {
            self.init().await?;
            #[allow(clippy::cast_precision_loss)]
            let rows = self.db.query(sql("failed"), &[Value::Number(limit as f64)]).await?;
            Ok(rows.iter().map(record).collect())
        })
    }
    fn retry<'a>(&'a self, id: &'a str, now: f64) -> BoxFuture<'a, Result<bool>> {
        Box::pin(async move {
            self.init().await?;
            Ok(changes(&self.db.run(sql("retry"), &[ms(now), Value::str(id)]).await?) == 1.0)
        })
    }
    fn unlock<'a>(&'a self, key: &'a str, until: f64) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            self.init().await?;
            self.db.run(sql("unlockTick"), &[Value::str(key), ms(until)]).await?;
            Ok(())
        })
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn names(&self, now: f64) -> BoxFuture<'_, Result<Vec<(String, u64)>>> {
        Box::pin(async move {
            self.init().await?;
            let rows = self.db.query(sql("names"), &[ms(now), ms(now)]).await?;
            Ok(rows.iter().map(|row| (row.get("name").to_js_string(), row.get("jobs").to_number() as u64)).collect())
        })
    }
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    fn counts(&self, now: f64) -> BoxFuture<'_, Result<Option<Vec<QueueCount>>>> {
        Box::pin(async move {
            self.init().await?;
            let mut names = BTreeMap::<String, (u64, u64)>::new();
            for row in &self.db.query(sql("counts"), &[ms(now)]).await? {
                let (waiting, dead) = names.entry(row.get("name").to_js_string()).or_default();
                let jobs = row.get("jobs").to_number() as u64;
                *(if row.get("state").to_js_string() == "failed" { dead } else { waiting }) = jobs;
            }
            let counts = names.into_iter();
            Ok(Some(counts.map(|(name, (waiting, dead))| QueueCount { name, waiting, dead }).collect()))
        })
    }
    fn lock<'a>(&'a self, key: &'a str, now: f64, until: f64) -> BoxFuture<'a, Result<bool>> {
        Box::pin(async move {
            self.init().await?;
            self.db.run(sql("unlock"), &[ms(now)]).await?;
            Ok(changes(&self.db.run(sql("lock"), &[Value::str(key), ms(until)]).await?) == 1.0)
        })
    }
}
