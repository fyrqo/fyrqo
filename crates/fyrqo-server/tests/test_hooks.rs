//! What `fyrqo/test` reaches on a server it built for a test run: the jobs sent (they wait), `runJobs()`'s runs, and
//! the test's clock moving the app's time. Only with the `test` feature, and only with the run's key.
#![cfg(feature = "test")]

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use fyrqo::spec::{Backoff, JobSpec, JobsManifest};
use fyrqo::{App, Body, Request, Response, Value};
use fyrqo_server::{ServeOptions, Server};

const KEY: &str = "a-key-made-for-this-run";

fn spec(schedule: Option<&str>) -> JobSpec {
    JobSpec {
        payload: None,
        attempts: 2,
        backoff: Backoff::Fixed,
        min_delay: 60_000,
        max_delay: 60_000,
        timeout: 60_000,
        concurrency: 1,
        schedule: schedule.map(str::to_string),
        timezone: None,
        overlap: None,
    }
}

/// `POST /api/send` sends `email` (delayed by `?delay=` ms); `GET /api/now` answers `Date.now()`; `nightly` runs at
/// 02:00 UTC; `email` to `fail@` throws.
fn app(runs: Arc<Mutex<Vec<String>>>) -> App {
    let manifest = JobsManifest {
        jobs: [("email".to_string(), spec(None)), ("nightly".to_string(), spec(Some("0 2 * * *")))]
            .into_iter()
            .collect(),
        zones: Default::default(),
    };
    let nightly = runs.clone();
    App::builder()
        .api(fyrqo::Method::POST, "/api/send", |ctx| async move {
            let to = ctx.url.query("to").unwrap_or_else(|| "a@b.c".into());
            let delay = ctx.url.query("delay").and_then(|d| d.parse::<f64>().ok()).unwrap_or(0.0);
            let id = ctx
                .jobs_send(
                    &Value::str("email"),
                    &Value::object([("to", Value::str(to))]),
                    &Value::object([("delay", Value::Number(delay))]),
                )
                .await?;
            Ok(fyrqo::json(&serde_json::json!({ "id": id.to_js_string() })))
        })
        .api(fyrqo::Method::GET, "/api/now", |_ctx| async move {
            Ok(fyrqo::json(&serde_json::json!({ "now": fyrqo::js::date_now().to_number() })))
        })
        .job(
            "email",
            fyrqo::jobs::job_fn(move |_ctx, payload| {
                let runs = runs.clone();
                async move {
                    let to = payload.get("to").to_js_string();
                    if to.starts_with("fail@") {
                        return Err(fyrqo::other("the mail server said no"));
                    }
                    runs.lock().unwrap().push(format!("email {to}"));
                    Ok(Value::Undefined)
                }
            }),
        )
        .job(
            "nightly",
            fyrqo::jobs::job_fn(move |_ctx, _payload| {
                let runs = nightly.clone();
                async move {
                    runs.lock().unwrap().push("nightly".into());
                    Ok(Value::Undefined)
                }
            }),
        )
        .jobs_manifest(manifest)
        .build()
        .unwrap()
}

fn server(app: App, key: Option<&str>) -> Server {
    let env: HashMap<&str, &str> = key.map(|k| ("FYRQO_TEST_KEY", k)).into_iter().collect();
    Server::new(Arc::new(app), ServeOptions::from_json(&serde_json::json!({ "env": env }).to_string()).unwrap())
}

fn request(method: &str, target: &str, key: Option<&str>, body: Option<serde_json::Value>) -> Request {
    let mut b =
        http::Request::builder().method(method).uri(format!("http://localhost{target}")).header("host", "localhost");
    if let Some(k) = key {
        b = b.header("authorization", format!("Bearer {k}"));
    }
    match body {
        Some(json) => b.header("content-type", "application/json").body(Body::from(json.to_string())).unwrap(),
        None => b.body(Body::Empty).unwrap(),
    }
}

async fn json(r: Response) -> serde_json::Value {
    serde_json::from_slice(&r.into_body().bytes(None).await.unwrap()).unwrap()
}

async fn call(s: &Server, method: &str, target: &str, body: Option<serde_json::Value>) -> Response {
    s.fetch(request(method, target, Some(KEY), body), None).await
}

