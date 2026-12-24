//! The background jobs in `server.metrics` and `server.telemetry` (RFC 0045): how many wait, how many are dead letters,
//! and each run by its job and result. The labels are the names of the build's jobs, so memory stays flat.
//! `fyrqo/serve` writes the same text.

use super::check::Check;
use crate::otlp::attributes;
use fyrqo::Platform;
use fyrqo::defaults as d;
use fyrqo::jobs::Jobs;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

const RESULTS: [&str; 3] = ["done", "failed", "retry"];

/// The runs of one job.
#[derive(Clone, Default)]
struct Runs {
    /// How many ended with each of [`RESULTS`].
    results: [u64; RESULTS.len()],
    /// Runs at or under each bucket (cumulative, as Prometheus counts them).
    cumulative: Vec<u64>,
    sum: f64,
    total: u64,
    /// When one last succeeded, in Unix seconds.
    succeeded: Option<f64>,
}

impl Runs {
    fn results(&self) -> impl Iterator<Item = (&'static str, u64)> {
        RESULTS.into_iter().zip(self.results)
    }
}

/// What a server has counted of its jobs so far.
#[derive(Clone)]
pub struct JobsSnapshot {
    /// By the name of the job.
    runs: BTreeMap<String, Runs>,
    /// How many jobs wait, and how many are dead letters; `None` while the queue does not say.
    length: Option<(u64, u64)>,
}

pub(crate) struct JobMetrics {
    jobs: Arc<Jobs>,
    runs: Arc<Mutex<BTreeMap<String, Runs>>>,
    length: Check<Option<(u64, u64)>>,
    /// The app has started, so its queue may be asked.
    started: AtomicBool,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64())
}

impl JobMetrics {
    /// Counts the runs of `jobs` from now on.
    pub(crate) fn new(jobs: Arc<Jobs>, log: impl Fn(&str, &str) + Send + Sync + 'static) -> JobMetrics {
        // From zero, so that the first failure of a job is an increase.
        let names: BTreeMap<String, Runs> = jobs.specs().keys().map(|name| (name.clone(), Runs::default())).collect();
        let runs = Arc::new(Mutex::new(names));
        let counted = runs.clone();
        jobs.on_run(Arc::new(move |name, result, ms| {
            let mut runs = lock(&counted);
            // A name that the build does not have is ''.
            let name = if runs.contains_key(name) { name } else { "" };
            let job = runs.entry(name.to_string()).or_default();
            let seconds = ms / 1000.0;
            job.cumulative.resize(d::JOBS_METRICS_BUCKETS.len(), 0);
            for (n, le) in job.cumulative.iter_mut().zip(d::JOBS_METRICS_BUCKETS) {
                *n += u64::from(seconds <= *le);
            }
            if let Some(i) = RESULTS.iter().position(|r| *r == result) {
                job.results[i] += 1;
            }
            job.sum += seconds;
            job.total += 1;
            if result == "done" {
                job.succeeded = Some(now());
            }
        }));
        let length = Check::new(Duration::from_millis(d::JOBS_COUNT_TIMEOUT), move |failed| {
            if let Some(why) = failed {
                log("the queue did not count its jobs", why);
            }
        });
        JobMetrics { jobs, runs, length, started: AtomicBool::new(false) }
    }

    pub(crate) fn start(&self) {
        self.started.store(true, Ordering::SeqCst);
    }

    /// The app's database may be closed from now on.
    pub(crate) fn end(&self) {
        self.length.end();
    }

    /// The runs, and how long the queue is.
    pub(crate) async fn snapshot(&self, platform: impl FnOnce() -> Arc<dyn Platform>) -> JobsSnapshot {
        let length = if self.started.load(Ordering::SeqCst) {
            let ask = || {
                let (jobs, platform) = (self.jobs.clone(), platform());
                let now = platform.now_ms();
                let asked = Box::pin(async move { jobs.counts(now).await.map_err(|e| e.to_string()) });
                fyrqo::platform::scope(platform, asked)
            };
            self.length.answer(ask).await.flatten()
        } else {
            None
        };
        JobsSnapshot { runs: lock(&self.runs).clone(), length }
    }
}

