//! Jobs on the Rust runtime: the parity fixture the TS tests read too (`packages/fyrqo/test/jobs/cron.test.ts`):
//! next runs in time zones, backoff, the database driver's SQL; then the memory queue's contract and a run's
//! retries, dead letter and `handleError` report.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use futures_executor::block_on;
use fyrqo::jobs::{self, JobQueue, Jobs, MemoryQueue, Outcome, cron};
use fyrqo::spec::{Backoff, JobRecord, JobSpec, JobsManifest};
use fyrqo::{Platform, TestPlatform, Value};

fn fixture() -> serde_json::Value {
    serde_json::from_str(include_str!("fixtures/jobs.json")).unwrap()
}

fn ms(iso: &str) -> i64 {
    // `2026-03-01T10:00:30Z` or with `.000Z`.
    let (date, time) = iso.trim_end_matches('Z').split_once('T').unwrap();
    let d: Vec<i64> = date.split('-').map(|x| x.parse().unwrap()).collect();
    let t: Vec<f64> = time.split(':').map(|x| x.parse().unwrap()).collect();
    let secs = t[2].floor() as i64;
    fyrqo::js::utc(d[0], d[1], d[2], t[0] as i64, t[1] as i64, secs, 0) as i64
}

#[test]
fn next_runs_match_the_fixture() {
    let f = fixture();
    for case in f["cron"].as_array().unwrap() {
        let expression = case["expression"].as_str().unwrap();
        let parsed = cron::parse(expression).unwrap();
        let after = ms(case["after"].as_str().unwrap());
        let next = match case["zone"].as_str() {
            Some(zone) => {
                let table: Vec<Vec<f64>> = serde_json::from_value(f["zones"][zone].clone()).unwrap();
                cron::next_run(&parsed, after, &cron::offset_in(&table))
            }
            None => cron::next_run(&parsed, after, &cron::utc),
        };
        let want = case["next"].as_str().map(ms);
        assert_eq!(next, want, "{expression} after {}", case["after"]);
    }
    for bad in f["invalid"].as_array().unwrap() {
        assert!(cron::parse(bad.as_str().unwrap()).is_err(), "{bad} is refused");
    }
}

fn spec(backoff: Backoff, min: u64, max: u64) -> JobSpec {
    JobSpec {
        payload: None,
        attempts: 2,
        backoff,
        min_delay: min,
        max_delay: max,
        timeout: 60_000,
        concurrency: 1,
        schedule: None,
        timezone: None,
        overlap: None,
    }
}

#[test]
fn backoff_and_sql_match_the_fixture() {
    let f = fixture();
    for case in f["backoff"].as_array().unwrap() {
        let backoff: Backoff = serde_json::from_value(case["backoff"].clone()).unwrap();
        let s = spec(backoff, case["minDelay"].as_u64().unwrap(), case["maxDelay"].as_u64().unwrap());
        assert_eq!(
            jobs::backoff_delay(&s, case["failures"].as_u64().unwrap()),
            case["delay"].as_u64().unwrap(),
            "{case}"
        );
    }
    let sql = f["sql"].as_object().unwrap();
    assert_eq!(sql.len(), jobs::database::SQL.len());
    for (name, text) in jobs::database::SQL {
        assert_eq!(sql[*name].as_str(), Some(*text), "statement {name}");
    }
}

fn record(name: &str, key: Option<&str>) -> JobRecord {
    JobRecord {
        id: format!("{name}-{}", key.unwrap_or("x")),
        name: name.into(),
        run_at: 1000.0,
        created_at: 1000.0,
        key: key.map(str::to_string),
        ..JobRecord::default()
    }
}

