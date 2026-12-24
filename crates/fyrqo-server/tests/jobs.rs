//! The runner of a server: a running job is driven on while the runner looks for the next ones and while it stops. And
//! the schedules of several instances on one database.

use fyrqo::jobs::{self, JobQueue, Jobs, MemoryQueue, Runner};
use fyrqo::platform::{Platform, TestPlatform};
use fyrqo::spec::{JobRecord, JobsManifest};
use fyrqo::{BoxFuture, Result, Value};
use std::collections::HashMap;
use std::future::Future;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tokio::sync::{Mutex, Notify};

/// The system clock and tokio's timers.
struct Timers;

impl Platform for Timers {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        tokio::spawn(task);
    }
    fn now_ms(&self) -> f64 {
        TestPlatform::default().now_ms()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Box::pin(tokio::time::sleep(Duration::from_millis(ms)))
    }
}

/// [`Timers`] that wait for the queue for 20 ms, not for ten seconds.
struct Impatient;

impl Platform for Impatient {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        Timers.wait_until(task);
    }
    fn now_ms(&self) -> f64 {
        Timers.now_ms()
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Timers.sleep(if ms == fyrqo::defaults::JOBS_QUEUE_TIMEOUT { 20 } else { ms })
    }
}

async fn soon<T>(what: &str, f: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(3), f).await.unwrap_or_else(|_| panic!("{what}: still waiting"))
}

/// The options of the job `work`: two at a time.
fn manifest() -> JobsManifest {
    serde_json::from_value(serde_json::json!({
        "jobs": { "work": {
            "attempts": 1, "backoff": "fixed", "minDelay": 0, "maxDelay": 0, "timeout": 60_000, "concurrency": 2
        } }
    }))
    .unwrap()
}

/// The job `work` with this `run`.
fn work(run: jobs::JobFn, options: serde_json::Value, stores: jobs::Stores, queue: Option<Arc<dyn JobQueue>>) -> Jobs {
    let options = serde_json::from_value(options).unwrap();
    Jobs::new(manifest(), HashMap::from([("work".to_string(), run)]), Some(&options), stores, queue)
}

/// Starts the runner, sends the job once, and gives back what stops it.
async fn start(jobs: Jobs) -> (Runner, tokio::task::JoinHandle<()>, Arc<Jobs>) {
    let (jobs, platform): (_, Arc<dyn Platform>) = (Arc::new(jobs), Arc::new(Timers));
    let (runner, run) = jobs::runner(jobs.clone(), platform.clone(), 20);
    let task = tokio::spawn(run);
    jobs.send(&platform, None, "work", &Value::Undefined, &Value::Undefined).await.unwrap();
    (runner, task, jobs)
}

/// A queue in memory whose other half is a job: once one runs, `claim` answers only when that job has gone on, and
/// `release` only when nobody holds `lock`.
struct Entangled {
    queue: MemoryQueue,
    claiming: Notify,
    went_on: Notify,
    done: Notify,
    lock: Mutex<()>,
}

impl Entangled {
    fn new() -> Arc<Entangled> {
        Arc::new(Entangled {
            queue: MemoryQueue::new(10, 10),
            claiming: Notify::new(),
            went_on: Notify::new(),
            done: Notify::new(),
            lock: Mutex::new(()),
        })
    }
}

impl JobQueue for Entangled {
    fn push(&self, job: JobRecord) -> BoxFuture<'_, Result<String>> {
        self.queue.push(job)
    }
    fn claim<'a>(&'a self, name: &'a str, limit: usize, now: f64, until: f64) -> BoxFuture<'a, Result<Vec<JobRecord>>> {
        Box::pin(async move {
            // Less room than the job's two: one runs now.
            if limit == 1 {
                self.claiming.notify_one();
                self.went_on.notified().await;
            }
            self.queue.claim(name, limit, now, until).await
        })
    }
    fn complete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<()>> {
        self.done.notify_one();
        self.queue.complete(id)
    }
    fn fail<'a>(
        &'a self,
        job: &'a JobRecord,
        error: &'a str,
        run_at: Option<f64>,
        now: f64,
    ) -> BoxFuture<'a, Result<()>> {
        self.queue.fail(job, error, run_at, now)
    }
    fn release<'a>(&'a self, jobs: &'a [JobRecord]) -> BoxFuture<'a, Result<()>> {
        Box::pin(async move {
            let _free = self.lock.lock().await;
            self.queue.release(jobs).await
        })
    }
    fn failed(&self, limit: usize) -> BoxFuture<'_, Result<Vec<JobRecord>>> {
        self.queue.failed(limit)
    }
    fn retry<'a>(&'a self, id: &'a str, now: f64) -> BoxFuture<'a, Result<bool>> {
        self.queue.retry(id, now)
    }
    fn lock<'a>(&'a self, key: &'a str, now: f64, until: f64) -> BoxFuture<'a, Result<bool>> {
        self.queue.lock(key, now, until)
    }
}

