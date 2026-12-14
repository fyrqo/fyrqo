//! What `fyrqo/test` reaches on a server it built for a test run (`loadApp(root, { runtime: 'rust' })`, RFC 0024):
//! only in a build with the `test` feature, which `fyrqo build` never turns on, and only with the key the test kit
//! made for the run in `FYRQO_TEST_KEY` (an `env` binding or the process's), sent as `Authorization: Bearer <key>`.
//! Under `/_fyrqo/test`:
//!
//! - `POST /clock` `{ offset }`: the time the app reads moves by `offset` ms, as the test's `clock` moved its own.
//! - `GET /jobs`: `{ sent }`, the jobs the app sent, in order. Sent jobs wait: nothing runs them by itself.
//! - `DELETE /jobs`: forgets what was sent.
//! - `POST /jobs` `{ since, now }`: what a runner would have done by `now` (the schedules' ticks since `since`, then
//!   every due job): `{ runs }`.

use std::sync::atomic::{AtomicI64, Ordering};

use fyrqo::defaults as d;
use fyrqo::{Body, Response};
use http::{HeaderMap, HeaderValue, Method, header};

use crate::server::Server;

/// Milliseconds the test's `clock` has moved the time by. One per process: the test kit starts one server.
static OFFSET: AtomicI64 = AtomicI64::new(0);

/// What `now_ms` adds: how far the test's `clock` moved the time.
#[allow(clippy::cast_precision_loss)]
pub fn offset() -> f64 {
    OFFSET.load(Ordering::Acquire) as f64
}

/// The run's key, when the test kit started this server: what the app sends is then recorded and waits for the
/// test's `runJobs()`, from the first request on.
pub fn start(options: &crate::ServeOptions, app: &std::sync::Arc<dyn crate::Fetch>) -> Option<String> {
    let key = options
        .env
        .get(d::TEST_KEY_ENV)
        .cloned()
        .or_else(|| std::env::var(d::TEST_KEY_ENV).ok())
        .filter(|k| !k.is_empty())?;
    if let Some(jobs) = app.jobs() {
        jobs.record_sends();
    }
    Some(key)
}

impl Server {
    /// The key of the test kit that started this server (`fyrqo/test`), if one did: its jobs then wait for the test.
    pub fn test_key(&self) -> Option<&str> {
        self.test_key.as_deref()
    }
}

/// Whether this request is the test kit's: a hook path, with the run's key.
pub fn claims(server: &Server, path: &str, headers: &HeaderMap) -> bool {
    let Some(key) = server.test_key() else { return false };
    let Some(rest) = path.strip_prefix(d::TEST_HOOKS_PATH) else { return false };
    if !rest.is_empty() && !rest.starts_with('/') {
        return false;
    }
    let auth = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
    fyrqo::random::same_secret(auth, &format!("Bearer {key}"))
}

fn json(value: &serde_json::Value, status: u16) -> Response {
    let mut r = fyrqo::json_status(value, status);
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

fn no_content() -> Response {
    let mut r = Response::new(Body::Empty);
    *r.status_mut() = http::StatusCode::NO_CONTENT;
    r
}

fn problem(message: &str, status: u16) -> Response {
    json(&serde_json::json!({ "status": status, "message": message }), status)
}

/// A number field of a JSON body.
fn number(body: &serde_json::Value, name: &str) -> Option<f64> {
    body.get(name).and_then(serde_json::Value::as_f64).filter(|n| n.is_finite())
}

/// Answers a request [`claims`] took.
#[allow(clippy::cast_possible_truncation)]
pub async fn answer(server: &Server, method: &Method, path: &str, body: Body) -> Response {
    let route = &path[d::TEST_HOOKS_PATH.len()..];
    let read = || async {
        let bytes = body.bytes(Some(64 * 1024)).await.map_err(|e| e.to_string())?;
        serde_json::from_slice::<serde_json::Value>(&bytes).map_err(|e| e.to_string())
    };
    match (method, route) {
        (&Method::POST, "/clock") => match read().await {
            Ok(b) => match number(&b, "offset") {
                Some(ms) => {
                    OFFSET.store(ms as i64, Ordering::Release);
                    no_content()
                }
                None => problem("expected { offset }", 400),
            },
            Err(e) => problem(&e, 400),
        },
        (_, "/jobs") => {
            let Some(jobs) = server.app_jobs() else {
                return match *method {
                    Method::POST => json(&serde_json::json!({ "runs": [] }), 200),
                    Method::DELETE => no_content(),
                    _ => json(&serde_json::json!({ "sent": [] }), 200),
                };
            };
            match *method {
                Method::GET => {
                    let sent = serde_json::to_value(jobs.sent()).unwrap_or_default();
                    json(&serde_json::json!({ "sent": sent }), 200)
                }
                Method::DELETE => {
                    jobs.clear_sent();
                    no_content()
                }
                Method::POST => {
                    let b = match read().await {
                        Ok(b) => b,
                        Err(e) => return problem(&e, 400),
                    };
                    let (Some(since), Some(now)) = (number(&b, "since"), number(&b, "now")) else {
                        return problem("expected { since, now }", 400);
                    };
                    match jobs.run_due(&server.platform(), since as i64, now).await {
                        Ok(runs) => {
                            let runs: Vec<serde_json::Value> =
                                runs.iter().map(fyrqo::jobs::RunResult::to_json).collect();
                            json(&serde_json::json!({ "runs": runs }), 200)
                        }
                        Err(e) => problem(&e.to_string(), 500),
                    }
                }
                _ => problem("Method Not Allowed", 405),
            }
        }
        _ => problem("Not Found", 404),
    }
}
