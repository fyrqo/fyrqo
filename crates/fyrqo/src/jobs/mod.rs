//! Background jobs and schedules (RFC 0023), as `packages/fyrqo/src/jobs` runs them: `ctx.jobs.send()` checks the
//! payload against the job's schema and queues it; a run gets its timeout, is retried with backoff, and becomes a
//! dead letter (told to `handleError`) once its attempts are spent; a schedule ticks once across instances (a lock
//! per tick). The options and the zones' offsets come from the build (`jobs.json`); the queue is a driver: memory,
//! any [`crate::data::Database`], or the host's (the Cloudflare queue of `fyrqo-worker`).

pub mod cron;
pub mod database;
pub mod queue;
mod runner;

use std::collections::{HashMap, VecDeque};
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use futures_util::FutureExt;
use futures_util::future::{Either, select};
use indexmap::IndexMap;

use crate::defaults as d;
use crate::spec::{Backoff, JobDriver, JobRecord, JobSpec, JobsManifest, JobsOptions};
use crate::{BoxFuture, Ctx, MaybeSend, MaybeSync, Platform, Result, Value};

pub use database::DatabaseQueue;
pub use queue::{JobQueue, MemoryQueue, scoped_key};
pub use runner::{Runner, runner};

#[cfg(not(target_arch = "wasm32"))]
/// A job's `run`: `(ctx, payload)`.
pub type JobFn = Arc<dyn Fn(Arc<Ctx>, Value) -> BoxFuture<'static, Result<Value>> + Send + Sync>;
#[cfg(target_arch = "wasm32")]
/// A job's `run`: `(ctx, payload)`.
pub type JobFn = Arc<dyn Fn(Arc<Ctx>, Value) -> BoxFuture<'static, Result<Value>>>;

/// Wraps a job's `run` into a [`JobFn`].
pub fn job_fn<F, Fut>(f: F) -> JobFn
where
    F: Fn(Arc<Ctx>, Value) -> Fut + MaybeSend + MaybeSync + 'static,
    Fut: std::future::Future<Output = Result<Value>> + MaybeSend + 'static,
{
    Arc::new(move |ctx, payload| Box::pin(f(ctx, payload)))
}

/// `ctx.job` in a job's run.
#[derive(Clone, Debug)]
pub struct JobInfo {
    pub id: String,
    pub name: String,
    /// This run's number, from 1.
    pub attempt: u64,
    /// Runs at most.
    pub attempts: u32,
}

impl JobInfo {
    pub fn to_value(&self) -> Value {
        #[allow(clippy::cast_precision_loss)]
        Value::object([
            ("id", Value::str(self.id.as_str())),
            ("name", Value::str(self.name.as_str())),
            ("attempt", Value::Number(self.attempt as f64)),
            ("attempts", Value::Number(f64::from(self.attempts))),
        ])
    }
}

/// What happened to a run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Done,
    Retry,
    Failed,
}

impl Outcome {
    /// `done`, `retry` or `failed`, as the TS runtime names it.
    pub fn as_str(self) -> &'static str {
        match self {
            Outcome::Done => "done",
            Outcome::Retry => "retry",
            Outcome::Failed => "failed",
        }
    }
}

/// One run and how it went (`runJobs()` of `fyrqo/test` lists them).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunResult {
    pub id: String,
    pub name: String,
    /// The run's number, from 1.
    pub attempt: u64,
    pub outcome: Outcome,
    /// What it threw, when it failed.
    pub error: Option<String>,
}

impl RunResult {
    /// As JSON: `{ id, name, attempt, outcome, error? }`, the TS runtime's `RunResult`.
    pub fn to_json(&self) -> serde_json::Value {
        let mut out = serde_json::json!({
            "id": self.id,
            "name": self.name,
            "attempt": self.attempt,
            "outcome": self.outcome.as_str(),
        });
        if let (Some(e), Some(o)) = (&self.error, out.as_object_mut()) {
            o.insert("error".into(), serde_json::Value::String(e.clone()));
        }
        out
    }
}

/// Where sends go once queued: woken runner, a run in the background of the request, or nothing (`--jobs off`).
const BACKGROUND: u8 = 0;
const RUNNER: u8 = 1;
const QUEUE_ONLY: u8 = 2;

/// Milliseconds before the next run of a job that has failed `failures` times (from 1).
pub fn backoff_delay(spec: &JobSpec, failures: u64) -> u64 {
    let n = failures.max(1);
    let grown = match spec.backoff {
        Backoff::Fixed => spec.min_delay,
        Backoff::Linear => spec.min_delay.saturating_mul(n),
        Backoff::Exponential => {
            let shift = u32::try_from(n - 1).unwrap_or(u32::MAX).min(63);
            spec.min_delay.saturating_mul(1u64.checked_shl(shift).unwrap_or(u64::MAX))
        }
    };
    grown.min(spec.max_delay)
}