#[tokio::test]
async fn a_job_sent_before_the_runners_first_look_is_the_runners_too() {
    let running = Arc::new(Notify::new());
    let told = running.clone();
    let run = jobs::job_fn(move |_, _| {
        let told = told.clone();
        async move {
            told.notify_one();
            std::future::pending().await
        }
    });
    let queue = Arc::new(MemoryQueue::new(10, 10));
    let jobs = Arc::new(work(run, serde_json::json!({}), jobs::Stores::default(), Some(queue.clone())));
    let platform: Arc<dyn Platform> = Arc::new(Timers);
    let (runner, look) = jobs::runner(jobs.clone(), platform.clone(), 20);
    jobs.send(&platform, None, "work", &Value::Undefined, &Value::Undefined).await.unwrap();
    // What runs in the background has its turn, and only then the runner.
    tokio::task::yield_now().await;
    let task = tokio::spawn(look);
    soon("the job's start", running.notified()).await;
    runner.stop(0);
    soon("the runner's end", task).await.unwrap();
    let back = queue.claim("work", 1, f64::MAX, f64::MAX).await.unwrap();
    assert_eq!(back[0].attempts, 1, "the runner gave it back, and the run that was cut off is not counted");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_running_job_goes_on_while_the_runner_claims() {
    let queue = Entangled::new();
    let q = queue.clone();
    let run = jobs::job_fn(move |_, _| {
        let q = q.clone();
        async move {
            q.claiming.notified().await;
            q.went_on.notify_one();
            Ok(Value::Undefined)
        }
    });
    let jobs = work(run, serde_json::json!({}), jobs::Stores::default(), Some(queue.clone()));
    let (runner, task, _) = start(jobs).await;
    soon("the job", queue.done.notified()).await;
    runner.stop(0);
    soon("the runner's end", task).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_job_cut_off_at_the_stop_lets_go_of_what_it_holds_before_it_goes_back() {
    let queue = Entangled::new();
    let running = Arc::new(Notify::new());
    let (q, told) = (queue.clone(), running.clone());
    let run = jobs::job_fn(move |_, _| {
        let (q, told) = (q.clone(), told.clone());
        async move {
            // As a job that has a transaction open.
            let _held = q.lock.lock().await;
            q.went_on.notify_one();
            told.notify_one();
            std::future::pending().await
        }
    });
    let jobs = work(run, serde_json::json!({}), jobs::Stores::default(), Some(queue.clone()));
    let (runner, task, _) = start(jobs).await;
    soon("the job's start", running.notified()).await;
    runner.stop(20);
    queue.went_on.notify_one();
    soon("the runner's end", task).await.unwrap();
    let back = queue.queue.claim("work", 1, f64::MAX, f64::MAX).await.unwrap();
    assert_eq!(back.len(), 1, "back in the queue");
    assert_eq!(back[0].attempts, 1, "the run that was cut off is not counted");
}

/// [`Timers`] with a clock that is this many milliseconds ahead.
struct Ahead(AtomicU64);

impl Platform for Ahead {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        Timers.wait_until(task);
    }
    fn now_ms(&self) -> f64 {
        Timers.now_ms() + self.0.load(Ordering::Relaxed) as f64
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Timers.sleep(ms)
    }
}

/// [`Timers`] with a clock that shows this time.
#[cfg(feature = "sqlite")]
struct Still(AtomicU64);

#[cfg(feature = "sqlite")]
impl Platform for Still {
    fn env(&self, _name: &str) -> Option<String> {
        None
    }
    fn wait_until(&self, task: BoxFuture<'static, ()>) {
        Timers.wait_until(task);
    }
    fn now_ms(&self) -> f64 {
        self.0.load(Ordering::SeqCst) as f64
    }
    fn sleep(&self, ms: u64) -> BoxFuture<'static, ()> {
        Timers.sleep(ms)
    }
}

/// A queue with one topic for each job, as a broker has them: `mail` has none.
struct Broker(MemoryQueue);

fn no_topic<T: Send + 'static>() -> BoxFuture<'static, Result<T>> {
    Box::pin(async { Err(fyrqo::other("no topic \"mail\"")) })
}

impl JobQueue for Broker {
    fn push(&self, job: JobRecord) -> BoxFuture<'_, Result<String>> {
        self.0.push(job)
    }
    fn claim<'a>(&'a self, name: &'a str, limit: usize, now: f64, until: f64) -> BoxFuture<'a, Result<Vec<JobRecord>>> {
        if name == "mail" { no_topic() } else { self.0.claim(name, limit, now, until) }
    }
    fn complete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<()>> {
        self.0.complete(id)
    }
    fn fail<'a>(&'a self, job: &'a JobRecord, e: &'a str, at: Option<f64>, now: f64) -> BoxFuture<'a, Result<()>> {
        self.0.fail(job, e, at, now)
    }
    fn release<'a>(&'a self, jobs: &'a [JobRecord]) -> BoxFuture<'a, Result<()>> {
        self.0.release(jobs)
    }
    fn failed(&self, limit: usize) -> BoxFuture<'_, Result<Vec<JobRecord>>> {
        self.0.failed(limit)
    }
    fn retry<'a>(&'a self, id: &'a str, now: f64) -> BoxFuture<'a, Result<bool>> {
        self.0.retry(id, now)
    }
    fn lock<'a>(&'a self, key: &'a str, now: f64, until: f64) -> BoxFuture<'a, Result<bool>> {
        if key.starts_with("mail@") { no_topic() } else { self.0.lock(key, now, until) }
    }
}

