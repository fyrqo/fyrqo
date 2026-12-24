//! The background jobs in the metrics (RFC 0045): the same lines as `packages/fyrqo/test/serve/job-metrics.test.ts`.

use fyrqo::jobs::{self, JobQueue, MemoryQueue, QueueCount};
use fyrqo::platform::TestPlatform;
use fyrqo::spec::{JobRecord, JobsManifest};
use fyrqo::{App, Body, BoxFuture, Platform, Result, Value};
use fyrqo_server::jobs::Jobs as Running;
use fyrqo_server::spec::JobsMode;
use fyrqo_server::{ServeOptions, Server};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

fn manifest() -> JobsManifest {
    let spec = |attempts: u64| {
        serde_json::json!({
            "attempts": attempts, "backoff": "fixed", "minDelay": 1, "maxDelay": 1, "timeout": 60_000, "concurrency": 1
        })
    };
    serde_json::from_value(serde_json::json!({ "jobs": { "mail": spec(1), "report": spec(2) } })).unwrap()
}

fn server(queue: Arc<dyn JobQueue>) -> Arc<Server> {
    let app = App::builder()
        .job("mail", jobs::job_fn(|_, _| async { Ok(Value::Undefined) }))
        .job("report", jobs::job_fn(|_, _| async { Err(fyrqo::other("down")) }))
        .jobs_manifest(manifest())
        .job_queue(queue)
        .options(serde_json::from_value(serde_json::json!({ "jobs": { "poll": 5 } })).unwrap())
        .build()
        .unwrap();
    Arc::new(Server::new(Arc::new(app), ServeOptions::from_json(r#"{ "metrics": true }"#).unwrap()))
}

async fn send(s: &Server, name: &str, delay: f64) {
    let options = Value::object([("delay", Value::Number(delay))]);
    s.app_jobs().unwrap().send(&s.platform(), None, name, &Value::Undefined, &options).await.unwrap();
}

async fn lines(s: &Server) -> Vec<String> {
    let request = http::Request::get("/_fyrqo/metrics").header("host", "x").body(Body::Empty).unwrap();
    let body = s.fetch(request, None).await.into_body().bytes(None).await.unwrap();
    let text = String::from_utf8_lossy(&body).into_owned();
    text.lines().filter(|line| line.starts_with("fyrqo_job")).map(str::to_string).collect()
}

/// The lines, once `line` is one of them.
async fn until(s: &Server, line: &str) -> Vec<String> {
    for _ in 0..400 {
        let all = lines(s).await;
        if all.iter().any(|l| l == line) {
            return all;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("no {line} in {:#?}", lines(s).await);
}

fn has(all: &[String], line: &str) {
    assert!(all.iter().any(|l| l == line), "no {line} in {all:#?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_jobs_of_a_server_their_runs_from_zero_how_long_they_took_and_what_waits() {
    let queues: [Arc<dyn JobQueue>; 2] = [
        Arc::new(MemoryQueue::new(10, 10)),
        Arc::new(jobs::DatabaseQueue::new(Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap()))),
    ];
    for queue in queues {
        let s = server(queue);
        // Not before the app has started: its queue may not be there yet.
        assert_eq!(lines(&s).await[0], r#"fyrqo_job_runs_total{job="mail",result="done"} 0"#);
        let running = Running::default();
        running.start(&s, JobsMode::On);
        assert_eq!(
            until(&s, "fyrqo_jobs_waiting 0").await,
            [
                "fyrqo_jobs_waiting 0",
                "fyrqo_jobs_dead 0",
                r#"fyrqo_job_runs_total{job="mail",result="done"} 0"#,
                r#"fyrqo_job_runs_total{job="mail",result="failed"} 0"#,
                r#"fyrqo_job_runs_total{job="mail",result="retry"} 0"#,
                r#"fyrqo_job_runs_total{job="report",result="done"} 0"#,
                r#"fyrqo_job_runs_total{job="report",result="failed"} 0"#,
                r#"fyrqo_job_runs_total{job="report",result="retry"} 0"#,
            ]
        );
        let before = TestPlatform::default().now_ms() / 1000.0;
        for (name, delay) in [("mail", 0.0), ("mail", 0.0), ("mail", 60_000.0), ("report", 0.0)] {
            send(&s, name, delay).await;
        }
        until(&s, r#"fyrqo_job_runs_total{job="mail",result="done"} 2"#).await;
        let all = until(&s, "fyrqo_jobs_dead 1").await;
        for line in [
            r#"fyrqo_job_runs_total{job="report",result="retry"} 1"#,
            r#"fyrqo_job_runs_total{job="report",result="failed"} 1"#,
            // The one that is due in a minute does not wait for anybody.
            "fyrqo_jobs_waiting 0",
            r#"fyrqo_job_duration_seconds_bucket{job="mail",le="1800"} 2"#,
            r#"fyrqo_job_duration_seconds_bucket{job="report",le="+Inf"} 2"#,
            r#"fyrqo_job_duration_seconds_count{job="report"} 2"#,
        ] {
            has(&all, line);
        }
        let last: Vec<_> = all.iter().filter(|l| l.starts_with("fyrqo_job_last_success")).collect();
        assert_eq!(last.len(), 1);
        let at: f64 =
            last[0].strip_prefix(r#"fyrqo_job_last_success_timestamp_seconds{job="mail"} "#).unwrap().parse().unwrap();
        assert!(at > before - 1.0 && at < before + 60.0, "{at}");
        running.stop(Duration::ZERO).await;
        // The database may be closed from now on.
        s.drain();
        assert_eq!(lines(&s).await[0], r#"fyrqo_job_runs_total{job="mail",result="done"} 2"#);
    }
}

#[tokio::test]
async fn a_queue_counts_what_is_due_or_runs_and_its_dead_letters_of_this_app_alone() {
    let queues: [Arc<dyn JobQueue>; 2] = [
        Arc::new(MemoryQueue::new(10, 10)),
        Arc::new(jobs::DatabaseQueue::new(Arc::new(fyrqo_server::sqlite::Sqlite::open(":memory:").unwrap()))),
    ];
    for queue in queues {
        let shared = JobsManifest {
            names: [("mail".to_string(), "web/mail".to_string())].into(),
            others: vec!["billing/mail".into()],
            ..Default::default()
        };
        let web = jobs::renamed(queue.clone(), &shared);
        assert_eq!(web.counts(10.0).await.unwrap(), Some(vec![]));
        for (name, id, run_at) in [
            ("web/mail", "dead", 1.0),
            ("web/mail", "runs", 2.0),
            ("web/mail", "due", 10.0),
            ("web/mail", "later", 11.0),
            ("billing/mail", "other", 1.0),
        ] {
            let job = JobRecord { id: id.into(), name: name.into(), run_at, ..Default::default() };
            queue.push(job).await.unwrap();
        }
        let taken = web.claim("mail", 2, 5.0, 99.0).await.unwrap();
        let dead = taken.iter().find(|job| job.id == "dead").unwrap();
        web.fail(dead, "down", None, 6.0).await.unwrap();
        let mail = QueueCount { name: "mail".into(), waiting: 2, dead: 1 };
        assert_eq!(web.counts(10.0).await.unwrap(), Some(vec![mail]));
    }
}

/// A queue in memory whose `counts` is the test's.
struct Counted {
    queue: MemoryQueue,
    asked: AtomicUsize,
    hangs: AtomicBool,
}

impl JobQueue for Counted {
    fn push(&self, job: JobRecord) -> BoxFuture<'_, Result<String>> {
        self.queue.push(job)
    }
    fn claim<'a>(&'a self, name: &'a str, limit: usize, now: f64, until: f64) -> BoxFuture<'a, Result<Vec<JobRecord>>> {
        self.queue.claim(name, limit, now, until)
    }
    fn complete<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<()>> {
        self.queue.complete(id)
    }
    fn fail<'a>(&'a self, job: &'a JobRecord, e: &'a str, at: Option<f64>, now: f64) -> BoxFuture<'a, Result<()>> {
        self.queue.fail(job, e, at, now)
    }
    fn release<'a>(&'a self, jobs: &'a [JobRecord]) -> BoxFuture<'a, Result<()>> {
        self.queue.release(jobs)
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
    fn counts(&self, _now: f64) -> BoxFuture<'_, Result<Option<Vec<QueueCount>>>> {
        self.asked.fetch_add(1, Ordering::SeqCst);
        Box::pin(async {
            if !self.hangs.load(Ordering::SeqCst) {
                return Err(fyrqo::other("connection reset"));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
            Ok(None)
        })
    }
}

#[tokio::test]
async fn a_queue_that_fails_or_cannot_count_leaves_the_two_numbers_out_and_is_asked_once_for_all() {
    let queue = Arc::new(Counted {
        queue: MemoryQueue::new(10, 10),
        asked: AtomicUsize::new(0),
        hangs: AtomicBool::new(false),
    });
    let s = server(queue.clone());
    let running = Running::default();
    running.start(&s, JobsMode::Off);
    let first = r#"fyrqo_job_runs_total{job="mail",result="done"} 0"#;
    assert_eq!(lines(&s).await[0], first);
    queue.hangs.store(true, Ordering::SeqCst);
    queue.asked.store(0, Ordering::SeqCst);
    for all in futures_util::future::join_all((0..20).map(|_| lines(&s))).await {
        assert_eq!(all[0], first);
    }
    assert_eq!(queue.asked.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn an_app_without_jobs_has_none_of_it() {
    let app = App::builder().build().unwrap();
    let s = Server::new(Arc::new(app), ServeOptions::from_json(r#"{ "metrics": true }"#).unwrap());
    assert_eq!(lines(&s).await, Vec::<String>::new());
}