/// A scheduled job: its expression and its zone's offsets.
struct Schedule {
    name: String,
    cron: cron::Cron,
    zone: Option<Vec<Vec<f64>>>,
}

impl Schedule {
    fn next(&self, after: i64) -> Option<i64> {
        match &self.zone {
            Some(table) => cron::next_run(&self.cron, after, &cron::offset_in(table)),
            None => cron::next_run(&self.cron, after, &cron::utc),
        }
    }

    /// The latest tick up to `at`, if there was one in the last year.
    fn last(&self, at: i64) -> Option<i64> {
        const HOUR: i64 = 3_600_000;
        // Near ones first: a schedule for each minute has half a million in a year.
        [1, 24, 32 * 24, 366 * 24].into_iter().find_map(|hours| {
            let due = self.next(at - hours * HOUR).filter(|due| *due <= at)?;
            Some(self.latest(due, at))
        })
    }

    /// The latest tick from `due` on that is not past `at`: ticks missed while the process was away run once.
    fn latest(&self, due: i64, at: i64) -> i64 {
        let mut last = due;
        while let Some(k) = self.next(last).filter(|k| *k <= at) {
            last = k;
        }
        last
    }
}

/// How many jobs of an unknown name are taken at once.
const UNKNOWN_BATCH: usize = 100;

fn tell_unknown(name: &str, jobs: u64) {
    eprintln!(
        "[fyrqo] jobs: {jobs} due under the name \"{name}\", which this build does not have: they wait for one that does, and become dead letters {} days after their time",
        d::JOBS_UNKNOWN_KEPT / 86_400_000
    );
}

/// What the runner knows of a tick.
#[derive(Clone, Copy, Default)]
struct TickNotes {
    /// Tells the locks of this runner from those of other instances (ms added to their time).
    mark: u16,
    /// The queue has failed at this schedule. A lock may be left of it, taken for a job that is not there.
    again: bool,
    /// It was due before the runner started.
    missed: bool,
}

/// The stores a job's context gets.
#[derive(Clone, Default)]
pub struct Stores {
    pub kv: Option<Arc<dyn crate::data::KvStore>>,
    pub db: Option<Arc<dyn crate::data::Database>>,
    pub files: Option<Arc<dyn crate::data::FileStore>>,
    pub named: Arc<crate::data::Named>,
}

/// The jobs of an app.
pub struct Jobs {
    specs: IndexMap<String, JobSpec>,
    handlers: HashMap<String, JobFn>,
    queue: Arc<dyn JobQueue>,
    schedules: Vec<Schedule>,
    max_payload: usize,
    poll: u64,
    stores: Stores,
    on_error: Option<JobFn>,
    dev: bool,
    /// The driver's name (`memory`, `database`, `cloudflare-queues`, `custom`).
    pub driver: String,
    mode: AtomicU8,
    /// The runner's wake-up.
    waker: Mutex<Option<futures_channel::oneshot::Sender<()>>>,
    /// Whether the queue has answered none of the runner's last questions.
    queue_away: AtomicBool,
    /// What was sent, once [`Jobs::record_sends`] has been called (`fyrqo/test`).
    sent: Mutex<Option<Vec<JobRecord>>>,
}

fn usize_of(n: Option<u64>, default: u64) -> usize {
    usize::try_from(n.unwrap_or(default)).unwrap_or(usize::MAX)
}

impl Jobs {
    /// The jobs of `manifest` (`jobs.json`) with their `run`s, on the queue `options.driver` names (`queue`: a
    /// host's driver, for `cloudflare-queues`, or the app's own).
    pub fn new(
        manifest: JobsManifest,
        handlers: HashMap<String, JobFn>,
        options: Option<&JobsOptions>,
        stores: Stores,
        queue: Option<Arc<dyn JobQueue>>,
    ) -> Jobs {
        let driver = options.and_then(|o| o.driver);
        let (queue, name): (Arc<dyn JobQueue>, String) = match (queue, driver, &stores.db) {
            (Some(q), Some(JobDriver::CloudflareQueues), _) => (q, "cloudflare-queues".into()),
            (Some(q), _, _) => (q, "custom".into()),
            (None, Some(JobDriver::Database), Some(db)) => {
                (Arc::new(DatabaseQueue::new(db.clone())), "database".into())
            }
            (None, driver, _) => {
                if driver.is_some_and(|d| d != JobDriver::Memory) {
                    eprintln!(
                        "[fyrqo] jobs.driver {}: not available here (database needs data.db); the memory queue is used",
                        driver.map_or("", JobDriver::as_str)
                    );
                }
                let max_queued = usize_of(options.and_then(|o| o.max_queued), d::JOBS_MAX_QUEUED);
                let max_failed = usize_of(options.and_then(|o| o.max_failed), d::JOBS_MAX_FAILED);
                (Arc::new(MemoryQueue::new(max_queued, max_failed)), "memory".into())
            }
        };
        let schedules = manifest
            .jobs
            .iter()
            .filter_map(|(name, spec)| {
                let expression = spec.schedule.as_deref()?;
                let cron = cron::parse(expression)
                    .map_err(|e| eprintln!("[fyrqo] job {name}: schedule \"{expression}\": {e}; it is not scheduled"))
                    .ok()?;
                let zone = spec.timezone.as_ref().and_then(|z| manifest.zones.get(z)).cloned();
                Some(Schedule { name: name.clone(), cron, zone })
            })
            .collect();
        Jobs {
            specs: manifest.jobs,
            handlers,
            queue,
            schedules,
            max_payload: usize_of(options.and_then(|o| o.max_payload_bytes), d::JOBS_MAX_PAYLOAD_BYTES),
            poll: options.and_then(|o| o.poll).unwrap_or(d::JOBS_POLL),
            stores,
            on_error: None,
            dev: false,
            driver: name,
            mode: AtomicU8::new(BACKGROUND),
            waker: Mutex::new(None),
            queue_away: AtomicBool::new(false),
            sent: Mutex::new(None),
        }
    }