#[tokio::test]
async fn sent_jobs_wait_for_run_due_and_the_clock_moves_the_app_and_its_jobs() {
    let runs = Arc::new(Mutex::new(Vec::new()));
    let s = server(app(runs.clone()), Some(KEY));
    let real = json(call(&s, "GET", "/api/now", None).await).await["now"].as_f64().unwrap();

    // Sent jobs are listed and wait: nothing runs them in the background.
    assert_eq!(call(&s, "POST", "/api/send", None).await.status(), 200);
    assert_eq!(call(&s, "POST", "/api/send?to=later@b.c&delay=300000", None).await.status(), 200);
    assert_eq!(call(&s, "POST", "/api/send?to=fail@b.c", None).await.status(), 200);
    let sent = json(call(&s, "GET", "/_fyrqo/test/jobs", None).await).await;
    let sent = sent["sent"].as_array().unwrap();
    assert_eq!(sent.len(), 3);
    assert_eq!(sent[0]["name"], "email");
    assert_eq!(sent[0]["payload"], serde_json::json!({ "to": "a@b.c" }));
    assert!(sent[1]["runAt"].as_f64().unwrap() - sent[0]["runAt"].as_f64().unwrap() >= 300_000.0);
    assert!(runs.lock().unwrap().is_empty());

    // Due now: the first runs, the third fails and waits for its retry, the delayed one waits.
    let since = real.floor();
    let body = serde_json::json!({ "since": since, "now": since + 1000.0 });
    let ran = json(call(&s, "POST", "/_fyrqo/test/jobs", Some(body)).await).await;
    let ran = ran["runs"].as_array().unwrap();
    assert_eq!(ran.len(), 2);
    let failed = ran.iter().find(|r| r["outcome"] == "retry").unwrap();
    assert_eq!(failed["error"], "the mail server said no");
    assert_eq!(*runs.lock().unwrap(), ["email a@b.c"]);

    // The test's clock moves the app's time, and what is due with it: the delayed job, the retry, a schedule tick.
    let day = 86_400_000.0;
    assert_eq!(call(&s, "POST", "/_fyrqo/test/clock", Some(serde_json::json!({ "offset": day }))).await.status(), 204);
    let moved = json(call(&s, "GET", "/api/now", None).await).await["now"].as_f64().unwrap();
    assert!(moved - real >= day);
    let body = serde_json::json!({ "since": since + 1000.0, "now": moved });
    let ran = json(call(&s, "POST", "/_fyrqo/test/jobs", Some(body)).await).await;
    let mut names: Vec<String> = ran["runs"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| format!("{} {}", r["name"].as_str().unwrap(), r["outcome"].as_str().unwrap()))
        .collect();
    names.sort();
    assert_eq!(names, ["email done", "email failed", "nightly done"]);
    assert!(runs.lock().unwrap().contains(&"email later@b.c".to_string()));
    assert_eq!(runs.lock().unwrap().iter().filter(|r| *r == "nightly").count(), 1, "a missed tick runs once");
    assert_eq!(call(&s, "POST", "/_fyrqo/test/clock", Some(serde_json::json!({ "offset": 0 }))).await.status(), 204);

    // Cleared: the list starts again.
    assert_eq!(call(&s, "DELETE", "/_fyrqo/test/jobs", None).await.status(), 204);
    assert_eq!(json(call(&s, "GET", "/_fyrqo/test/jobs", None).await).await["sent"], serde_json::json!([]));
}

#[tokio::test]
async fn the_hooks_answer_only_the_runs_key() {
    let s = server(app(Arc::new(Mutex::new(Vec::new()))), Some(KEY));
    let wrong = s.fetch(request("GET", "/_fyrqo/test/jobs", Some("nope"), None), None).await;
    assert_eq!(wrong.status(), 404, "the app's own 404: the path is not there");
    let none = s.fetch(request("GET", "/_fyrqo/test/jobs", None, None), None).await;
    assert_eq!(none.status(), 404);
    // A server the test kit did not start has no hooks, whatever is sent; its jobs run as they always do.
    let plain = server(app(Arc::new(Mutex::new(Vec::new()))), None);
    let res = plain.fetch(request("GET", "/_fyrqo/test/jobs", Some(KEY), None), None).await;
    assert_eq!(res.status(), 404);
}
