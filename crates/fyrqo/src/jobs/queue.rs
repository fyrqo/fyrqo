//! The job queue every driver implements, and the memory driver: the same contract as `JobQueue` in
//! `packages/fyrqo/src/jobs/queue.ts`. At least once: a claimed job is held until its lease ends, and `claim`
//! counts the attempt, so a job whose worker died is claimed again and still runs out of attempts.

use std::collections::HashMap;
use std::collections::hash_map::Entry;
use std::sync::{Arc, Mutex};

use crate::spec::{JobRecord, JobsManifest};
use crate::{BoxFuture, MaybeSend, MaybeSync, Result};

/// Driver key shared by TS and Rust, scoped to a job definition.
pub fn scoped_key(name: &str, key: &str) -> String {
    format!("{}:{key}", serde_json::Value::String(name.to_owned()))
}

/// Where jobs wait. Times are milliseconds since the epoch.
pub trait JobQueue: MaybeSend + MaybeSync {
    /// Adds a job. With a `key`, the id of the waiting or running job with that key when there is one.
    fn push(&self, job: JobRecord) -> BoxFuture<'_, Result<String>>;
    /// Takes up to `limit` jobs of `name` due at `now`, holding them until `until`; their `attempts` counts this run.
    fn claim<'a>(&'a self, name: &'a str, limit: usize, now: f64, until: f64) -> BoxFuture<'a, Result<Vec<JobRecord>>>;
    /// A run that succeeded: the job is gone.
    fn complete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<()>>;
    /// A run that failed at `now`: back in the queue at `run_at`, or (`None`) a dead letter. Nothing changes when a later
    /// run holds the job by now, one with more `attempts`: a call that was not answered in time comes again.
    fn fail<'a>(
        &'a self,
        job: &'a JobRecord,
        error: &'a str,
        run_at: Option<f64>,
        now: f64,
    ) -> BoxFuture<'a, Result<()>>;
    /// Claimed jobs given back unrun (a stop past its grace period): due now, the attempt not counted.
    fn release<'a>(&'a self, jobs: &'a [JobRecord]) -> BoxFuture<'a, Result<()>>;
    /// The dead letters, newest first.
    fn failed(&self, limit: usize) -> BoxFuture<'_, Result<Vec<JobRecord>>>;
    /// A dead letter queued again, due now, its attempts from zero. False when there is none with that id.
    fn retry<'a>(&'a self, id: &'a str, now: f64) -> BoxFuture<'a, Result<bool>>;
    /// Takes `key` until `until`: true for the first caller only. One run per schedule tick across instances.
    fn lock<'a>(&'a self, key: &'a str, now: f64, until: f64) -> BoxFuture<'a, Result<bool>>;
    /// Undo a reservation whose scheduled job failed to persist.
    fn unlock<'a>(&'a self, _key: &'a str, _until: f64) -> BoxFuture<'a, Result<()>> {
        Box::pin(async { Ok(()) })
    }
    /// How many jobs of each name are due at `now` and not held: the log tells of those that no build knows any more.
    fn names(&self, _now: f64) -> BoxFuture<'_, Result<Vec<(String, u64)>>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    /// For the metrics: how many jobs of each name are due at `now` and have not ended (one that runs is still in the
    /// queue), and how many are dead letters. Asked at each scrape, so it should not read every job. With `None` the
    /// metrics leave the two numbers out.
    fn counts(&self, _now: f64) -> BoxFuture<'_, Result<Option<Vec<QueueCount>>>> {
        Box::pin(async { Ok(None) })
    }
    /// Whether all instances of the app see these locks. A queue of the app's own has to see to that.
    #[doc(hidden)]
    fn is_shared(&self) -> bool {
        true
    }
}

/// The jobs of one name in a queue.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueueCount {
    pub name: String,
    pub waiting: u64,
    pub dead: u64,
}

/// `queue`, where the jobs in `names` of the manifest have another name: apps with one queue can each have a job
/// `cleanup`, and each takes its own and has its own locks. What waits there as `cleanup`, from before, is `/cleanup`
/// here: nobody knows whose it is, and no job is called so.
pub fn renamed(queue: Arc<dyn JobQueue>, manifest: &JobsManifest) -> Arc<dyn JobQueue> {
    let JobsManifest { names, others, .. } = manifest;
    if names.is_empty() && others.is_empty() {
        return queue;
    }
    let there: HashMap<_, _> = names
        .iter()
        .flat_map(|(name, in_queue)| [(name.clone(), in_queue.clone()), (format!("/{name}"), name.clone())])
        .collect();
    let here = there.iter().map(|(name, in_queue)| (in_queue.clone(), name.clone())).collect();
    Arc::new(Renamed { queue, there, here, others: others.clone() })
}

struct Renamed {
    queue: Arc<dyn JobQueue>,
    /// The names in the queue, by those of the app.
    there: HashMap<String, String>,
    /// The names of the app, by those in the queue.
    here: HashMap<String, String>,
    /// The jobs of the other apps, by their names in the queue.
    others: Vec<String>,
}