    /// `handleError` and whether this is a dev server (readable logs).
    pub fn with_reporting(mut self, on_error: Option<JobFn>, dev: bool) -> Jobs {
        self.on_error = on_error;
        self.dev = dev;
        self
    }

    /// The jobs and their options, by name.
    pub fn specs(&self) -> &IndexMap<String, JobSpec> {
        &self.specs
    }

    /// Milliseconds between two looks at the queue (`jobs.poll`).
    pub fn poll(&self) -> u64 {
        self.poll
    }

    /// The queue.
    pub fn queue(&self) -> &Arc<dyn JobQueue> {
        &self.queue
    }

    /// A server that runs no jobs (`--jobs off`): what it sends waits in the queue for another process.
    pub fn queue_only(&self) {
        self.mode.store(QUEUE_ONLY, Ordering::Release);
    }

    /// Under test (`fyrqo/test`): what is sent is recorded, and waits in the queue until [`Jobs::run_due`] runs it.
    pub fn record_sends(&self) {
        self.queue_only();
        if let Ok(mut sent) = self.sent.lock() {
            sent.get_or_insert_with(Vec::new);
        }
    }

    /// The jobs sent since [`Jobs::record_sends`] (or the last [`Jobs::clear_sent`]), in order.
    pub fn sent(&self) -> Vec<JobRecord> {
        self.sent.lock().ok().and_then(|s| s.clone()).unwrap_or_default()
    }

    /// Forgets what was sent so far; queued jobs stay queued.
    pub fn clear_sent(&self) {
        if let Ok(mut sent) = self.sent.lock()
            && let Some(list) = sent.as_mut()
        {
            list.clear();
        }
    }

    /// Whether the queue answers nothing, as the runner of this process sees it: every question of its last looks
    /// failed, and at least two of them.
    pub fn queue_away(&self) -> bool {
        self.queue_away.load(Ordering::Acquire)
    }

    /// Resolves at the next [`Jobs::wake`].
    fn listen(&self) -> futures_channel::oneshot::Receiver<()> {
        let (tx, rx) = futures_channel::oneshot::channel();
        if let Ok(mut waker) = self.waker.lock() {
            *waker = Some(tx);
        }
        rx
    }

    fn wake(&self) {
        if let Some(tx) = self.waker.lock().ok().and_then(|mut w| w.take()) {
            let _ = tx.send(());
        }
    }