#[test]
fn memory_queue_contract() {
    block_on(async {
        let q = MemoryQueue::new(10, 10);
        let a = record("mail", Some("k"));
        assert_eq!(q.push(a.clone()).await.unwrap(), a.id);
        let mut b = record("mail", Some("k"));
        b.id = "other".into();
        assert_eq!(q.push(b).await.unwrap(), a.id, "a key holds one job");
        let mut other = record("notify", Some("k"));
        other.id = "notify".into();
        assert_eq!(q.push(other).await.unwrap(), "notify");
        let claimed = q.claim("mail", 5, 2000.0, 9000.0).await.unwrap();
        assert_eq!(claimed.len(), 1);
        assert_eq!(claimed[0].attempts, 1);
        assert!(q.claim("mail", 5, 3000.0, 9000.0).await.unwrap().is_empty(), "held until its lease ends");
        q.fail(&claimed[0], "boom", None, 4000.0).await.unwrap();
        let dead = q.failed(10).await.unwrap();
        assert_eq!(dead[0].error.as_deref(), Some("boom"));
        assert_eq!(dead[0].failed_at, Some(4000.0));
        assert!(q.retry(&a.id, 5000.0).await.unwrap());
        assert!(!q.retry(&a.id, 5000.0).await.unwrap());
        assert_eq!(q.claim("mail", 5, 5000.0, 9000.0).await.unwrap()[0].attempts, 1);
        assert!(q.lock("daily@1", 1000.0, 5000.0).await.unwrap());
        assert!(!q.lock("daily@1", 2000.0, 6000.0).await.unwrap());
        assert!(q.lock("daily@1", 5001.0, 9000.0).await.unwrap());
    });
}

fn manifest(jobs: &[(&str, JobSpec)]) -> JobsManifest {
    JobsManifest { jobs: jobs.iter().map(|(n, s)| (n.to_string(), s.clone())).collect(), ..Default::default() }
}

#[test]
fn a_failing_job_is_retried_then_becomes_a_reported_dead_letter() {
    block_on(async {
        let runs = Arc::new(Mutex::new(Vec::<Value>::new()));
        let seen = runs.clone();
        let mut handlers = HashMap::new();
        handlers.insert(
            "flaky".to_string(),
            jobs::job_fn(move |ctx, payload| {
                let seen = seen.clone();
                async move {
                    seen.lock().unwrap().push(payload);
                    assert_eq!(ctx.job.as_ref().unwrap().name, "flaky");
                    Err(fyrqo::other("down"))
                }
            }),
        );
        let reports = Arc::new(Mutex::new(Vec::<Value>::new()));
        let told = reports.clone();
        let on_error = fyrqo::jobs::job_fn(move |ctx, input| {
            // The context of the job that failed: what the hook reads of it, and its stores, are that job's.
            assert_eq!(ctx.job.as_ref().unwrap().name, "flaky");
            assert_eq!(ctx.request_id(), "req-1");
            told.lock().unwrap().push(input);
            async { Ok(Value::Undefined) }
        });
        let mut s = spec(Backoff::Fixed, 0, 0);
        s.payload = Some(
            serde_json::json!({ "type": "object", "required": ["to"], "properties": { "to": { "type": "string" } } }),
        );
        let jobs = Arc::new(
            Jobs::new(manifest(&[("flaky", s)]), handlers, None, jobs::Stores::default(), None)
                .with_reporting(Some(on_error), false),
        );
        let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        let payload = Value::object([("to", Value::str("a@b.c"))]);
        let none = Value::Undefined;
        assert!(
            jobs.send(&platform, Some("req-1"), "flaky", &Value::object([("to", Value::Number(1.0))]), &none)
                .await
                .is_err()
        );
        assert!(jobs.send(&platform, None, "nope", &payload, &none).await.is_err());
        let id = jobs.send(&platform, Some("req-1"), "flaky", &payload, &none).await.unwrap();
        assert_eq!(jobs.drain(&platform).await.len(), 2);
        assert_eq!(runs.lock().unwrap().len(), 2);
        assert_eq!(runs.lock().unwrap()[0].get("to").to_js_string(), "a@b.c");
        let failed = jobs.failed(10).await.unwrap();
        assert_eq!(failed.items()[0].get("id").to_js_string(), id);
        assert_eq!(failed.items()[0].get("requestId").to_js_string(), "req-1");
        let reports = reports.lock().unwrap();
        assert_eq!(reports.len(), 1);
        assert_eq!(reports[0].get("where").to_js_string(), "job");
        assert_eq!(reports[0].get("job").get("attempt").to_number(), 2.0);
        assert_eq!(reports[0].get("ctx").get("requestId").to_js_string(), "req-1");
    });
}