fn named(mut job: JobRecord, names: &HashMap<String, String>) -> JobRecord {
    if let Some(name) = names.get(&job.name) {
        job.name.clone_from(name);
    }
    job
}

impl Renamed {
    fn sent(&self, job: &JobRecord) -> JobRecord {
        named(job.clone(), &self.there)
    }
    fn taken(&self, jobs: Vec<JobRecord>) -> Vec<JobRecord> {
        jobs.into_iter().map(|job| named(job, &self.here)).collect()
    }
    /// The key of a schedule's lock is `<name>@<tick>`.
    fn lock_key(&self, key: &str) -> String {
        match key.split_once('@').and_then(|(name, tick)| Some((self.there.get(name)?, tick))) {
            Some((name, tick)) => format!("{name}@{tick}"),
            None => key.to_owned(),
        }
    }
}

impl JobQueue for Renamed {
    fn push(&self, job: JobRecord) -> BoxFuture<'_, Result<String>> {
        self.queue.push(named(job, &self.there))
    }
    fn claim<'a>(&'a self, name: &'a str, limit: usize, now: f64, until: f64) -> BoxFuture<'a, Result<Vec<JobRecord>>> {
        let name = self.there.get(name).map_or(name, String::as_str);
        Box::pin(async move { Ok(self.taken(self.queue.claim(name, limit, now, until).await?)) })
    }
    fn complete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<()>> {
        self.queue.complete(id)
    }
    fn fail<'a>(
        &'a self,
        job: &'a JobRecord,
        error: &'a str,
        run_at: Option<f64>,
        now: f64,
    ) -> BoxFuture<'a, Result<()>> {
        let job = self.sent(job);
        Box::pin(async move { self.queue.fail(&job, error, run_at, now).await })
    }
    fn release<'a>(&'a self, jobs: &'a [JobRecord]) -> BoxFuture<'a, Result<()>> {
        let jobs: Vec<JobRecord> = jobs.iter().map(|job| self.sent(job)).collect();
        Box::pin(async move { self.queue.release(&jobs).await })
    }
    fn failed(&self, limit: usize) -> BoxFuture<'_, Result<Vec<JobRecord>>> {
        Box::pin(async move { Ok(self.taken(self.queue.failed(limit).await?)) })
    }
    fn retry<'a>(&'a self, id: &'a str, now: f64) -> BoxFuture<'a, Result<bool>> {
        self.queue.retry(id, now)
    }
    fn lock<'a>(&'a self, key: &'a str, now: f64, until: f64) -> BoxFuture<'a, Result<bool>> {
        let key = self.lock_key(key);
        Box::pin(async move { self.queue.lock(&key, now, until).await })
    }
    fn unlock<'a>(&'a self, key: &'a str, until: f64) -> BoxFuture<'a, Result<()>> {
        let key = self.lock_key(key);
        Box::pin(async move { self.queue.unlock(&key, until).await })
    }
    fn names(&self, now: f64) -> BoxFuture<'_, Result<Vec<(String, u64)>>> {
        Box::pin(async move {
            let known = self.queue.names(now).await?.into_iter();
            let known = known.filter(|(name, _)| !self.others.contains(name));
            Ok(known.map(|(name, jobs)| (self.here.get(&name).cloned().unwrap_or(name), jobs)).collect())
        })
    }
    fn counts(&self, now: f64) -> BoxFuture<'_, Result<Option<Vec<QueueCount>>>> {
        Box::pin(async move {
            let Some(known) = self.queue.counts(now).await? else { return Ok(None) };
            let own = known.into_iter().filter(|count| !self.others.contains(&count.name));
            Ok(Some(own.map(|c| QueueCount { name: self.here.get(&c.name).cloned().unwrap_or(c.name), ..c }).collect()))
        })
    }
    fn is_shared(&self) -> bool {
        self.queue.is_shared()
    }
}

struct Held {
    job: JobRecord,
    /// Claimed until; 0 while waiting.
    until: f64,
}

#[derive(Default)]
struct State {
    held: HashMap<String, Held>,
    keys: HashMap<String, String>,
    /// Newest first.
    dead: Vec<JobRecord>,
    locks: HashMap<String, f64>,
}

/// Jobs in this process's memory: for development and tests, lost on restart. Bounded.
pub struct MemoryQueue {
    state: Mutex<State>,
    max_queued: usize,
    max_failed: usize,
}

impl MemoryQueue {
    pub fn new(max_queued: usize, max_failed: usize) -> MemoryQueue {
        MemoryQueue { state: Mutex::new(State::default()), max_queued, max_failed }
    }
    fn with<T>(&self, f: impl FnOnce(&mut State) -> T) -> Result<T> {
        let mut state = self.state.lock().map_err(|_| crate::other("the job queue's lock is poisoned"))?;
        Ok(f(&mut state))
    }
}

fn ready<'a, T: MaybeSend + 'a>(value: Result<T>) -> BoxFuture<'a, Result<T>> {
    Box::pin(std::future::ready(value))
}