impl JobsSnapshot {
    /// Adds its lines to the Prometheus text.
    pub(crate) fn text(&self, out: &mut String, label: impl Fn(&str) -> String, js: impl Fn(f64) -> String) {
        let mut metric = |name: &str, kind: &str, help: &str, lines: Vec<String>| {
            if !lines.is_empty() {
                out.push_str(&format!("# HELP {name} {help}\n# TYPE {name} {kind}\n"));
                for line in lines {
                    out.push_str(&format!("{name}{line}\n"));
                }
            }
        };
        let gauge = |n: Option<u64>| n.map(|n| format!(" {n}")).into_iter().collect();
        let (waiting, dead) = (self.length.map(|(waiting, _)| waiting), self.length.map(|(_, dead)| dead));
        metric("fyrqo_jobs_waiting", "gauge", "Jobs that are due and have not ended.", gauge(waiting));
        metric("fyrqo_jobs_dead", "gauge", "Dead letters in the queue.", gauge(dead));
        let runs = self.runs.iter().flat_map(|(job, runs)| {
            let job = label(job);
            runs.results().map(move |(result, n)| format!("{{job=\"{job}\",result=\"{result}\"}} {n}"))
        });
        metric("fyrqo_job_runs_total", "counter", "Runs of jobs that ended, by job and result.", runs.collect());
        let durations = self.runs.iter().filter(|(_, runs)| runs.total > 0).flat_map(|(job, runs)| {
            let job = label(job);
            let buckets = d::JOBS_METRICS_BUCKETS.iter().zip(&runs.cumulative);
            let mut lines: Vec<String> =
                buckets.map(|(le, n)| format!("_bucket{{job=\"{job}\",le=\"{}\"}} {n}", js(*le))).collect();
            lines.push(format!("_bucket{{job=\"{job}\",le=\"+Inf\"}} {}", runs.total));
            lines.push(format!("_sum{{job=\"{job}\"}} {}", js((runs.sum * 1e6).round() / 1e6)));
            lines.push(format!("_count{{job=\"{job}\"}} {}", runs.total));
            lines
        });
        metric("fyrqo_job_duration_seconds", "histogram", "Time a run of a job took.", durations.collect());
        let succeeded = self.runs.iter().filter_map(|(job, runs)| {
            let at = js((runs.succeeded? * 1e3).round() / 1e3);
            Some(format!("{{job=\"{}\"}} {at}", label(job)))
        });
        let help = "When a run of a job last succeeded, in Unix time.";
        metric("fyrqo_job_last_success_timestamp_seconds", "gauge", help, succeeded.collect());
    }

    /// The metrics of the jobs as OTLP JSON, beside those of the requests.
    pub(crate) fn points(&self, start: &str, now: &str) -> Vec<Value> {
        let mut all = Vec::new();
        if let Some((waiting, dead)) = self.length {
            for (name, description, n) in [
                ("fyrqo.jobs.waiting", "Jobs that are due and have not ended.", waiting),
                ("fyrqo.jobs.dead", "Dead letters in the queue.", dead),
            ] {
                all.push(json!({ "name": name, "description": description, "unit": "{job}",
                    "gauge": { "dataPoints": [{ "timeUnixNano": now, "asInt": n.to_string() }] } }));
            }
        }
        let (mut runs, mut durations, mut succeeded) = (Vec::new(), Vec::new(), Vec::new());
        for (job, counted) in &self.runs {
            for (result, n) in counted.results() {
                runs.push(json!({ "startTimeUnixNano": start, "timeUnixNano": now, "asInt": n.to_string(),
                    "attributes": attributes(&[("job", json!(job)), ("result", json!(result))]) }));
            }
            let of = attributes(&[("job", json!(job))]);
            if counted.total > 0 {
                // OTLP counts each range on its own.
                let upto = counted.cumulative.iter().copied().chain([counted.total]);
                let before = std::iter::once(0).chain(counted.cumulative.iter().copied());
                let per: Vec<String> = upto.zip(before).map(|(n, before)| (n - before).to_string()).collect();
                durations.push(json!({ "startTimeUnixNano": start, "timeUnixNano": now, "count": counted.total.to_string(),
                    "sum": counted.sum, "bucketCounts": per, "explicitBounds": d::JOBS_METRICS_BUCKETS, "attributes": of }));
            }
            if let Some(at) = counted.succeeded {
                succeeded.push(json!({ "timeUnixNano": now, "asDouble": at, "attributes": of }));
            }
        }
        all.extend([
            json!({ "name": "fyrqo.job.runs", "description": "Runs of jobs that ended, by job and result.", "unit": "{run}",
                "sum": { "aggregationTemporality": 2, "isMonotonic": true, "dataPoints": runs } }),
            json!({ "name": "fyrqo.job.duration", "description": "Time a run of a job took.", "unit": "s",
                "histogram": { "aggregationTemporality": 2, "dataPoints": durations } }),
            json!({ "name": "fyrqo.job.last_success", "description": "When a run of a job last succeeded, in Unix time.",
                "unit": "s", "gauge": { "dataPoints": succeeded } }),
        ]);
        all
    }
}