/// A job that ends its server on each attempt, and one that this build does not have: nobody ran them here.
#[test]
fn a_dead_letter_without_a_run_is_reported_too() {
    block_on(async {
        let reports = Arc::new(Mutex::new(Vec::<Value>::new()));
        let told = reports.clone();
        let on_error = jobs::job_fn(move |ctx, input| {
            assert_eq!(ctx.request_id(), "req-1");
            told.lock().unwrap().push(input);
            async { Ok(Value::Undefined) }
        });
        let ran = |_, _| async { panic!("its attempts are spent") };
        let jobs = Arc::new(
            Jobs::new(
                manifest(&[("mail", spec(Backoff::Fixed, 0, 0))]),
                HashMap::from([("mail".to_string(), jobs::job_fn(ran))]),
                None,
                jobs::Stores::default(),
                None,
            )
            .with_reporting(Some(on_error), false),
        );
        let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        for (name, attempts, error) in [("mail", 3, "expired lease"), ("gone", 1, "no job named \"gone\"")] {
            let job = JobRecord { attempts, request_id: Some("req-1".into()), ..record(name, None) };
            assert_eq!(jobs.run(job, &platform).await.outcome, Outcome::Failed);
            let input = reports.lock().unwrap().pop().expect(name);
            assert!(input.get("error").to_js_string().contains(error), "{name}");
            assert_eq!(input.get("job").get("name").to_js_string(), name);
        }
    });
}

#[test]
fn a_panicking_job_cannot_stop_other_jobs_or_expose_its_panic_payload() {
    block_on(async {
        let mut handlers = HashMap::new();
        handlers.insert(
            "flaky".to_string(),
            jobs::job_fn(|ctx, _| {
                let attempt = ctx.job.as_ref().unwrap().attempt;
                assert_ne!(attempt, 1, "private detail before polling");
                async move {
                    assert_ne!(attempt, 2, "private detail while polling");
                    Ok(Value::Undefined)
                }
            }),
        );
        handlers.insert("next".to_string(), jobs::job_fn(|_, _| async { Ok(Value::Undefined) }));
        let s = spec(Backoff::Fixed, 0, 0);
        let jobs = Arc::new(Jobs::new(
            manifest(&[("flaky", s.clone()), ("next", s)]),
            handlers,
            None,
            jobs::Stores::default(),
            None,
        ));
        let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        for name in ["flaky", "next"] {
            jobs.send(&platform, None, name, &Value::Undefined, &Value::Undefined).await.unwrap();
        }
        let runs = jobs.drain(&platform).await;
        assert!(runs.iter().any(|r| r.name == "next" && r.outcome == Outcome::Done));
        let mut failed = runs.iter().filter(|r| r.name == "flaky");
        assert_eq!(failed.next().unwrap().outcome, Outcome::Retry);
        let last = failed.next().unwrap();
        assert_eq!(last.outcome, Outcome::Failed);
        assert_eq!(last.error.as_deref(), Some("Job handler panicked"));
    });
}

#[test]
fn a_schedule_ticks_once_across_instances() {
    block_on(async {
        let queue: Arc<dyn JobQueue> = Arc::new(MemoryQueue::new(10, 10));
        let mut s = spec(Backoff::Exponential, 10, 100);
        s.schedule = Some("0 2 * * *".into());
        let make = || {
            let mut handlers = HashMap::new();
            handlers.insert("daily".to_string(), jobs::job_fn(|_, _| async { Ok(Value::Undefined) }));
            Jobs::new(manifest(&[("daily", s.clone())]), handlers, None, jobs::Stores::default(), Some(queue.clone()))
        };
        let (a, b) = (make(), make());
        let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        let at = ms("2026-03-01T02:00:20Z") as f64;
        assert_eq!(a.tick(&platform, at).await.unwrap(), 1);
        assert_eq!(b.tick(&platform, at).await.unwrap(), 0);
        assert_eq!(a.tick(&platform, ms("2026-03-01T02:01:00Z") as f64).await.unwrap(), 0);
        let due = queue.claim("daily", 5, at, at + 1000.0).await.unwrap();
        assert_eq!(due.len(), 1);
        let jobs = Arc::new(a);
        assert_eq!(jobs.run(due[0].clone(), &platform).await.outcome, Outcome::Done);
    });
}

