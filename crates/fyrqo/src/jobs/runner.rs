//! The runner of a long-lived server: it polls the queue, keeps each job's concurrency, queues the schedules' ticks
//! (once across instances), and stops gracefully. One future, which the host spawns: the runs are its own, so it
//! needs no executor of the crate's choosing.

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use futures_util::StreamExt;
use futures_util::future::{Either, select};
use futures_util::stream::FuturesUnordered;

use super::{Jobs, QUEUE_ONLY, RUNNER};
use crate::spec::JobRecord;
use crate::{BoxFuture, Platform};

/// Stops a runner.
#[derive(Clone)]
pub struct Runner {
    jobs: Arc<Jobs>,
    stopping: Arc<AtomicBool>,
    grace: Arc<AtomicU64>,
}

impl Runner {
    /// Stops taking jobs; running ones get `grace` ms to finish, then go back to the queue. The runner's future
    /// ends once that is done.
    pub fn stop(&self, grace: u64) {
        self.grace.store(grace, Ordering::Release);
        self.stopping.store(true, Ordering::Release);
        self.jobs.wake();
    }
}

/// A runner for `jobs` on `platform`, polling every `poll` ms: its handle, and the future that runs it.
pub fn runner(jobs: Arc<Jobs>, platform: Arc<dyn Platform>, poll: u64) -> (Runner, BoxFuture<'static, ()>) {
    let handle =
        Runner { jobs: jobs.clone(), stopping: Arc::new(AtomicBool::new(false)), grace: Arc::new(AtomicU64::new(0)) };
    let state = handle.clone();
    if jobs.mode.load(Ordering::Acquire) != QUEUE_ONLY {
        // From now on: a job sent before the host gives the future its first turn is the runner's too.
        jobs.mode.store(RUNNER, Ordering::Release);
    }
    (handle, Box::pin(run(jobs, platform, poll, state)))
}

#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
async fn run(jobs: Arc<Jobs>, platform: Arc<dyn Platform>, poll: u64, state: Runner) {
    if jobs.mode.load(Ordering::Acquire) == QUEUE_ONLY {
        return;
    }
    let started = platform.now_ms() as i64;
    let mut next: Vec<Option<i64>> = jobs.schedules.iter().map(|s| s.next(started)).collect();
    let mut running = FuturesUnordered::new();
    let mut held: HashMap<String, JobRecord> = HashMap::new();
    let mut busy: HashMap<String, u32> = HashMap::new();
    // What failed in the last cycle, if anything: said once until it changes (a database that is down fails every poll).
    let mut failing: Option<Vec<String>> = None;
    while !state.stopping.load(Ordering::Acquire) {
        // A send from now on wakes the runner, also one that comes while it looks for jobs.
        let (tx, rx) = futures_channel::oneshot::channel();
        if let Ok(mut w) = jobs.waker.lock() {
            *w = Some(tx);
        }
        let now = platform.now_ms().floor();
        let look = async {
            let mut failed = Vec::new();
            cycle(&jobs, now, &mut next, &mut failed).await;
            (claim(&jobs, now, &busy, &mut failed).await, failed)
        };
        let ((claimed, failed), ended) = driving(&mut running, look).await;
        for (name, id) in &ended {
            done(&mut busy, &mut held, name, id);
        }
        for job in claimed {
            *busy.entry(job.name.clone()).or_default() += 1;
            held.insert(job.id.clone(), job.clone());
            let (jobs, platform) = (jobs.clone(), platform.clone());
            running.push(async move {
                let (name, id) = (job.name.clone(), job.id.clone());
                jobs.run(job, &platform).await;
                (name, id)
            });
        }
        let failed = (!failed.is_empty()).then_some(failed);
        if failed != failing {
            for message in failed.iter().flatten() {
                eprintln!("[fyrqo] jobs: the queue failed: {message}");
            }
        }
        failing = failed;
        if !ended.is_empty() {
            // There is room again.
            continue;
        }
        let mut wait = poll as i64;
        for t in next.iter().flatten().filter(|_| failing.is_none()) {
            wait = wait.min(t - now as i64);
        }
        let idle = select(rx, platform.sleep(u64::try_from(wait.max(0)).unwrap_or(0)));
        if running.is_empty() {
            idle.await;
            continue;
        }
        if let Either::Left((Some((name, id)), _)) = select(running.next(), idle).await {
            done(&mut busy, &mut held, &name, &id);
        }
    }
    // Stopping: the runs get the grace period, then what is still running goes back to the queue (another worker
    // runs it; it may run twice, as at least once allows).
    {
        let grace = platform.sleep(state.grace.load(Ordering::Acquire));
        let finish = async {
            while let Some((name, id)) = running.next().await {
                done(&mut busy, &mut held, &name, &id);
            }
        };
        futures_util::pin_mut!(finish);
        let _ = select(finish, grace).await;
    }
    // Cut off first: they may hold what the queue needs (a transaction in the jobs' database).
    drop(running);
    let left: Vec<JobRecord> = held.into_values().collect();
    if !left.is_empty()
        && let Err(e) = jobs.queue.release(&left).await
    {
        eprintln!("[fyrqo] jobs: giving back {} running jobs failed: {e}", left.len());
    }
    jobs.mode.store(super::BACKGROUND, Ordering::Release);
}

