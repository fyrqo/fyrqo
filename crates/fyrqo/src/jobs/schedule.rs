//! The schedules of the jobs: when each is due, and its runs, which all instances together queue once.

use std::sync::Arc;

use super::{Jobs, RunResult, cron, in_time, runner};
use crate::defaults as d;
use crate::spec::JobRecord;
use crate::{Platform, Result};

/// A scheduled job: its expression and its zone's offsets.
pub(super) struct Schedule {
    pub(super) name: String,
    pub(super) cron: cron::Cron,
    pub(super) zone: Option<Vec<Vec<f64>>>,
}

impl Schedule {
    pub(super) fn next(&self, after: i64) -> Option<i64> {
        match &self.zone {
            Some(table) => cron::next_run(&self.cron, after, &cron::offset_in(table)),
            None => cron::next_run(&self.cron, after, &cron::utc),
        }
    }

    /// The latest tick up to `at`, if there was one in the last year.
    pub(super) fn last(&self, at: i64) -> Option<i64> {
        const HOUR: i64 = 3_600_000;
        // Near ones first: a schedule for each minute has half a million in a year.
        [1, 24, 32 * 24, 366 * 24].into_iter().find_map(|hours| {
            let due = self.next(at - hours * HOUR).filter(|due| *due <= at)?;
            Some(self.latest(due, at))
        })
    }

    /// The latest tick from `due` on that is not past `at`: ticks missed while the process was away run once.
    pub(super) fn latest(&self, due: i64, at: i64) -> i64 {
        let mut last = due;
        while let Some(k) = self.next(last).filter(|k| *k <= at) {
            last = k;
        }
        last
    }
}

/// What the runner knows of a tick.
#[derive(Clone, Copy)]
pub(super) struct TickNotes {
    /// Tells the locks of this runner from those of other instances (ms added to their time).
    pub(super) mark: u16,
    /// The queue has failed at this schedule. A lock may be left of it, taken for a job that is not there.
    pub(super) again: bool,
    /// It was due before the runner started.
    pub(super) missed: bool,
}

impl Jobs {
    /// Queues the run of a schedule for its `tick` (ms), unless another instance did. One is left out while the last one
    /// waits or runs, unless the job says `overlap`. True when this call queued it.
    #[allow(clippy::cast_precision_loss)]
    pub(super) async fn enqueue_tick(
        &self,
        platform: &Arc<dyn Platform>,
        schedule: &Schedule,
        tick: i64,
        now: f64,
        notes: Option<TickNotes>,
    ) -> Result<bool> {
        let name = &schedule.name;
        let overlap = self.specs.get(name).and_then(|spec| spec.overlap).unwrap_or(d::JOB_OVERLAP);
        let next = schedule.next(tick).unwrap_or(tick);
        let until = next as f64 + d::JOBS_LOCK_TTL as f64 + notes.map_or(0.0, |notes| f64::from(notes.mark));
        let key = format!("{name}@{tick}");
        let missed = notes.is_some_and(|notes| notes.missed);
        if notes.is_some_and(|notes| notes.again) {
            in_time(platform, self.queue.unlock(&key, until)).await?;
        }
        if !self.lock(platform, &key, now, until).await? {
            return Ok(false);
        }
        if notes.is_some() {
            // Whoever comes first with a schedule gets this lock: it is new, or has changed, and has missed nothing yet.
            let spec = self.specs.get(name);
            let expression = spec.and_then(|spec| spec.schedule.as_deref()).unwrap_or_default();
            let zone = spec.and_then(|spec| spec.timezone.as_deref()).unwrap_or("UTC");
            let seen = format!("{name}@{expression} {zone}");
            let is_new = self.lock(platform, &seen, now, now + d::JOBS_SCHEDULE_TTL as f64).await?;
            if missed && is_new {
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
        if missed {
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
            match self.enqueue_tick(platform, s, s.latest(due, minute), time, None).await {
                Ok(new) => queued += usize::from(new),
                Err(e) => runner::note(&mut failed, &e),
            }
        }
        if failed.is_empty() { Ok(queued) } else { Err(crate::other(failed.join("\n"))) }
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
            self.enqueue_tick(platform, s, s.latest(due, at), now, None).await?;
        }
        Ok(self.drain(platform).await)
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