/// A job that is slower than its schedule: one run waits or goes on at a time, unless the job wants them all.
#[test]
fn a_schedule_leaves_out_a_run_while_the_last_one_has_not_ended() {
    block_on(async {
        for (overlap, queued) in [(None, [1, 0, 0, 0]), (Some(true), [1, 1, 1, 1])] {
            let queue: Arc<dyn JobQueue> = Arc::new(MemoryQueue::new(10, 10));
            let sync = JobSpec { schedule: Some("* * * * *".into()), overlap, ..spec(Backoff::Fixed, 0, 0) };
            let handlers = HashMap::from([("sync".to_string(), jobs::job_fn(|_, _| async { Ok(Value::Undefined) }))]);
            let jobs =
                Jobs::new(manifest(&[("sync", sync)]), handlers, None, jobs::Stores::default(), Some(queue.clone()));
            let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
            let at = |minute: i64| (ms("2026-03-01T02:00:01Z") + minute * 60_000) as f64;
            // It waits, runs, and waits for its second attempt.
            assert_eq!(jobs.tick(&platform, at(0)).await.unwrap(), queued[0]);
            assert_eq!(jobs.tick(&platform, at(1)).await.unwrap(), queued[1]);
            let run = queue.claim("sync", 1, at(1), at(9)).await.unwrap().remove(0);
            assert_eq!(jobs.tick(&platform, at(2)).await.unwrap(), queued[2]);
            queue.fail(&run, "down", Some(at(5)), at(2)).await.unwrap();
            assert_eq!(jobs.tick(&platform, at(3)).await.unwrap(), queued[3]);
            queue.complete(&run.id).await.unwrap();
            assert_eq!(jobs.tick(&platform, at(4)).await.unwrap(), 1, "it has ended");
        }
    });
}

/// A host calls once a minute, and each call reaches a new instance: nobody can tell a missed run from one made there.
#[test]
fn in_memory_only_the_minute_of_the_call_counts() {
    block_on(async {
        let mut s = spec(Backoff::Exponential, 10, 100);
        s.schedule = Some("0 2 * * *".into());
        let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        let mut runs = 0;
        for minute in -2..65 {
            let stores = jobs::Stores::default();
            let jobs = Jobs::new(manifest(&[("daily", s.clone())]), HashMap::new(), None, stores, None);
            let time = (ms("2026-03-01T02:00:03Z") + minute * 60_000) as f64;
            runs += jobs.tick(&platform, time).await.unwrap();
        }
        assert_eq!(runs, 1);
    });
}

/// Two apps on one queue, each with a job `mail` of its own: each has its own ticks, and takes what is its own.
#[test]
fn apps_with_one_queue_keep_jobs_of_the_same_name_apart() {
    block_on(async {
        let queue: Arc<dyn JobQueue> = Arc::new(MemoryQueue::new(10, 10));
        let ran = Arc::new(Mutex::new(Vec::new()));
        let app = |app: &'static str| {
            let ran = ran.clone();
            let mail = jobs::job_fn(move |ctx, _| {
                ran.lock().unwrap().push(format!("{app} {}", ctx.job.as_ref().unwrap().name));
                async { Err(fyrqo::other("down")) }
            });
            let mut s = spec(Backoff::Fixed, 0, 0);
            s.attempts = 1;
            s.schedule = Some("0 2 * * *".into());
            let names = [("mail".to_string(), format!("{app}/mail"))].into();
            let manifest = JobsManifest { names, ..manifest(&[("mail", s)]) };
            let handlers = HashMap::from([("mail".to_string(), mail)]);
            let jobs = Jobs::new(manifest, handlers, None, jobs::Stores::default(), Some(queue.clone()));
            jobs.queue_only();
            Arc::new(jobs)
        };
        let (web, billing) = (app("web"), app("billing"));
        let at = ms("2026-03-01T02:00:20Z") as f64;
        let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        assert_eq!(web.tick(&platform, at).await.unwrap(), 1);
        assert_eq!(billing.tick(&platform, at).await.unwrap(), 1);
        billing.send(&platform, None, "mail", &Value::Undefined, &Value::Undefined).await.unwrap();
        assert_eq!(web.drain(&platform).await.len(), 1);
        assert_eq!(billing.drain(&platform).await.len(), 2);
        assert_eq!(*ran.lock().unwrap(), ["web mail", "billing mail", "billing mail"]);
        let failed = web.failed(10).await.unwrap();
        let names: Vec<String> = failed.items().iter().map(|job| job.get("name").to_js_string()).collect();
        assert_eq!(names, ["billing/mail", "billing/mail", "mail"]);
    });
}