impl JobQueue for MemoryQueue {
    fn is_shared(&self) -> bool {
        false
    }
    fn push(&self, job: JobRecord) -> BoxFuture<'_, Result<String>> {
        let max = self.max_queued;
        ready(
            self.with(|s| {
                if let Some(key) = &job.key
                    && let Some(id) = s.keys.get(&scoped_key(&job.name,key))
                {
                    return Ok(id.clone());
                }
                if s.held.len() >= max {
                    return Err(crate::other(format!(
                        "[fyrqo] jobs: the memory queue holds {max} jobs (jobs.maxQueued); send fewer, or use the database driver"
                    )));
                }
                if let Some(key) = &job.key {
                    s.keys.insert(scoped_key(&job.name,key), job.id.clone());
                }
                let id = job.id.clone();
                s.held.insert(id.clone(), Held { job, until: 0.0 });
                Ok(id)
            })
            .and_then(|r| r),
        )
    }
    fn claim<'a>(&'a self, name: &'a str, limit: usize, now: f64, until: f64) -> BoxFuture<'a, Result<Vec<JobRecord>>> {
        ready(self.with(|s| {
            let mut due: Vec<&mut Held> =
                s.held.values_mut().filter(|h| h.job.name == name && h.job.run_at <= now && h.until <= now).collect();
            due.sort_by(|a, b| {
                a.job.run_at.total_cmp(&b.job.run_at).then(a.job.created_at.total_cmp(&b.job.created_at))
            });
            due.into_iter()
                .take(limit)
                .map(|h| {
                    h.until = until;
                    h.job.attempts += 1;
                    h.job.clone()
                })
                .collect()
        }))
    }
    fn complete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<()>> {
        ready(self.with(|s| {
            if let Some(h) = s.held.remove(id)
                && let Some(key) = &h.job.key
            {
                s.keys.remove(&scoped_key(&h.job.name, key));
            }
        }))
    }
    fn fail<'a>(
        &'a self,
        job: &'a JobRecord,
        error: &'a str,
        run_at: Option<f64>,
        now: f64,
    ) -> BoxFuture<'a, Result<()>> {
        let max = self.max_failed;
        ready(self.with(|s| {
            let Entry::Occupied(held) = s.held.entry(job.id.clone()) else { return };
            if held.get().job.attempts > job.attempts {
                return;
            }
            let mut h = held.remove();
            h.job.error = Some(error.to_string());
            match run_at {
                Some(at) => {
                    h.job.run_at = at;
                    h.until = 0.0;
                    s.held.insert(job.id.clone(), h);
                }
                None => {
                    if let Some(key) = h.job.key.take() {
                        s.keys.remove(&scoped_key(&h.job.name, &key));
                    }
                    h.job.failed_at = Some(now);
                    s.dead.insert(0, h.job);
                    s.dead.truncate(max);
                }
            }
        }))
    }
    fn release<'a>(&'a self, jobs: &'a [JobRecord]) -> BoxFuture<'a, Result<()>> {
        ready(self.with(|s| {
            for job in jobs {
                if let Some(h) = s.held.get_mut(&job.id).filter(|h| h.job.attempts == job.attempts) {
                    h.until = 0.0;
                    h.job.attempts = h.job.attempts.saturating_sub(1);
                }
            }
        }))
    }
    fn failed(&self, limit: usize) -> BoxFuture<'_, Result<Vec<JobRecord>>> {
        ready(self.with(|s| s.dead.iter().take(limit).cloned().collect()))
    }
    fn retry<'a>(&'a self, id: &'a str, now: f64) -> BoxFuture<'a, Result<bool>> {
        ready(self.with(|s| {
            let Some(i) = s.dead.iter().position(|j| j.id == id) else { return false };
            let mut job = s.dead.remove(i);
            job.attempts = 0;
            job.run_at = now;
            job.error = None;
            job.failed_at = None;
            s.held.insert(job.id.clone(), Held { job, until: 0.0 });
            true
        }))
    }
    fn counts(&self, now: f64) -> BoxFuture<'_, Result<Option<Vec<QueueCount>>>> {
        ready(self.with(|s| {
            let mut names: HashMap<&str, (u64, u64)> = HashMap::new();
            for held in s.held.values().filter(|h| h.job.run_at <= now) {
                names.entry(&held.job.name).or_default().0 += 1;
            }
            for job in &s.dead {
                names.entry(&job.name).or_default().1 += 1;
            }
            let counts = names.into_iter();
            Some(counts.map(|(name, (waiting, dead))| QueueCount { name: name.to_string(), waiting, dead }).collect())
        }))
    }
    fn unlock<'a>(&'a self, key: &'a str, until: f64) -> BoxFuture<'a, Result<()>> {
        ready(self.with(|s| {
            if s.locks.get(key) == Some(&until) {
                s.locks.remove(key);
            }
        }))
    }
    fn lock<'a>(&'a self, key: &'a str, now: f64, until: f64) -> BoxFuture<'a, Result<bool>> {
        ready(self.with(|s| {
            s.locks.retain(|_, held| *held > now);
            if s.locks.contains_key(key) {
                return false;
            }
            s.locks.insert(key.to_string(), until);
            true
        }))
    }
}
