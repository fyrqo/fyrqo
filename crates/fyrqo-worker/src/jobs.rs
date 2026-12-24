//! Jobs on Workers (RFC 0023): the `cloudflare-queues` driver (the Worker's own queue: `send` goes to its producer,
//! the batches its consumer gets run the jobs and ack or retry each message after the job's backoff), and the
//! `scheduled` and `queue` handlers the generated Worker calls. As `packages/fyrqo/src/jobs/cloudflare.ts` does.

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use fyrqo::data::{DriverOptions, KvStore};
use fyrqo::jobs::{DatabaseQueue, JobQueue, MemoryQueue, renamed, scoped_key};
use fyrqo::spec::JobRecord;
use fyrqo::{AppBuilder, BoxFuture, Platform, Value};
use worker::MessageExt;

use crate::{Build, D1, WorkerPlatform, WorkersKv, app_for};

thread_local! {
    /// This isolate's `cloudflare-queues` driver: the queue handler settles its messages through it.
    static QUEUE: RefCell<Option<Arc<CloudflareQueue>>> = const { RefCell::new(None) };
}

/// The longest delay Cloudflare Queues takes, in seconds (12 hours).
const MAX_DELAY_SECONDS: f64 = 43_200.0;

/// How long one call of a consumer may take (15 minutes): Cloudflare ends it then, and its runs with it.
const CONSUMER_MS: f64 = 900_000.0;

/// A message that comes this much before its time is no early one: two machines' clocks differ a little.
const CLOCKS_MS: f64 = 1000.0;

fn seconds(ms: f64) -> u32 {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let s = (ms / 1000.0).ceil().clamp(0.0, MAX_DELAY_SECONDS) as u32;
    s
}

/// The runs that a message has brought, this one included: its `deliveries`, without those before the job was due. It
/// comes back from such a one when no new message could be sent in its place.
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss)]
fn runs_of(deliveries: u32, sent: u64, run_at: f64) -> u64 {
    let waited = run_at - CLOCKS_MS - sent as f64;
    let early = ((waited / (MAX_DELAY_SECONDS * 1000.0)).ceil() - 1.0).max(0.0) as u64;
    u64::from(deliveries).saturating_sub(early).max(1)
}

fn other(e: impl std::fmt::Display) -> fyrqo::Error {
    fyrqo::other(e.to_string())
}

/// The `cloudflare-queues` driver over the producer binding of the Worker's `env`. Dead letters and schedule locks
/// are kept in `store` (the database driver on `ctx.db` when `data.db` is set, else this isolate's memory).
pub struct CloudflareQueue {
    producer: worker::Queue,
    store: Arc<dyn JobQueue>,
    kv: Arc<dyn KvStore>,
    /// The messages of the batch being run, by job id: how a run's outcome reaches its message.
    in_flight: RefCell<HashMap<String, (worker::RawMessage, Option<String>)>>,
}

