//! How a run has ended, and its note in the queue.

use std::collections::HashMap;
use std::sync::Arc;

use super::{Jobs, Outcome, RunResult, in_time};
use crate::defaults as d;
use crate::spec::JobRecord;
use crate::{Ctx, Platform, Result};

/// A run that has ended.
pub(super) struct Ended {
    pub(super) job: JobRecord,
    pub(super) ctx: Arc<Ctx>,
    pub(super) error: Option<String>,
    /// When it runs again.
    pub(super) run_at: Option<f64>,
    pub(super) at: f64,
    pub(super) took: f64,
}

impl Jobs {
    /// Notes in the queue what a run did. When that fails it is tried again while the job is held: a job that has ended
    /// would run a second time, or be a dead letter, because its database was away for a moment.
    pub(super) async fn noted(&self, ended: &Arc<Ended>, platform: &Arc<dyn Platform>, held: f64) {
        let Ended { job, .. } = &**ended;
        if let Ok(mut unnoted) = self.unnoted.lock() {
            unnoted.insert(job.id.clone(), ended.clone());
        }
        let mut pause = d::JOBS_NOTE_PAUSE;
        while let Err(e) = self.note(ended, platform).await {
            #[allow(clippy::cast_precision_loss)]
            if platform.now_ms() + pause as f64 > held {
                eprintln!("[fyrqo] job {}: the queue failed: {e}", job.name);
                break;
            }
            platform.sleep(pause).await;
            pause = pause.saturating_mul(4);
        }
        if let Ok(mut unnoted) = self.unnoted.lock() {
            unnoted.remove(&job.id);
        }
    }

    async fn note(&self, Ended { job, error, run_at, at, .. }: &Ended, platform: &Arc<dyn Platform>) -> Result<()> {
        let noting = match error {
            None => self.queue.complete(&job.id),
            Some(error) => self.queue.fail(job, error, *run_at, *at),
        };
        in_time(platform, noting).await
    }

    /// Tells the log how a run has ended, and `handleError` of a dead letter.
    pub(super) fn told(&self, Ended { job, ctx, error, run_at, took, .. }: &Ended) -> RunResult {
        let (event, outcome) = match (error, run_at) {
            (None, _) => ("done", Outcome::Done),
            (Some(_), Some(_)) => ("retry", Outcome::Retry),
            (Some(_), None) => ("failed", Outcome::Failed),
        };
        if let Some(ran) = self.ran.get() {
            ran(&job.name, event, *took);
        }
        self.log(event, job, Some(*took), error.as_deref());
        if let (Some(error), None) = (error, run_at) {
            self.report(error, ctx);
        }
        RunResult { id: job.id.clone(), name: job.name.clone(), attempt: job.attempts, outcome, error: error.clone() }
    }

    /// The runs whose note the runner has cut off, by their job's id.
    pub(super) fn cut_notes(&self) -> HashMap<String, Arc<Ended>> {
        self.unnoted.lock().map(|mut unnoted| std::mem::take(&mut *unnoted)).unwrap_or_default()
    }

    /// Notes in the queue for the last time how these runs have ended.
    pub(super) async fn note_all(&self, ended: &HashMap<String, Arc<Ended>>, platform: &Arc<dyn Platform>) {
        let notes = ended.values().map(|ended| async move {
            match self.note(ended, platform).await {
                Ok(()) => _ = self.told(ended),
                Err(e) => eprintln!("[fyrqo] job {}: the queue failed: {e}", ended.job.name),
            }
        });
        futures_util::future::join_all(notes).await;
    }
}