    /// `ctx.jobs.send(name, payload, { delay, key })`: checks the payload, queues the job, and resolves with its id.
    pub async fn send(
        self: &Arc<Self>,
        platform: &Arc<dyn Platform>,
        request_id: Option<&str>,
        name: &str,
        payload: &Value,
        options: &Value,
    ) -> Result<String> {
        let Some(spec) = self.specs.get(name) else {
            let names: Vec<&str> = self.specs.keys().map(String::as_str).collect();
            return Err(crate::other(format!(
                "[fyrqo] ctx.jobs.send: no job named \"{name}\" (a module src/jobs/{name}.ts); there are {}",
                names.join(", ")
            )));
        };
        let value = match &spec.payload {
            Some(schema) => {
                let (value, issues) = crate::schema::validate(schema, payload, "", false);
                if !issues.is_empty() {
                    let text: Vec<String> = issues
                        .iter()
                        .map(|i| format!("{} {}", if i.path.is_empty() { "/" } else { &i.path }, i.message))
                        .collect();
                    return Err(crate::other(format!(
                        "[fyrqo] ctx.jobs.send(\"{name}\"): the payload is not valid: {}",
                        text.join("; ")
                    )));
                }
                value
            }
            None => payload.clone(),
        };
        let json = if matches!(value, Value::Undefined) { None } else { Some(value.json_tree()?) };
        let bytes = json.as_ref().map_or(0, |j| j.to_string().len());
        if bytes > self.max_payload {
            return Err(crate::other(format!(
                "[fyrqo] ctx.jobs.send(\"{name}\"): the payload is {bytes} bytes as JSON, over jobs.maxPayloadBytes ({}): send an id and read the rest in the job",
                self.max_payload
            )));
        }
        let now = platform.now_ms().floor();
        let delay = match options.get("delay") {
            Value::Undefined | Value::Null => 0.0,
            v => duration(&v)?,
        };
        let key = match options.get("key") {
            Value::Undefined | Value::Null => None,
            k => Some(k.to_js_string()),
        };
        let job = JobRecord {
            id: crate::app::uuid(),
            name: name.to_string(),
            payload: json,
            attempts: 0,
            run_at: now + delay,
            created_at: now,
            key,
            request_id: request_id.map(str::to_string),
            error: None,
            failed_at: None,
        };
        let id = in_time(platform, self.queue.push(job.clone())).await?;
        if id == job.id {
            self.log("queued", &job, None, None);
            if let Ok(mut sent) = self.sent.lock()
                && let Some(list) = sent.as_mut()
            {
                list.push(job.clone());
            }
            match self.mode.load(Ordering::Acquire) {
                RUNNER => self.wake(),
                BACKGROUND if self.driver != "cloudflare-queues" => {
                    // Where no runner lives (a Worker), what is due runs in the background of the request, whoever
                    // sent it: on its host, without its visitor.
                    let jobs = self.clone();
                    let host = crate::platform::unvisited(platform);
                    let p = host.clone();
                    let task = Box::pin(async move {
                        jobs.drain(&p).await;
                    });
                    crate::platform::background(&host, task);
                }
                _ => {}
            }
        }
        Ok(id)
    }

    /// The dead letters, newest first, as `ctx.jobs.failed()` gives them.
    pub async fn failed(&self, limit: usize) -> Result<Value> {
        let dead = self.queue.failed(limit).await?;
        #[allow(clippy::cast_precision_loss)]
        Ok(Value::array(
            dead.into_iter()
                .map(|j| {
                    let mut fields = vec![
                        ("id", Value::str(j.id)),
                        ("name", Value::str(j.name)),
                        ("payload", j.payload.map_or(Value::Undefined, Value::from)),
                        ("attempts", Value::Number(j.attempts as f64)),
                        ("error", Value::str(j.error.unwrap_or_default())),
                        ("failedAt", Value::Number(j.failed_at.unwrap_or(0.0))),
                    ];
                    if let Some(r) = j.request_id {
                        fields.push(("requestId", Value::str(r)));
                    }
                    Value::object(fields)
                })
                .collect(),
        ))
    }

    /// `ctx.jobs.retry(id)`: a dead letter queued again.
    pub async fn retry(&self, platform: &Arc<dyn Platform>, id: &str) -> Result<bool> {
        let ok = in_time(platform, self.queue.retry(id, platform.now_ms().floor())).await?;
        if ok && self.mode.load(Ordering::Acquire) == RUNNER {
            self.wake();
        }
        Ok(ok)
    }