impl CloudflareQueue {
    pub fn new(producer: worker::Queue, store: Arc<dyn JobQueue>, kv: Arc<dyn KvStore>) -> Self {
        CloudflareQueue { producer, store, kv, in_flight: RefCell::new(HashMap::new()) }
    }
    async fn send(&self, job: &JobRecord, delay: u32) -> fyrqo::Result<()> {
        let body = serde_json::to_value(job).map_err(other)?;
        self.producer.send(worker::MessageBuilder::new(body).delay_seconds(delay).build()).await.map_err(other)
    }
    /// Queues has no lookup: the key's job is remembered in `ctx.kv` until it finishes.
    async fn remember(&self, job: &JobRecord) -> fyrqo::Result<()> {
        let Some(key) = &job.key else { return Ok(()) };
        let name = format!("{}{}", fyrqo::defaults::JOBS_KEY_PREFIX, scoped_key(&job.name, key));
        #[allow(clippy::cast_precision_loss)]
        let ttl = (fyrqo::defaults::JOBS_LOCK_TTL / 1000) as f64;
        self.kv.set(&name, &Value::str(job.id.as_str()), Some(ttl)).await
    }
    /// Sends a job in a new message, due at its `run_at`, in place of the one it came in. `attempts`: the runs it had.
    async fn again(&self, job: &JobRecord) -> fyrqo::Result<()> {
        // Its key lasts a day, and a message half of one: it is still remembered when the job comes again.
        self.remember(job).await?;
        self.send(job, seconds(job.run_at - worker::js_sys::Date::now())).await?;
        if let Some((message, _)) = self.take(&job.id) {
            message.ack();
        }
        Ok(())
    }
    /// [`CloudflareQueue::again`] for each of them. The log tells of those that cannot be sent.
    async fn send_again(&self, jobs: Vec<JobRecord>) {
        futures_util::future::join_all(jobs.into_iter().map(|job| async move {
            if let Err(e) = self.again(&job).await {
                worker::console_error!("[fyrqo] job {}: the queue failed: {e}", job.name);
            }
        }))
        .await;
    }
    async fn unkey(&self, key: Option<String>) {
        if let Some(key) = key {
            let _ = self.kv.delete(&format!("{}{key}", fyrqo::defaults::JOBS_KEY_PREFIX)).await;
        }
    }
    fn take(&self, id: &str) -> Option<(worker::RawMessage, Option<String>)> {
        self.in_flight.borrow_mut().remove(id)
    }
}

impl JobQueue for CloudflareQueue {
    fn push(&self, job: JobRecord) -> BoxFuture<'_, fyrqo::Result<String>> {
        Box::pin(async move {
            if let Some(key) = &job.key {
                let name = format!("{}{}", fyrqo::defaults::JOBS_KEY_PREFIX, scoped_key(&job.name, key));
                if let Some(held) = self.kv.get(&name).await?.as_str() {
                    return Ok(held.to_string());
                }
                self.remember(&job).await?;
            }
            if let Err(e) = self.send(&job, seconds(job.run_at - worker::js_sys::Date::now())).await {
                if let Some(key) = job.key.as_deref() {
                    let name = format!("{}{}", fyrqo::defaults::JOBS_KEY_PREFIX, scoped_key(&job.name, key));
                    if self.kv.get(&name).await?.as_str() == Some(job.id.as_str()) {
                        self.kv.delete(&name).await?;
                    }
                }
                return Err(e);
            }
            Ok(job.id)
        })
    }
    // Cloudflare pushes batches to the consumer: there is nothing to poll.
    fn claim<'a>(&'a self, _: &'a str, _: usize, _: f64, _: f64) -> BoxFuture<'a, fyrqo::Result<Vec<JobRecord>>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn complete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            if let Some((message, key)) = self.take(id) {
                message.ack();
                self.unkey(key).await;
            }
            Ok(())
        })
    }
    fn fail<'a>(
        &'a self,
        job: &'a JobRecord,
        error: &'a str,
        run_at: Option<f64>,
        now: f64,
    ) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            if let Some(at) = run_at.filter(|at| at - now > MAX_DELAY_SECONDS * 1000.0) {
                return self.again(&JobRecord { run_at: at, ..job.clone() }).await;
            }
            if let Some(at) = run_at {
                if let Some((message, _)) = self.take(&job.id) {
                    let options = worker::QueueRetryOptionsBuilder::new().with_delay_seconds(seconds(at - now)).build();
                    message.retry_with_options(&options);
                }
                return Ok(());
            }
            let dead = JobRecord { key: None, ..job.clone() };
            self.store.push(dead.clone()).await?;
            self.store.fail(&dead, error, None, now).await?;
            if let Some((message, key)) = self.take(&job.id) {
                message.ack();
                self.unkey(key).await;
            }
            Ok(())
        })
    }
    fn release<'a>(&'a self, jobs: &'a [JobRecord]) -> BoxFuture<'a, fyrqo::Result<()>> {
        Box::pin(async move {
            for job in jobs {
                if let Some((message, _)) = self.take(&job.id) {
                    let delay = seconds(job.run_at - worker::js_sys::Date::now());
                    let options = worker::QueueRetryOptionsBuilder::new().with_delay_seconds(delay).build();
                    message.retry_with_options(&options);
                }
            }
            Ok(())
        })
    }
    fn failed(&self, limit: usize) -> BoxFuture<'_, fyrqo::Result<Vec<JobRecord>>> {
        self.store.failed(limit)
    }
    fn retry<'a>(&'a self, id: &'a str, now: f64) -> BoxFuture<'a, fyrqo::Result<bool>> {
        Box::pin(async move {
            let max = usize::try_from(fyrqo::defaults::JOBS_MAX_FAILED).unwrap_or(1000);
            let Some(dead) = self.store.failed(max).await?.into_iter().find(|j| j.id == id) else { return Ok(false) };
            if !self.store.retry(id, now).await? {
                return Ok(false);
            }
            self.store.complete(id).await?;
            let job = JobRecord { attempts: 0, run_at: now, error: None, failed_at: None, ..dead };
            self.send(&job, 0).await?;
            Ok(true)
        })
    }
    fn unlock<'a>(&'a self, key: &'a str, until: f64) -> BoxFuture<'a, fyrqo::Result<()>> {
        self.store.unlock(key, until)
    }
    fn lock<'a>(&'a self, key: &'a str, now: f64, until: f64) -> BoxFuture<'a, fyrqo::Result<bool>> {
        self.store.lock(key, now, until)
    }
    fn is_shared(&self) -> bool {
        self.store.is_shared()
    }
}

