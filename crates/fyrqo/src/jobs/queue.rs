//! The job queue every driver implements, and the memory driver: the same contract as `JobQueue` in
//! `packages/fyrqo/src/jobs/queue.ts`. At least once: a claimed job is held until its lease ends, and `claim`
//! counts the attempt, so a job whose worker died is claimed again and still runs out of attempts.

use std::collections::HashMap;
use std::sync::Mutex;

use crate::spec::JobRecord;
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
    /// A run that failed at `now`: back in the queue at `run_at`, or (`None`) a dead letter.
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
    /// Whether all instances of the app see these locks. A queue of the app's own has to see to that.
    #[doc(hidden)]
    fn is_shared(&self) -> bool {
        true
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
            let Some(mut h) = s.held.remove(&job.id) else { return };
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
                if let Some(h) = s.held.get_mut(&job.id) {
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