/// A queue that tells which names its due jobs have.
struct Told(MemoryQueue, Vec<&'static str>);

impl JobQueue for Told {
    fn push(&self, job: JobRecord) -> fyrqo::BoxFuture<'_, fyrqo::Result<String>> {
        self.0.push(job)
    }
    fn claim<'a>(
        &'a self,
        name: &'a str,
        limit: usize,
        now: f64,
        until: f64,
    ) -> fyrqo::BoxFuture<'a, fyrqo::Result<Vec<JobRecord>>> {
        self.0.claim(name, limit, now, until)
    }
    fn complete<'a>(&'a self, id: &'a str) -> fyrqo::BoxFuture<'a, fyrqo::Result<()>> {
        self.0.complete(id)
    }
    fn fail<'a>(
        &'a self,
        job: &'a JobRecord,
        error: &'a str,
        run_at: Option<f64>,
        now: f64,
    ) -> fyrqo::BoxFuture<'a, fyrqo::Result<()>> {
        self.0.fail(job, error, run_at, now)
    }
    fn release<'a>(&'a self, jobs: &'a [JobRecord]) -> fyrqo::BoxFuture<'a, fyrqo::Result<()>> {
        self.0.release(jobs)
    }
    fn failed(&self, limit: usize) -> fyrqo::BoxFuture<'_, fyrqo::Result<Vec<JobRecord>>> {
        self.0.failed(limit)
    }
    fn retry<'a>(&'a self, id: &'a str, now: f64) -> fyrqo::BoxFuture<'a, fyrqo::Result<bool>> {
        self.0.retry(id, now)
    }
    fn lock<'a>(&'a self, key: &'a str, now: f64, until: f64) -> fyrqo::BoxFuture<'a, fyrqo::Result<bool>> {
        self.0.lock(key, now, until)
    }
    fn names(&self, _now: f64) -> fyrqo::BoxFuture<'_, fyrqo::Result<Vec<(String, u64)>>> {
        Box::pin(async { Ok(self.1.iter().map(|name| ((*name).to_string(), 1)).collect()) })
    }
}

/// What waits in such a queue under the plain name of a job, from before it got its other name, is not taken for the
/// app's own. And the app hears of its own jobs and of those that nobody has, not of those of the other apps.
#[test]
fn a_queue_of_several_apps_tells_the_jobs_from_before_apart() {
    block_on(async {
        let queue =
            Arc::new(Told(MemoryQueue::new(10, 10), vec!["mail", "web/mail", "billing/mail", "invoice", "gone"]));
        let shared = JobsManifest {
            names: [("mail".to_string(), "web/mail".to_string())].into(),
            others: vec!["billing/mail".into(), "invoice".into()],
            ..Default::default()
        };
        let web = jobs::renamed(queue.clone(), &shared);
        let mail = |id: &str| JobRecord { id: id.into(), name: "mail".into(), ..Default::default() };
        queue.push(mail("before")).await.unwrap();
        web.push(mail("own")).await.unwrap();
        let ids = |jobs: &[JobRecord]| jobs.iter().map(|job| format!("{} {}", job.name, job.id)).collect::<Vec<_>>();
        assert_eq!(ids(&web.claim("mail", 5, 1.0, 9.0).await.unwrap()), ["mail own"]);
        let old = web.claim("/mail", 5, 1.0, 9.0).await.unwrap();
        assert_eq!(ids(&old), ["/mail before"]);
        web.fail(&old[0], "no such job", None, 2.0).await.unwrap();
        assert_eq!(ids(&web.failed(5).await.unwrap()), ["/mail before"]);
        assert_eq!(ids(&queue.failed(5).await.unwrap()), ["mail before"]);
        let known = web.names(0.0).await.unwrap();
        assert_eq!(known, [("/mail".to_string(), 1), ("mail".to_string(), 1), ("gone".to_string(), 1)]);
    });
}