/// A message body that is a job record (what this driver sends).
fn record_of(body: &worker::wasm_bindgen::JsValue) -> Option<JobRecord> {
    let text = worker::js_sys::JSON::stringify(body).ok()?.as_string()?;
    serde_json::from_str(&text).ok()
}

/// The `queue` handler for a batch of the jobs queue, each job's `concurrency` at a time: each message is a job, its
/// attempt the runs it had before and Cloudflare's count. A job that is not due yet, its delay being longer than
/// Cloudflare holds a message, is sent again, and so is one that this call has no time for.
pub async fn queue(
    app: fn() -> AppBuilder,
    build: &Build,
    batch: worker::MessageBatch<()>,
    env: worker::Env,
    ctx: worker::Context,
) -> worker::Result<()> {
    let app = app_for(app, build, &env).map_err(worker::Error::RustError)?;
    let Some(jobs) = app.jobs().cloned() else {
        return Err(worker::Error::RustError("a batch of the jobs queue, and this app has no jobs".into()));
    };
    let Some(queue) = QUEUE.with(|q| q.borrow().clone()) else {
        let queue = batch.queue();
        return Err(worker::Error::RustError(format!(
            "[fyrqo] jobs: a batch of {queue} arrived, and jobs.driver is not cloudflare-queues"
        )));
    };
    let platform: Arc<dyn Platform> = Arc::new(WorkerPlatform::new(env, crate::Waiter::Request(Rc::new(ctx))));
    let started = platform.now_ms();
    let (mut due, mut early) = (Vec::new(), Vec::new());
    let mut batched = Vec::new();
    for message in batch.raw_iter() {
        let Some(mut job) = record_of(&message.body()) else {
            worker::console_error!("[fyrqo] jobs: message {} of {} is not a job; dropped", message.id(), batch.queue());
            message.ack();
            continue;
        };
        let is_early = job.run_at - started > CLOCKS_MS;
        if !is_early {
            job.attempts += runs_of(message.attempts(), message.timestamp().as_millis(), job.run_at);
        }
        queue
            .in_flight
            .borrow_mut()
            .insert(job.id.clone(), (message, job.key.as_deref().map(|k| scoped_key(&job.name, k))));
        batched.push(job.clone());
        if is_early { &mut early } else { &mut due }.push(job);
    }
    #[allow(clippy::cast_precision_loss)]
    let until = started + CONSUMER_MS - fyrqo::defaults::JOBS_LEASE_MARGIN as f64;
    let (mut left, ()) = futures_util::future::join(jobs.run_all(due, &platform, until), queue.send_again(early)).await;
    for job in &mut left {
        // This time was no run of theirs.
        job.attempts -= 1;
    }
    queue.send_again(left).await;
    // Of these nothing could be noted. A message that nobody answers for is gone with its batch.
    queue.release(&batched).await.map_err(|e| worker::Error::RustError(e.to_string()))
}