/// `first` and `report`, and the schedules `mail` and `minutely` between them, in the queue where `mail` fails; and the
/// names of those that ran. A runner looks for the jobs in this order.
fn beside_mail() -> (Arc<Jobs>, tokio::sync::mpsc::UnboundedReceiver<&'static str>) {
    let spec = |schedule: Option<&str>| {
        serde_json::json!({
            "schedule": schedule,
            "attempts": 1, "backoff": "fixed", "minDelay": 0, "maxDelay": 0, "timeout": 60_000, "concurrency": 1
        })
    };
    let minute = Some("* * * * *");
    let (ran, runs) = tokio::sync::mpsc::unbounded_channel();
    let handlers = ["first", "mail", "minutely", "report"].map(|name| {
        let ran = ran.clone();
        let run = jobs::job_fn(move |_, _| {
            let _ = ran.send(name);
            async { Ok(Value::Undefined) }
        });
        (name.to_string(), run)
    });
    let manifest: JobsManifest = serde_json::from_value(serde_json::json!({
        "jobs": { "first": spec(None), "mail": spec(minute), "minutely": spec(minute), "report": spec(None) }
    }))
    .unwrap();
    let queue: Arc<dyn JobQueue> = Arc::new(Broker(MemoryQueue::new(10, 10)));
    (Arc::new(Jobs::new(manifest, HashMap::from(handlers), None, jobs::Stores::default(), Some(queue))), runs)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_queue_that_fails_for_one_job_keeps_none_of_the_others_from_running() {
    let (jobs, mut runs) = beside_mail();
    let clock = Arc::new(Ahead(AtomicU64::new(0)));
    let platform: Arc<dyn Platform> = clock.clone();
    let (runner, run) = jobs::runner(jobs.clone(), platform.clone(), 20);
    // Both wait when the runner looks for the first time: from its making on, nothing runs behind a send.
    for name in ["first", "report"] {
        jobs.send(&platform, None, name, &Value::Undefined, &Value::Undefined).await.unwrap();
    }
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert!(runs.is_empty(), "the runner's jobs");
    let task = tokio::spawn(run);
    let mut seen = [soon("a job", runs.recv()).await, soon("the other job", runs.recv()).await];
    seen.sort_unstable();
    assert_eq!(seen, [Some("first"), Some("report")]);
    // Both schedules are due from now on.
    clock.0.store(61_000, Ordering::Relaxed);
    assert_eq!(soon("the other schedule", runs.recv()).await, Some("minutely"));
    runner.stop(0);
    soon("the runner's end", task).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_host_s_cron_makes_the_other_runs_when_the_queue_fails_for_one_schedule() {
    let (jobs, mut runs) = beside_mail();
    let platform: Arc<dyn Platform> = Arc::new(Timers);
    let failed = jobs.tick(&platform, platform.now_ms()).await.unwrap_err();
    assert_eq!(failed.to_string(), "no topic \"mail\"");
    jobs.scheduled(platform.now_ms(), &platform).await;
    assert_eq!(runs.try_recv().ok(), Some("minutely"));
}

/// What a host brings at once (Cloudflare's queue): each job keeps its `concurrency`, and what the call has no time for
/// is given back.
#[tokio::test(flavor = "multi_thread")]
async fn jobs_that_a_host_brings_keep_their_concurrency_and_its_time() {
    let clock = Arc::new(Ahead(AtomicU64::new(0)));
    let (now, most) = (Arc::new(AtomicU64::new(0)), Arc::new(AtomicU64::new(0)));
    let (c, n, m) = (clock.clone(), now.clone(), most.clone());
    let run = jobs::job_fn(move |_, _| {
        let (clock, now, most) = (c.clone(), n.clone(), m.clone());
        async move {
            most.fetch_max(now.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(5)).await;
            now.fetch_sub(1, Ordering::SeqCst);
            clock.0.fetch_add(20_000, Ordering::SeqCst);
            Ok(Value::Undefined)
        }
    });
    let jobs = Arc::new(work(run, serde_json::json!({}), jobs::Stores::default(), None));
    let platform: Arc<dyn Platform> = clock.clone();
    let brought = |n: u32| {
        (0..n).map(|i| JobRecord { id: format!("job-{i}"), name: "work".into(), attempts: 1, ..JobRecord::default() })
    };
    let left = jobs.run_all(brought(5).collect(), &platform, f64::MAX).await;
    assert!(left.is_empty());
    assert_eq!(most.load(Ordering::SeqCst), 2, "two at a time, as the job says");
    // A run may take a minute, and each takes 20 seconds here: the third and the fourth begin with a minute to go.
    let until = platform.now_ms() + 101_000.0;
    let left = jobs.run_all(brought(7).collect(), &platform, until).await;
    assert_eq!(left.iter().map(|j| j.id.as_str()).collect::<Vec<_>>(), ["job-4", "job-5", "job-6"]);
}

/// The jobs in `ctx.db` itself: a request holds the database, the job waits for it, and the runner looks for more.
#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn jobs_and_requests_share_one_database() {
    use fyrqo::data::{Database, TxBody};
    let db: Arc<dyn Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
    db.run("CREATE TABLE seen (n INTEGER)", &[]).await.unwrap();
    let (running, go) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let (told, wait) = (running.clone(), go.clone());
    let run = jobs::job_fn(move |ctx, _| {
        let (told, wait) = (told.clone(), wait.clone());
        async move {
            told.notify_one();
            wait.notified().await;
            ctx.db.as_ref().unwrap().run("INSERT INTO seen VALUES (1)", &[]).await
        }
    });
    let stores = jobs::Stores { db: Some(db.clone()), ..jobs::Stores::default() };
    let (runner, task, jobs) = start(work(run, serde_json::json!({ "driver": "database" }), stores, None)).await;
    soon("the job's start", running.notified()).await;
    let (opened, end) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
    let (d, told, wait) = (db.clone(), opened.clone(), end.clone());
    let request = tokio::spawn(async move {
        let body: TxBody<'_> = Box::new(move |_| {
            Box::pin(async move {
                told.notify_one();
                wait.notified().await;
                Ok(Value::Undefined)
            })
        });
        d.transaction(body).unwrap().await
    });
    soon("the request's transaction", opened.notified()).await;
    go.notify_one();
    // Long enough for the runner to look for jobs several times, behind the job's statement.
    tokio::time::sleep(Duration::from_millis(150)).await;
    end.notify_one();
    soon("the request", request).await.unwrap().unwrap();
    let rows = soon("another request", db.query("SELECT n FROM seen", &[])).await.unwrap();
    assert_eq!(rows.len(), 1, "the job was first in line");
    runner.stop(1000);
    soon("the runner's end", task).await.unwrap();
    assert!(jobs.queue().claim("work", 1, f64::MAX, f64::MAX).await.unwrap().is_empty(), "the job is done");
}