fn app_with_jobs(runs: Arc<Mutex<Vec<Value>>>) -> fyrqo::App {
    let mut every = spec(Backoff::Fixed, 0, 0);
    every.schedule = Some("* * * * *".into());
    fyrqo::App::builder()
        .api(fyrqo::Method::POST, "/api/send", |ctx| async move {
            let id = ctx
                .jobs_send(&Value::str("email"), &Value::object([("to", Value::str("a@b.c"))]), &Value::Undefined)
                .await?;
            Ok(fyrqo::json(&serde_json::json!({ "id": id.to_js_string() })))
        })
        .job(
            "email",
            jobs::job_fn(move |ctx, payload| {
                let runs = runs.clone();
                async move {
                    runs.lock()
                        .unwrap()
                        .push(Value::object([("to", payload.get("to")), ("requestId", Value::str(ctx.request_id()))]));
                    Ok(Value::Undefined)
                }
            }),
        )
        .job("every", jobs::job_fn(|_ctx, _payload| async { Ok(Value::Undefined) }))
        .jobs_manifest(manifest(&[("email", spec(Backoff::Fixed, 0, 0)), ("every", every)]))
        .build()
        .unwrap()
}

fn request(method: &str, path: &str, auth: Option<&str>) -> fyrqo::Request {
    let mut b = fyrqo::http::Request::builder().method(method).uri(format!("http://site.test{path}"));
    if let Some(a) = auth {
        b = b.header("authorization", a);
    }
    b.body(fyrqo::Body::Empty).unwrap()
}

#[test]
fn ctx_jobs_send_queues_a_run_with_the_request_id() {
    block_on(async {
        let runs = Arc::new(Mutex::new(Vec::new()));
        let app = app_with_jobs(runs.clone());
        let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        let res = app.fetch(request("POST", "/api/send", Some("x")), platform.clone()).await;
        assert_eq!(res.status(), 200);
        assert_eq!(app.jobs().unwrap().drain(&platform).await.len(), 1);
        let runs = runs.lock().unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].get("to").to_js_string(), "a@b.c");
        assert!(!runs[0].get("requestId").to_js_string().is_empty());
    });
}

#[test]
fn the_cron_path_answers_only_with_the_secret() {
    block_on(async {
        let app = app_with_jobs(Arc::new(Mutex::new(Vec::new())));
        let without: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        assert_eq!(app.fetch(request("GET", "/_fyrqo/jobs/cron", None), without).await.status(), 404);
        let env = HashMap::from([("CRON_SECRET".to_string(), "s3cret".to_string())]);
        let with: Arc<dyn Platform> = Arc::new(TestPlatform { env });
        let denied = app.fetch(request("GET", "/_fyrqo/jobs/cron", Some("Bearer nope")), with.clone()).await;
        assert_eq!(denied.status(), 401);
        let ok = app.fetch(request("GET", "/_fyrqo/jobs/cron", Some("Bearer s3cret")), with).await;
        assert_eq!(ok.status(), 204);
        assert_eq!(ok.headers().get("cache-control").unwrap(), "no-store");
    });
}

#[test]
fn under_test_sends_are_recorded_and_wait_and_run_due_catches_up_once() {
    block_on(async {
        let runs = Arc::new(Mutex::new(Vec::new()));
        let app = app_with_jobs(runs.clone());
        let jobs = app.jobs().unwrap();
        jobs.record_sends();
        let platform: Arc<dyn Platform> = Arc::new(TestPlatform::default());
        let res = app.fetch(request("POST", "/api/send", None), platform.clone()).await;
        assert_eq!(res.status(), 200);
        let sent = jobs.sent();
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0].name, "email");
        assert_eq!(sent[0].payload, Some(serde_json::json!({ "to": "a@b.c" })));
        assert!(runs.lock().unwrap().is_empty(), "nothing runs by itself");
        // `every` ticks each minute: an hour since `since` queues its latest tick once, as a runner makes it up.
        let now = platform.now_ms().floor();
        let since = now as i64 - 3_600_000;
        let ran = jobs.run_due(&platform, since, now).await.unwrap();
        let mut names: Vec<&str> = ran.iter().map(|r| r.name.as_str()).collect();
        names.sort_unstable();
        assert_eq!(names, ["email", "every"]);
        assert!(ran.iter().all(|r| r.outcome == Outcome::Done && r.attempt == 1 && r.error.is_none()));
        assert_eq!(ran[0].to_json()["outcome"], "done");
        assert_eq!(runs.lock().unwrap().len(), 1);
        assert!(jobs.run_due(&platform, now as i64, now).await.unwrap().is_empty());
        jobs.clear_sent();
        assert!(jobs.sent().is_empty());
    });
}