/// The jobs of the build (`jobs.json`) and, with `jobs.driver: 'cloudflare-queues'`, their queue: the producer
/// binding, with dead letters and locks on D1 (`data.db`) or in memory, and keys in `ctx.kv`.
pub(crate) fn with_jobs(
    mut builder: AppBuilder,
    build: &Build,
    options: &fyrqo::AppOptions,
    env: &worker::Env,
) -> Result<AppBuilder, String> {
    let Some(text) = build.jobs else { return Ok(builder) };
    let manifest: fyrqo::spec::JobsManifest = serde_json::from_str(text).map_err(|e| format!("jobs.json: {e}"))?;
    builder = builder.jobs_manifest(manifest.clone());
    let Some(jobs) = options.jobs.as_ref().filter(|j| j.driver == Some(fyrqo::spec::JobDriver::CloudflareQueues))
    else {
        return Ok(builder);
    };
    let name = jobs.binding.as_deref().unwrap_or(fyrqo::defaults::JOBS_QUEUE_BINDING);
    let producer = env.queue(name).map_err(|e| format!("jobs.driver cloudflare-queues: binding {name}: {e}"))?;
    let data = options.data.clone().unwrap_or_default();
    let bound = |d: &Option<DriverOptions>, driver: fyrqo::data::Driver| {
        d.as_ref().filter(|d| d.driver == driver).and_then(|d| d.binding.clone())
    };
    let store: Arc<dyn JobQueue> = match bound(&data.db, fyrqo::data::Driver::D1).and_then(|b| env.d1(&b).ok()) {
        Some(d1) => renamed(Arc::new(DatabaseQueue::new(Arc::new(D1(d1)))), &manifest),
        None => {
            let max = usize::try_from(fyrqo::defaults::JOBS_MAX_FAILED).unwrap_or(1000);
            Arc::new(MemoryQueue::new(usize::MAX, max))
        }
    };
    let kv: Arc<dyn KvStore> = match bound(&data.kv, fyrqo::data::Driver::CloudflareKv).and_then(|b| env.kv(&b).ok()) {
        Some(kv) => Arc::new(WorkersKv(kv)),
        None => Arc::new(fyrqo::data::MemoryKv::new()),
    };
    let queue = Arc::new(CloudflareQueue::new(producer, store, kv));
    QUEUE.with(|q| *q.borrow_mut() = Some(queue.clone()));
    Ok(builder.job_queue(queue))
}

/// The `scheduled` handler: queues the schedules due at the event's time and, unless the jobs go through the
/// queue, runs them. Returns whether the app's own `scheduled` handler gets this cron too (Fyrqo added
/// `fyrqo_crons`: those are the jobs'). The `other_crons` of the app leave the schedules to the jobs' one, which fires
/// in the same minute, unless all isolates share the queue's locks.
pub async fn scheduled(
    app: fn() -> AppBuilder,
    build: &Build,
    event: &worker::ScheduledEvent,
    env: worker::Env,
    ctx: worker::ScheduleContext,
    fyrqo_crons: &[&str],
    other_crons: &[&str],
) -> bool {
    let cron = event.cron();
    let own = !fyrqo_crons.contains(&cron.as_str());
    let app = match app_for(app, build, &env) {
        Ok(a) => a,
        Err(e) => {
            worker::console_error!("[fyrqo] {e}");
            return own;
        }
    };
    if let Some(jobs) = app.jobs().cloned() {
        let platform: Arc<dyn Platform> = Arc::new(WorkerPlatform::new(env, crate::Waiter::Schedule(Rc::new(ctx))));
        if jobs.queue().is_shared() || !other_crons.contains(&cron.as_str()) {
            jobs.scheduled(event.schedule(), &platform).await;
        } else {
            jobs.drain(&platform).await;
        }
    }
    own
}