    /// Takes up to `limit` jobs of `name` that are due at `now`. Those that the queue gives too late go back.
    async fn claim(&self, platform: &Arc<dyn Platform>, name: &str, limit: usize, now: f64) -> Result<Vec<JobRecord>> {
        let until = self.lease_until(name, now);
        let (queue, name) = (self.queue.clone(), name.to_owned());
        let asked = Box::pin(async move { queue.claim(&name, limit, now, until).await });
        let queue = self.queue.clone();
        let late = move |jobs: Vec<JobRecord>| -> BoxFuture<'static, ()> {
            Box::pin(async move {
                if !jobs.is_empty() {
                    let _ = queue.release(&jobs).await;
                }
            })
        };
        in_time_or(platform, asked, late).await
    }

    /// Takes `key` until `until`. A lock that the queue gives too late is given back.
    async fn lock(&self, platform: &Arc<dyn Platform>, key: &str, now: f64, until: f64) -> Result<bool> {
        let (queue, own) = (self.queue.clone(), key.to_owned());
        let asked = Box::pin(async move { queue.lock(&own, now, until).await });
        let (queue, own) = (self.queue.clone(), key.to_owned());
        let late = move |got: bool| -> BoxFuture<'static, ()> {
            Box::pin(async move {
                if got {
                    let _ = queue.unlock(&own, until).await;
                }
            })
        };
        in_time_or(platform, asked, late).await
    }

    /// A job claimed until: now, plus its timeout and a margin.
    #[allow(clippy::cast_precision_loss)]
    fn lease_until(&self, name: &str, now: f64) -> f64 {
        now + self.specs.get(name).map_or(0, |s| s.timeout) as f64 + d::JOBS_LEASE_MARGIN as f64
    }

    /// Runs one claimed job and records what happened (done, retry, dead letter). A job is no visitor's: it runs on
    /// `platform` without one, also when a request's is handed in.
    pub async fn run(self: &Arc<Self>, job: JobRecord, platform: &Arc<dyn Platform>) -> RunResult {
        let host = crate::platform::unvisited(platform);
        let work = std::pin::pin!(self.run_on(job, &host));
        crate::platform::scope(host.clone(), work).await
    }

    async fn run_on(self: &Arc<Self>, job: JobRecord, platform: &Arc<dyn Platform>) -> RunResult {
        let started = platform.now_ms();
        let ctx = Arc::new(self.context(&job, platform));
        let failure = if self.specs.get(&job.name).is_some_and(|spec| job.attempts > u64::from(spec.attempts)) {
            Some("Attempt limit exhausted after an expired lease".to_owned())
        } else {
            self.execute(&job, &ctx).await
        };
        let now = platform.now_ms().floor();
        let took = Some(now - started.floor());
        let result = |outcome: Outcome, error: Option<&str>| RunResult {
            id: job.id.clone(),
            name: job.name.clone(),
            attempt: job.attempts,
            outcome,
            error: error.map(str::to_string),
        };
        let held = self.lease_until(&job.name, started);
        let Some(error) = failure else {
            self.noted(&job, platform, held, || self.queue.complete(&job.id)).await;
            self.log("done", &job, took, None);
            return result(Outcome::Done, None);
        };
        let spec = self.specs.get(&job.name);
        let retry = spec.filter(|s| job.attempts < u64::from(s.attempts));
        #[allow(clippy::cast_precision_loss)]
        let run_at = retry.map(|s| now + backoff_delay(s, job.attempts) as f64);
        self.noted(&job, platform, held, || self.queue.fail(&job, &error, run_at, now)).await;
        if run_at.is_some() {
            self.log("retry", &job, took, Some(&error));
            return result(Outcome::Retry, Some(&error));
        }
        self.log("failed", &job, took, Some(&error));
        self.report(&error, &ctx);
        result(Outcome::Failed, Some(&error))
    }

    /// Notes in the queue what a run did. When that fails it is tried again while the job is held: a job that has ended
    /// would run a second time, or be a dead letter, because its database was away for a moment.
    async fn noted<'a>(
        &self,
        job: &JobRecord,
        platform: &Arc<dyn Platform>,
        held: f64,
        note: impl Fn() -> BoxFuture<'a, Result<()>>,
    ) {
        let mut pause = d::JOBS_NOTE_PAUSE;
        while let Err(e) = in_time(platform, note()).await {
            #[allow(clippy::cast_precision_loss)]
            if platform.now_ms() + pause as f64 > held {
                eprintln!("[fyrqo] job {}: the queue failed: {e}", job.name);
                return;
            }
            platform.sleep(pause).await;
            pause = pause.saturating_mul(4);
        }
    }

    /// Runs one job's code with its context and timeout: the error's text when it failed.
    async fn execute(self: &Arc<Self>, job: &JobRecord, ctx: &Arc<Ctx>) -> Option<String> {
        let (Some(handler), Some(spec)) = (self.handlers.get(&job.name), self.specs.get(&job.name)) else {
            return Some(format!("no job named \"{}\" in this build", job.name));
        };
        let payload = job.payload.clone().map_or(Value::Undefined, Value::from);
        // An application handler can unwind while creating its future or while polling it.
        // Only this attempt fails. Other jobs and the scheduler share the runner's task.
        let run_ctx = ctx.clone();
        let run = std::pin::pin!(AssertUnwindSafe(async move { handler(run_ctx, payload).await }).catch_unwind());
        match select(run, ctx.platform.sleep(spec.timeout)).await {
            Either::Left((Ok(ran), _)) => ran.and_then(crate::answers::unless_error).err().map(|e| e.to_string()),
            Either::Left((Err(_), _)) => Some("Job handler panicked".into()),
            Either::Right(_) => Some(format!("timed out after {} ms", spec.timeout)),
        }
    }

    /// A job's context: no request; the stores, `ctx.jobs`, `ctx.job`, and the id of the request that sent it.
    fn context(self: &Arc<Self>, job: &JobRecord, platform: &Arc<dyn Platform>) -> Ctx {
        let (parts, ()) = http::Request::new(()).into_parts();
        let url = crate::Url::new("http", "localhost", &format!("/_fyrqo/jobs/{}", job.name));
        let mut ctx = Ctx::new(parts, url, crate::Body::default(), platform.clone());
        ctx.kv = self.stores.kv.clone();
        ctx.db = self.stores.db.clone();
        ctx.files = self.stores.files.clone();
        ctx.named = self.stores.named.clone();
        ctx.jobs = Some(self.clone());
        ctx.on_error = self.on_error.clone();
        let id = job.request_id.clone().unwrap_or_else(|| job.id.clone());
        let _ = ctx.request_id.set(id.into_boxed_str());
        ctx.job = Some(JobInfo {
            id: job.id.clone(),
            name: job.name.clone(),
            attempt: job.attempts.max(1),
            attempts: self.specs.get(&job.name).map_or(1, |spec| spec.attempts),
        });
        ctx
    }

    /// Tells `handleError` of a dead letter: `{ error, ctx, status: 500, where: "job", job }`.
    fn report(&self, message: &str, ctx: &Arc<Ctx>) {
        let Some(hook) = self.on_error.clone() else { return };
        let job = ctx.job.as_ref().map_or(Value::Undefined, JobInfo::to_value);
        let input = Value::object([
            ("error", crate::answers::caught(crate::other(message))),
            ("ctx", Value::object([("requestId", Value::str(ctx.request_id())), ("job", job.clone())])),
            ("status", Value::Number(500.0)),
            ("where", Value::str("job")),
            ("job", job),
        ]);
        crate::background::run(&ctx.platform, "handleError", || hook(ctx.clone(), input), || {});
    }

    /// One event of a job: a readable line in dev; one JSON line per finished run otherwise (queued is quiet).
    fn log(&self, event: &str, job: &JobRecord, ms: Option<f64>, error: Option<&str>) {
        let short = job.id.get(..8).unwrap_or(&job.id);
        if self.dev {
            match (event, error) {
                ("queued", _) => println!("[fyrqo] job {}#{short} queued", job.name),
                ("skipped", _) => {
                    println!(
                        "[fyrqo] job {}#{short} has not ended: the next run of its schedule is left out",
                        job.name
                    );
                }
                ("done", _) => println!("[fyrqo] job {}#{short} done in {} ms", job.name, ms.unwrap_or(0.0)),
                (_, e) => eprintln!(
                    "[fyrqo] job {}#{short} failed (attempt {}): {}",
                    job.name,
                    job.attempts,
                    e.unwrap_or_default()
                ),
            }
            return;
        }
        if event == "queued" {
            return;
        }
        #[allow(clippy::cast_precision_loss)]
        let mut fields = vec![
            ("event", Value::str(event)),
            ("name", Value::str(job.name.as_str())),
            ("id", Value::str(job.id.as_str())),
            ("attempt", Value::Number(job.attempts as f64)),
        ];
        if let Some(r) = &job.request_id {
            fields.push(("requestId", Value::str(r.as_str())));
        }
        if let Some(ms) = ms {
            fields.push(("ms", Value::Number(ms)));
        }
        if let Some(e) = error {
            fields.push(("error", Value::str(e)));
        }
        println!("{}", Value::object([("job", Value::object(fields))]).to_json().unwrap_or_default());
    }

    /// Queues the run of a schedule for its `tick` (ms), unless another instance did. One is left out while the last one
    /// waits or runs, unless the job says `overlap`. True when this call queued it.
    #[allow(clippy::cast_precision_loss)]
    async fn enqueue_tick(
        &self,
        platform: &Arc<dyn Platform>,
        schedule: &Schedule,
        tick: i64,
        now: f64,
        notes: TickNotes,
    ) -> Result<bool> {
        let name = &schedule.name;
        let overlap = self.specs.get(name).and_then(|spec| spec.overlap).unwrap_or(d::JOB_OVERLAP);
        let next = schedule.next(tick).unwrap_or(tick);
        let until = next as f64 + d::JOBS_LOCK_TTL as f64 + f64::from(notes.mark);
        let key = format!("{name}@{tick}");
        if notes.again {
            in_time(platform, self.queue.unlock(&key, until)).await?;
        }
        if !self.lock(platform, &key, now, until).await? {
            return Ok(false);
        }
        if notes.missed {
            // The first one to look for a schedule gets this lock: it is new, or has changed, and has missed nothing.
            let spec = self.specs.get(name);
            let expression = spec.and_then(|spec| spec.schedule.as_deref()).unwrap_or_default();
            let zone = spec.and_then(|spec| spec.timezone.as_deref()).unwrap_or("UTC");
            let seen = format!("{name}@{expression} {zone}");
            if self.lock(platform, &seen, now, now + d::JOBS_SCHEDULE_TTL as f64).await? {
                return Ok(false);
            }
        }
        let job = JobRecord {
            id: crate::app::uuid(),
            name: name.clone(),
            run_at: tick as f64,
            created_at: now,
            // On Cloudflare Queues a key lasts a day when its message is lost, and that would be a day without a run.
            key: (!overlap && self.driver != "cloudflare-queues").then(|| d::JOBS_SCHEDULE_KEY.to_string()),
            ..JobRecord::default()
        };
        let id = match in_time(platform, self.queue.push(job.clone())).await {
            Ok(id) => id,
            Err(e) => {
                in_time(platform, self.queue.unlock(&key, until)).await?;
                return Err(e);
            }
        };
        if id != job.id {
            self.log("skipped", &JobRecord { id, ..job }, None, None);
            return Ok(false);
        }
        if notes.missed {
            let time = crate::js::iso_string(tick as f64);
            eprintln!("[fyrqo] job {name}: no server ran it at {time}, so it runs now");
        }
        self.log("queued", &job, None, None);
        Ok(true)
    }

    /// A host's cron fired at `time` (ms): queues the schedules that are due. Returns how many. Where all instances
    /// share the queue's locks, this makes up the latest run missed in the last hour. Otherwise only the minute of the
    /// call counts: nothing here can tell a missed run from one that another instance made. A queue that fails for one
    /// schedule does not keep the others from their run: what failed is the answer after them.
    #[allow(clippy::cast_possible_truncation)]
    pub async fn tick(&self, platform: &Arc<dyn Platform>, time: f64) -> Result<usize> {
        let minute = (time as i64).div_euclid(60_000) * 60_000;
        let lookback = if self.queue.is_shared() { i64::try_from(d::JOBS_CRON_CATCHUP).unwrap_or(1) } else { 1 };
        let mut queued = 0;
        let mut failed = Vec::new();
        for s in &self.schedules {
            let Some(due) = s.next(minute - lookback * 60_000).filter(|due| *due <= minute) else { continue };
            match self.enqueue_tick(platform, s, s.latest(due, minute), time, TickNotes::default()).await {
                Ok(new) => queued += usize::from(new),
                Err(e) => runner::note(&mut failed, &e),
            }
        }
        if failed.is_empty() { Ok(queued) } else { Err(crate::other(failed.join("\n"))) }
    }

    /// Runs every due job, each job's `concurrency` at a time, until none is left (passes are bounded): where no
    /// runner lives, after a send and a host's cron. Returns the runs it made, in the order they were claimed.
    pub async fn drain(self: &Arc<Self>, platform: &Arc<dyn Platform>) -> Vec<RunResult> {
        let mut ran = Vec::new();
        for _ in 0..100 {
            let now = platform.now_ms().floor();
            let mut runs = Vec::new();
            for (name, spec) in &self.specs {
                let limit = usize::try_from(spec.concurrency).unwrap_or(1);
                match self.claim(platform, name, limit, now).await {
                    Ok(jobs) => runs.extend(jobs.into_iter().map(|job| self.run(job, platform))),
                    Err(e) => eprintln!("[fyrqo] jobs: the queue failed: {e}"),
                }
            }
            if runs.is_empty() {
                break;
            }
            ran.extend(futures_util::future::join_all(runs).await);
        }
        ran
    }

    /// Runs claimed jobs that a host brings (Cloudflare's queue), each job's `concurrency` at a time. The answer: those
    /// not started, because their `timeout` could end after `until`. The first ones of each job always start.
    pub async fn run_all(
        self: &Arc<Self>,
        jobs: Vec<JobRecord>,
        platform: &Arc<dyn Platform>,
        until: f64,
    ) -> Vec<JobRecord> {
        let mut by_name: IndexMap<String, VecDeque<JobRecord>> = IndexMap::new();
        for job in jobs {
            by_name.entry(job.name.clone()).or_default().push_back(job);
        }
        let by_name: Vec<_> = by_name.into_iter().map(|(name, waiting)| (name, Mutex::new(waiting))).collect();
        let lanes = by_name.iter().flat_map(|(name, waiting)| {
            let (concurrency, timeout) = self.specs.get(name).map_or((1, 0), |s| (s.concurrency, s.timeout));
            let count = waiting.lock().map_or(0, |w| w.len()).min(usize::try_from(concurrency).unwrap_or(1));
            #[allow(clippy::cast_precision_loss)]
            let last_start = until - timeout as f64;
            (0..count).map(move |_| async move {
                loop {
                    let Some(job) = waiting.lock().ok().and_then(|mut w| w.pop_front()) else { return };
                    self.run(job, platform).await;
                    if platform.now_ms() > last_start {
                        return;
                    }
                }
            })
        });
        futures_util::future::join_all(lanes).await;
        by_name.into_iter().flat_map(|(_, waiting)| waiting.into_inner().unwrap_or_default()).collect()
    }

    /// What a runner would have done between `since` and `now`, done at once (`runJobs()` of `fyrqo/test`): each
    /// schedule with a tick in that time queues its latest one (missed ticks run once, as the runner makes them up),
    /// then every due job runs, as [`Jobs::drain`] runs them.
    #[allow(clippy::cast_possible_truncation)]
    pub async fn run_due(
        self: &Arc<Self>,
        platform: &Arc<dyn Platform>,
        since: i64,
        now: f64,
    ) -> Result<Vec<RunResult>> {
        let at = now as i64;
        for s in &self.schedules {
            let Some(due) = s.next(since).filter(|k| *k <= at) else { continue };
            self.enqueue_tick(platform, s, s.latest(due, at), now, TickNotes::default()).await?;
        }
        Ok(self.drain(platform).await)
    }

    /// Looks for due jobs under names that this build does not have: renamed, or removed, since they were sent. They
    /// wait, as another build may still run them (a deployment that goes on, or is taken back), but not for good: the
    /// second part of the answer are those that have waited for long enough.
    #[allow(clippy::cast_precision_loss)]
    async fn unknown_jobs(
        &self,
        platform: &Arc<dyn Platform>,
        now: f64,
    ) -> Result<(Vec<(String, u64)>, Vec<JobRecord>)> {
        let mut names = in_time(platform, self.queue.names(now)).await?;
        names.retain(|(name, _)| !self.specs.contains_key(name));
        let mut overdue = Vec::new();
        for (name, _) in &names {
            let before = now - d::JOBS_UNKNOWN_KEPT as f64;
            let until = self.lease_until(name, now);
            overdue.extend(in_time(platform, self.queue.claim(name, UNKNOWN_BATCH, before, until)).await?);
        }
        Ok((names, overdue))
    }

    /// What a host without a runner does once an hour: tells of the jobs that no build knows, and ends the oldest.
    async fn sort_out(self: &Arc<Self>, platform: &Arc<dyn Platform>) {
        match self.unknown_jobs(platform, platform.now_ms().floor()).await {
            Ok((names, overdue)) => {
                for (name, jobs) in &names {
                    tell_unknown(name, *jobs);
                }
                futures_util::future::join_all(overdue.into_iter().map(|job| self.run(job, platform))).await;
            }
            Err(e) => eprintln!("[fyrqo] jobs: the queue failed: {e}"),
        }
    }

    /// A host's cron: the ticks, then (where the queue is this runtime's) the runs.
    #[allow(clippy::cast_possible_truncation)]
    pub async fn scheduled(self: &Arc<Self>, time: f64, platform: &Arc<dyn Platform>) {
        if let Err(e) = self.tick(platform, time).await {
            eprintln!("[fyrqo] jobs: the schedule's tick failed: {e}");
        }
        if self.driver != "cloudflare-queues" {
            self.drain(platform).await;
            if (time as i64).div_euclid(60_000).rem_euclid(60) == 0 {
                self.sort_out(platform).await;
            }
        }
    }
}