/// What becomes of a statement whose database is away for a moment.
#[cfg(feature = "sqlite")]
#[derive(Clone, Copy, Debug, PartialEq)]
enum Fate {
    Works,
    /// The answer takes 20 ms, as over a network.
    Late,
    Fails,
    /// It is done, and an error says it is not.
    AnswerLost,
    /// The connection is cut, and nobody says so.
    NoAnswer,
}

/// A database that asks for the fate of each statement, by its number (from 0) and its text.
#[cfg(feature = "sqlite")]
struct Faulty<F> {
    db: Arc<dyn fyrqo::data::Database>,
    count: AtomicU64,
    fate: F,
}

#[cfg(feature = "sqlite")]
impl<F: Fn(u64, &str) -> Fate + Send + Sync> Faulty<F> {
    fn new(db: &Arc<dyn fyrqo::data::Database>, fate: F) -> Faulty<F> {
        Faulty { db: db.clone(), count: AtomicU64::new(0), fate }
    }
    fn statement<'a, T: Send + 'a>(
        &self,
        sql: &str,
        run: impl FnOnce() -> BoxFuture<'a, Result<T>>,
    ) -> BoxFuture<'a, Result<T>> {
        let failed = || fyrqo::other("connection reset");
        match (self.fate)(self.count.fetch_add(1, Ordering::SeqCst), sql) {
            Fate::Works => run(),
            Fate::Late => {
                let done = run();
                Box::pin(async move {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    done.await
                })
            }
            Fate::Fails => Box::pin(async move { Err(failed()) }),
            Fate::AnswerLost => {
                let done = run();
                Box::pin(async move { done.await.and_then(|_| Err(failed())) })
            }
            Fate::NoAnswer => Box::pin(std::future::pending()),
        }
    }
}

#[cfg(feature = "sqlite")]
impl<F: Fn(u64, &str) -> Fate + Send + Sync> fyrqo::data::Database for Faulty<F> {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Vec<Value>>> {
        self.statement(sql, || self.db.query(sql, params))
    }
    fn run<'a>(&'a self, sql: &'a str, params: &'a [Value]) -> BoxFuture<'a, Result<Value>> {
        self.statement(sql, || self.db.run(sql, params))
    }
}

/// `n` jobs in the queue on `db`, sent by another process.
#[cfg(feature = "sqlite")]
async fn queued(db: &Arc<dyn fyrqo::data::Database>, n: u32) {
    let queue = jobs::DatabaseQueue::new(db.clone());
    for i in 0..n {
        let job = JobRecord {
            id: format!("job-{i}"),
            name: "work".into(),
            payload: Some(serde_json::json!(i)),
            ..JobRecord::default()
        };
        queue.push(job).await.unwrap();
    }
}