/// What `look` answers, and the jobs that ended meanwhile. The running jobs go on while it waits: one of them may have
/// what it waits for (its place in line for the database, or a transaction).
async fn driving<T>(
    running: &mut FuturesUnordered<impl Future<Output = (String, String)>>,
    look: impl Future<Output = T>,
) -> (T, Vec<(String, String)>) {
    futures_util::pin_mut!(look);
    let mut ended = Vec::new();
    while !running.is_empty() {
        match select(&mut look, running.next()).await {
            Either::Left((out, _)) => return (out, ended),
            Either::Right((job, _)) => ended.extend(job),
        }
    }
    (look.await, ended)
}

fn done(busy: &mut HashMap<String, u32>, held: &mut HashMap<String, JobRecord>, name: &str, id: &str) {
    if let Some(n) = busy.get_mut(name) {
        *n = n.saturating_sub(1);
    }
    held.remove(id);
}

/// Adds what failed to what is said of it, each text once.
pub(super) fn note(failed: &mut Vec<String>, e: &crate::Error) {
    let text = e.to_string();
    if !failed.contains(&text) {
        failed.push(text);
    }
}

/// Queues the ticks due by `now`: ticks missed while the process was away run once (the latest). One that fails stays
/// due, and keeps none of the others waiting.
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
async fn cycle(jobs: &Jobs, now: f64, next: &mut [Option<i64>], failed: &mut Vec<String>) {
    let at = now as i64;
    for (s, slot) in jobs.schedules.iter().zip(next.iter_mut()) {
        let Some(due) = *slot else { continue };
        if due > at {
            continue;
        }
        match jobs.enqueue_tick(&s.name, s.latest(due, at), now).await {
            Ok(_) => *slot = s.next(at),
            Err(e) => note(failed, &e),
        }
    }
}

/// Claims what each job has room for. A queue that fails for one job keeps none of the others waiting.
async fn claim(jobs: &Jobs, now: f64, busy: &HashMap<String, u32>, failed: &mut Vec<String>) -> Vec<JobRecord> {
    let mut out = Vec::new();
    for (name, spec) in &jobs.specs {
        let free = spec.concurrency.saturating_sub(busy.get(name).copied().unwrap_or(0));
        if free == 0 {
            continue;
        }
        let limit = usize::try_from(free).unwrap_or(usize::MAX);
        match jobs.queue.claim(name, limit, now, jobs.lease_until(name, now)).await {
            Ok(list) => out.extend(list),
            Err(e) => note(failed, &e),
        }
    }
    out
}