fn no_answer() -> crate::Error {
    crate::other(format!("the queue did not answer in {} s", d::JOBS_QUEUE_TIMEOUT / 1000))
}

/// What `asked` gives, if the queue answers in time. A database that fails over can lose a statement without a word, and
/// whoever waits for its answer would stand still for good: all jobs of the server.
pub(crate) async fn in_time<T>(platform: &Arc<dyn Platform>, asked: BoxFuture<'_, Result<T>>) -> Result<T> {
    match select(asked, platform.sleep(d::JOBS_QUEUE_TIMEOUT)).await {
        Either::Left((answer, _)) => answer,
        Either::Right(_) => Err(no_answer()),
    }
}

/// As [`in_time`]. `late` gets what comes after that, for as long as it is of use.
async fn in_time_or<T: MaybeSend + 'static>(
    platform: &Arc<dyn Platform>,
    asked: BoxFuture<'static, Result<T>>,
    late: impl FnOnce(T) -> BoxFuture<'static, ()> + MaybeSend + 'static,
) -> Result<T> {
    let asked = match select(asked, platform.sleep(d::JOBS_QUEUE_TIMEOUT)).await {
        Either::Left((answer, _)) => return answer,
        Either::Right(((), asked)) => asked,
    };
    let limit = platform.sleep(d::JOBS_LEASE_MARGIN);
    let undo = async move {
        if let Either::Left((Ok(answer), _)) = select(asked, limit).await {
            late(answer).await;
        }
    };
    crate::platform::background(platform, Box::pin(undo));
    Err(no_answer())
}

/// A delay option: milliseconds, or a duration (`"30s"`, `"5m"`).
fn duration(v: &Value) -> Result<f64> {
    let fail = || crate::other(format!("ctx.jobs.send: delay: not a duration: {}", v.to_js_string()));
    if let Value::Number(n) = v {
        return if n.is_finite() && *n >= 0.0 { Ok(*n) } else { Err(fail()) };
    }
    let text = v.to_js_string();
    let t = text.trim();
    let split = t.find(|c: char| !c.is_ascii_digit() && c != '.').unwrap_or(t.len());
    let (n, unit) = t.split_at(split);
    let unit_ms = match unit.trim() {
        "ms" => 1.0,
        "s" => 1000.0,
        "m" => 60_000.0,
        "h" => 3_600_000.0,
        "d" => 86_400_000.0,
        _ => f64::NAN,
    };
    match n.parse::<f64>() {
        Ok(n) if unit_ms.is_finite() && !n.is_nan() && !t.starts_with('.') => Ok(n * unit_ms),
        _ => Err(fail()),
    }
}