#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn whichever_statement_is_lost_each_job_starts_one_time_and_ends_well() {
    for (at, fate) in (0..9).flat_map(|at| [(at, Fate::Fails), (at, Fate::NoAnswer)]) {
        let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
        queued(&db, 3).await;
        let (ran, mut runs) = tokio::sync::mpsc::unbounded_channel();
        let run = jobs::job_fn(move |_, payload| {
            let _ = ran.send(payload.to_number());
            async { Ok(Value::Undefined) }
        });
        let faulty = Faulty::new(&db, move |n, _: &str| if n == at { fate } else { Fate::Works });
        let stores = jobs::Stores { db: Some(Arc::new(faulty)), ..jobs::Stores::default() };
        let jobs = Arc::new(work(run, serde_json::json!({ "driver": "database" }), stores, None));
        let (runner, look) = jobs::runner(jobs, Arc::new(Impatient), 5);
        let task = tokio::spawn(look);
        soon("the jobs", async {
            while !db.query("SELECT id FROM fyrqo_jobs", &[]).await.unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
        runner.stop(100);
        soon("the runner's end", task).await.unwrap();
        let mut seen = Vec::new();
        while let Ok(n) = runs.try_recv() {
            seen.push(n);
        }
        seen.sort_by(f64::total_cmp);
        assert_eq!(seen, [0.0, 1.0, 2.0], "statement {at}: {fate:?}");
    }
}

/// One job ends well and one for good while the database is away, and it is back when the server stops.
#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn what_has_ended_is_noted_at_the_stop_and_does_not_run_again() {
    let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
    queued(&db, 2).await;
    let runs = Arc::new(AtomicU64::new(0));
    let (counted, asked) = (runs.clone(), runs.clone());
    let run = jobs::job_fn(move |_, payload| {
        counted.fetch_add(1, Ordering::SeqCst);
        let result = if payload.to_number() == 0.0 { Ok(Value::Undefined) } else { Err(fyrqo::other("no such user")) };
        async { result }
    });
    let back = Arc::new(AtomicBool::new(false));
    let here = back.clone();
    let faulty = Faulty::new(&db, move |_, _: &str| {
        if asked.load(Ordering::SeqCst) < 2 || here.load(Ordering::SeqCst) { Fate::Works } else { Fate::Fails }
    });
    let stores = jobs::Stores { db: Some(Arc::new(faulty)), ..jobs::Stores::default() };
    let (tell, mut told) = tokio::sync::mpsc::unbounded_channel();
    let on_error = jobs::job_fn(move |_, input| {
        let _ = tell.send(input.get("error").get("message").to_js_string());
        async { Ok(Value::Undefined) }
    });
    let jobs = work(run, serde_json::json!({ "driver": "database" }), stores, None);
    let (runner, look) = jobs::runner(Arc::new(jobs.with_reporting(Some(on_error), false)), Arc::new(Timers), 5);
    let task = tokio::spawn(look);
    soon("both runs", async {
        while runs.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await;
    // The second try has failed too: the third is a long time off.
    tokio::time::sleep(Duration::from_millis(200)).await;
    back.store(true, Ordering::SeqCst);
    runner.stop(10);
    soon("the runner's end", task).await.unwrap();
    let queue = jobs::DatabaseQueue::new(db);
    let now = Timers.now_ms();
    assert!(queue.claim("work", 2, now, now + 1000.0).await.unwrap().is_empty(), "nobody runs them again");
    let failed = queue.failed(5).await.unwrap();
    assert_eq!(failed.iter().map(|job| (job.id.as_str(), job.attempts)).collect::<Vec<_>>(), [("job-1", 1)]);
    assert_eq!(soon("handleError", told.recv()).await.as_deref(), Some("no such user"));
}

/// A run that was due while no server was there is made up for, once: the same cases as in
/// `packages/fyrqo/test/jobs/runtime.test.ts`.
#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_was_due_while_no_server_was_there_is_made_up_for_once() {
    let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
    // How many runs two servers make that are there from one time to another, with this schedule.
    let served = async |from: u64, to: u64, driver: &str, schedule: &str, dev: bool| {
        let runs = Arc::new(AtomicU64::new(0));
        let clock = Arc::new(Still(AtomicU64::new(from)));
        let mut tasks = Vec::new();
        for _ in 0..2 {
            let count = runs.clone();
            let run = jobs::job_fn(move |_, _| {
                count.fetch_add(1, Ordering::SeqCst);
                async { Ok(Value::Undefined) }
            });
            let mut manifest = manifest();
            manifest.jobs["work"].schedule = Some(schedule.into());
            let options = serde_json::from_value(serde_json::json!({ "driver": driver })).unwrap();
            let stores = jobs::Stores { db: Some(db.clone()), ..jobs::Stores::default() };
            let jobs = Jobs::new(manifest, HashMap::from([("work".into(), run)]), Some(&options), stores, None);
            let (runner, look) = jobs::runner(Arc::new(jobs.with_reporting(None, dev)), clock.clone(), 5);
            tasks.push((runner, tokio::spawn(look)));
        }
        tokio::time::sleep(Duration::from_millis(40)).await;
        if to > from {
            clock.0.store(to, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        for (runner, task) in tasks {
            runner.stop(100);
            soon("the runner's end", task).await.unwrap();
        }
        runs.load(Ordering::SeqCst)
    };
    let started =
        async |time: u64, driver: &str, schedule: &str, dev: bool| served(time, time, driver, schedule, dev).await;
    // Midnight on 1 March 2026, a Sunday.
    let at = |day: u64, hour: u64, second: u64| 1_772_323_200_000 + ((day * 24 + hour) * 3600 + second) * 1000;
    let (nightly, weekly) = ("0 2 * * *", "0 8 * * 1");
    assert_eq!(started(at(0, 1, 0), "database", nightly, false).await, 0, "the app is new");
    assert_eq!(started(at(0, 2, 5), "database", nightly, false).await, 1, "a restart at two");
    assert_eq!(started(at(0, 2, 30), "database", nightly, false).await, 0);
    assert_eq!(started(at(3, 9, 0), "database", nightly, false).await, 1, "an outage of three days");
    assert_eq!(started(at(3, 23, 0), "database", nightly, false).await, 0);
    assert_eq!(started(at(5, 9, 0), "database", weekly, false).await, 0, "another schedule is a new one");
    assert_eq!(started(at(11, 9, 0), "database", weekly, true).await, 0, "a development server");
    assert_eq!(started(at(11, 10, 0), "database", weekly, false).await, 1);
    assert_eq!(started(at(14, 10, 0), "database", weekly, false).await, 0, "the run of this week is known");
    assert_eq!(started(at(0, 1, 0), "memory", nightly, false).await, 0);
    assert_eq!(started(at(0, 2, 5), "memory", nightly, false).await, 0, "nobody remembers");
    // The last run was made by a version that noted no more than this. These servers make the next one.
    let (early, tick) = ("0 3 * * *", format!("work@{}", at(20, 3, 0)));
    jobs::DatabaseQueue::new(db.clone()).lock(&tick, at(20, 3, 0) as f64, at(22, 3, 0) as f64).await.unwrap();
    assert_eq!(served(at(20, 13, 0), at(21, 3, 1), "database", early, false).await, 1);
    assert_eq!(started(at(22, 9, 0), "database", early, false).await, 1, "the first one that is missed");
}

/// A clock that is set back: the next run comes by its new time, and none of them twice. The same case as in
/// `packages/fyrqo/test/jobs/runtime.test.ts`.
#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn a_clock_that_is_set_back_keeps_no_schedule_waiting() {
    // On 1 March 2026.
    let at = |hour: u64, minute: u64, second: u64| 1_772_323_200_000 + ((hour * 60 + minute) * 60 + second) * 1000;
    // A machine that started with its clock ten hours ahead.
    let clock = Arc::new(Still(AtomicU64::new(at(22, 0, 30))));
    let ran = Arc::new(std::sync::Mutex::new(Vec::new()));
    let (seen, list) = (clock.clone(), ran.clone());
    let run = jobs::job_fn(move |_, _| {
        list.lock().unwrap().push(seen.0.load(Ordering::SeqCst));
        async { Ok(Value::Undefined) }
    });
    let mut manifest = manifest();
    manifest.jobs["work"].schedule = Some("* * * * *".into());
    let looks = Arc::new(AtomicU64::new(0));
    let count = looks.clone();
    let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
    let counted = Faulty::new(&db, move |_, sql: &str| {
        count.fetch_add(u64::from(sql.starts_with("SELECT id FROM fyrqo_jobs WHERE name")), Ordering::SeqCst);
        Fate::Works
    });
    let options = serde_json::from_value(serde_json::json!({ "driver": "database" })).unwrap();
    let stores = jobs::Stores { db: Some(Arc::new(counted)), ..jobs::Stores::default() };
    let jobs = Jobs::new(manifest, HashMap::from([("work".into(), run)]), Some(&options), stores, None);
    let (runner, look) = jobs::runner(Arc::new(jobs.with_reporting(None, true)), clock.clone(), 5);
    let task = tokio::spawn(look);
    let right = [at(12, 0, 30), at(12, 1, 0), at(12, 0, 59), at(12, 1, 0), at(12, 2, 0)];
    for time in [at(22, 0, 30), at(22, 1, 0)].into_iter().chain(right) {
        clock.0.store(time, Ordering::SeqCst);
        // Until the runner has seen it, and done what was due.
        let seen = looks.load(Ordering::SeqCst) + 3;
        soon("three looks", async {
            while looks.load(Ordering::SeqCst) < seen {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await;
    }
    runner.stop(100);
    soon("the runner's end", task).await.unwrap();
    assert_eq!(*ran.lock().unwrap(), [at(22, 1, 0), at(12, 1, 0), at(12, 2, 0)]);
}

/// Jobs of a name that this build does not have wait for one that does, and are dead letters a week after their time.
#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn a_job_whose_name_no_build_has_is_a_dead_letter_after_a_week() {
    const WEEK: f64 = 604_800_000.0;
    let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
    let queue = Arc::new(jobs::DatabaseQueue::new(db));
    let platform: Arc<dyn Platform> = Arc::new(Timers);
    let now = platform.now_ms().floor();
    for (id, run_at) in [("old", now - WEEK - 1000.0), ("due", now - WEEK + 60_000.0), ("later", now + 60_000.0)] {
        let job = JobRecord { id: id.into(), name: "send-mail".into(), run_at, ..JobRecord::default() };
        queue.push(job).await.unwrap();
    }
    assert_eq!(queue.names(now).await.unwrap(), [("send-mail".to_string(), 2)]);
    let (told, mut reports) = tokio::sync::mpsc::unbounded_channel();
    let on_error = jobs::job_fn(move |_, input| {
        let _ = told.send(input.get("error").to_js_string());
        async { Ok(Value::Undefined) }
    });
    let run = jobs::job_fn(|_, _| async { Ok(Value::Undefined) });
    let jobs = work(run, serde_json::json!({}), jobs::Stores::default(), Some(queue.clone()));
    let (runner, look) = jobs::runner(Arc::new(jobs.with_reporting(Some(on_error), false)), platform, 5);
    let task = tokio::spawn(look);
    let report = soon("the report", reports.recv()).await.unwrap();
    assert!(report.contains("no job named \"send-mail\" in this build"), "{report}");
    runner.stop(100);
    soon("the runner's end", task).await.unwrap();
    let dead = queue.failed(10).await.unwrap();
    assert_eq!(dead.iter().map(|job| job.id.as_str()).collect::<Vec<_>>(), ["old"]);
    assert_eq!(queue.claim("send-mail", 9, now + 60_000.0, f64::MAX).await.unwrap().len(), 2, "the others wait");
}

/// The tick's lock is taken and nobody knows, or the job is not stored and the lock stays: it runs all the same, once.
#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn a_tick_the_queue_failed_at_is_queued_all_the_same_once() {
    let cases: [&[(&str, Fate)]; 2] = [
        &[("INSERT INTO fyrqo_job_locks", Fate::AnswerLost)],
        &[("INSERT INTO fyrqo_jobs", Fate::Fails), ("DELETE FROM fyrqo_job_locks WHERE lock_key", Fate::Fails)],
    ];
    for case in cases {
        let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
        let left = std::sync::Mutex::new(case.to_vec());
        let faulty = Faulty::new(&db, move |_, sql: &str| {
            let mut left = left.lock().unwrap();
            match left.first() {
                Some((text, fate)) if sql.starts_with(text) => {
                    let fate = *fate;
                    left.remove(0);
                    fate
                }
                _ => Fate::Works,
            }
        });
        let runs = Arc::new(AtomicU64::new(0));
        let count = runs.clone();
        let run = jobs::job_fn(move |_, _| {
            count.fetch_add(1, Ordering::SeqCst);
            async { Ok(Value::Undefined) }
        });
        let mut manifest = manifest();
        manifest.jobs["work"].schedule = Some("* * * * *".into());
        let options = serde_json::from_value(serde_json::json!({ "driver": "database" })).unwrap();
        let stores = jobs::Stores { db: Some(Arc::new(faulty)), ..jobs::Stores::default() };
        let jobs = Arc::new(Jobs::new(manifest, HashMap::from([("work".into(), run)]), Some(&options), stores, None));
        // The clock stands still, 10 ms after a minute has begun, when the runner has started.
        let clock = Arc::new(Still(AtomicU64::new(1_772_330_399_990)));
        let (runner, look) = jobs::runner(jobs, clock.clone(), 5);
        let task = tokio::spawn(look);
        tokio::time::sleep(Duration::from_millis(20)).await;
        clock.0.fetch_add(20, Ordering::SeqCst);
        soon("the run", async {
            while runs.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
        tokio::time::sleep(Duration::from_millis(40)).await;
        runner.stop(100);
        soon("the runner's end", task).await.unwrap();
        assert_eq!(runs.load(Ordering::SeqCst), 1, "{case:?}");
    }
}

/// A server is not ready while the queue of its jobs is away, and is again when it is back.
#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn readiness_tells_of_a_queue_that_does_not_answer() {
    let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
    let away = Arc::new(AtomicU64::new(0));
    let state = away.clone();
    let faulty = Faulty::new(&db, move |_, _: &str| match state.load(Ordering::SeqCst) {
        0 => Fate::Works,
        1 => Fate::Fails,
        _ => Fate::NoAnswer,
    });
    let app = fyrqo::App::builder()
        .job("work", jobs::job_fn(|_, _| async { Ok(Value::Undefined) }))
        .jobs_manifest(manifest())
        .job_queue(Arc::new(jobs::DatabaseQueue::new(Arc::new(faulty))))
        .build()
        .unwrap();
    let options = fyrqo_server::ServeOptions::from_json(r#"{"health":true}"#).unwrap();
    let server = fyrqo_server::Server::new(Arc::new(app), options);
    let ready = async || {
        let request =
            http::Request::builder().uri("/_fyrqo/ready").header("host", "x").body(fyrqo::Body::Empty).unwrap();
        let answer = server.fetch(request, None).await;
        let status = answer.status().as_u16();
        (status, String::from_utf8(answer.into_body().bytes(None).await.unwrap().to_vec()).unwrap())
    };
    let turns = async |status: u16, body: &str| {
        let wanted = (status, body.to_string());
        soon(body, async {
            while ready().await != wanted {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
    };
    let (runner, look) = jobs::runner(server.app_jobs().unwrap(), Arc::new(Impatient), 5);
    let task = tokio::spawn(look);
    for state in [1, 2] {
        away.store(state, Ordering::SeqCst);
        turns(503, r#"{"status":"no queue"}"#).await;
        away.store(0, Ordering::SeqCst);
        turns(200, r#"{"status":"ready"}"#).await;
    }
    runner.stop(0);
    soon("the runner's end", task).await.unwrap();
}

/// A database over a network, a job that takes longer than the stop, and an `onStop` that takes its time.
#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_gives_back_the_jobs_it_cuts_off_and_leaves_on_stop_its_time() {
    for mode in ["on", "only"] {
        let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
        queued(&db, 1).await;
        let (began, mut begins) = tokio::sync::mpsc::unbounded_channel();
        let stopped = Arc::new(AtomicU64::new(0));
        let stops = stopped.clone();
        let app = fyrqo::App::builder()
            .job(
                "work",
                jobs::job_fn(move |_, _| {
                    let _ = began.send(());
                    std::future::pending()
                }),
            )
            .jobs_manifest(manifest())
            .job_queue(Arc::new(jobs::DatabaseQueue::new(Arc::new(Faulty::new(&db, |_, _: &str| Fate::Late)))))
            .on_stop(Arc::new(move |_| {
                let stops = stops.clone();
                Box::pin(async move {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                    stops.fetch_add(1, Ordering::SeqCst);
                    Ok(Value::Undefined)
                })
            }))
            .build()
            .unwrap();
        let options = serde_json::json!({
            "listen": ["127.0.0.1:0"], "jobs": mode, "shutdown": { "signals": false, "timeout": 600 },
        });
        let options = fyrqo_server::ServeOptions::from_json(&options.to_string()).unwrap();
        let server = fyrqo_server::serve(Arc::new(app), options, Vec::new()).await.unwrap();
        soon("the job", begins.recv()).await.unwrap();
        server.stop().await;
        // What another instance finds at once.
        let now = Timers.now_ms();
        let found = jobs::DatabaseQueue::new(db).claim("work", 1, now, now + 1000.0).await.unwrap();
        assert_eq!(found.iter().map(|job| (job.id.as_str(), job.attempts)).collect::<Vec<_>>(), [("job-0", 1)]);
        assert_eq!(stopped.load(Ordering::SeqCst), 1, "{mode}: onStop ended");
    }
}

#[cfg(feature = "sqlite")]
#[tokio::test]
async fn a_payload_that_is_no_json_is_a_dead_letter_and_its_neighbours_run() {
    let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
    queued(&db, 3).await;
    db.run("UPDATE fyrqo_jobs SET payload = '\"cu' WHERE id = 'job-1'", &[]).await.unwrap();
    let queue = jobs::DatabaseQueue::new(db);
    let taken = queue.claim("work", 3, 1000.0, 2000.0).await.unwrap();
    assert_eq!(taken.iter().map(|job| job.id.as_str()).collect::<Vec<_>>(), ["job-0", "job-2"]);
    let dead = queue.failed(10).await.unwrap();
    assert_eq!(dead.len(), 1);
    assert_eq!(dead[0].error.as_deref(), Some("its payload in the queue is not JSON"));
}

/// Each call of a host reaches a new instance, and none came in the minute of the run.
#[cfg(feature = "sqlite")]
#[tokio::test(flavor = "multi_thread")]
async fn a_missed_run_is_made_up_once_where_all_instances_share_the_locks() {
    let db: Arc<dyn fyrqo::data::Database> = Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap());
    let instance = || {
        let manifest: JobsManifest = serde_json::from_value(serde_json::json!({
            "jobs": { "nightly": {
                "attempts": 1, "backoff": "fixed", "minDelay": 0, "maxDelay": 0, "timeout": 60_000, "concurrency": 1,
                "schedule": "0 2 * * *"
            } }
        }))
        .unwrap();
        let options = serde_json::from_value(serde_json::json!({ "driver": "database" })).unwrap();
        let stores = jobs::Stores { db: Some(db.clone()), ..jobs::Stores::default() };
        Jobs::new(manifest, HashMap::new(), Some(&options), stores, None)
    };
    let platform: Arc<dyn Platform> = Arc::new(Timers);
    // 02:00 on 1 March 2026.
    let at = |minute: u32| 1_772_330_400_000.0 + f64::from(minute) * 60_000.0;
    assert_eq!(instance().tick(&platform, at(7)).await.unwrap(), 1);
    assert_eq!(instance().tick(&platform, at(8)).await.unwrap(), 0);
}
