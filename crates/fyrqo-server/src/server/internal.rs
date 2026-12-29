//! The internal endpoints (health, readiness, the profile, the metrics): answered before the app, on the public
//! addresses, or on the admin listener alone when `server.admin` is set (RFC 0031 §4).

use super::Server;
use super::check::Check;
use fyrqo::defaults as d;
use fyrqo::{Body, Response};
use http::{HeaderValue, header};
use std::sync::atomic::Ordering;

/// The answer to `?cpu=<seconds>`: the profile as a download (`go tool pprof` reads it), or why not.
fn cpu_response(profile: Result<Vec<u8>, (u16, String)>) -> Response {
    let (mut r, content_type) = match profile {
        Ok(bytes) => {
            let mut r = http::Response::new(Body::from(bytes));
            let name = format!(
                "attachment; filename=\"fyrqo-rust-{}.pb.gz\"",
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis())
            );
            if let Ok(v) = HeaderValue::from_str(&name) {
                r.headers_mut().insert(header::CONTENT_DISPOSITION, v);
            }
            (r, "application/octet-stream")
        }
        Err((status, message)) => (fyrqo::text(message, status), "text/plain; charset=utf-8"),
    };
    r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    r
}

/// `no-store` on an internal endpoint's answer: a check is never cached.
fn uncached(mut r: Response) -> Response {
    r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

/// The check of `ready` in `src/hooks.ts`, with `health.timeout` of `options`.
pub(super) fn ready_check(options: &serde_json::Map<String, serde_json::Value>, json_log: bool) -> Check<()> {
    let limit = options.get("timeout").and_then(serde_json::Value::as_u64).unwrap_or(d::HEALTH_TIMEOUT).max(1);
    Check::new(std::time::Duration::from_millis(limit), move |failed| match failed {
        Some(why) => crate::observe::log_failure(json_log, "not ready: `ready` in src/hooks.ts failed", why),
        None => eprintln!("[fyrqo] ready again: `ready` in src/hooks.ts works"),
    })
}

impl Server {
    fn readiness(&self) -> &'static str {
        if self.draining() {
            return "draining";
        }
        // `onStart` (RFC 0031 §5) is running: the listeners are open, the app isn't ready yet.
        if self.life_starting.load(Ordering::SeqCst) {
            return "starting";
        }
        match self.init.status() {
            // What needs it is answered with a 503.
            "ready" if self.beside.as_ref().is_some_and(|beside| !beside.runs()) => "no javascript",
            // The jobs of this server wait, and what a request sends is lost.
            "ready" if self.app.jobs().is_some_and(|jobs| jobs.queue_away()) => "no queue",
            status => status,
        }
    }

    /// What the readiness check answers: once all else is ready, `ready` in `src/hooks.ts` is asked.
    async fn checked(&self) -> &'static str {
        let status = self.readiness();
        let Some(check) = self.ready_check.as_ref().filter(|_| status == "ready") else { return status };
        let ask = || fyrqo::platform::scope(std::sync::Arc::new(self.background()), self.app.ready(&self.env));
        let works = check.answer(ask).await.is_some();
        // Again after the check: a stop may have begun meanwhile.
        match self.readiness() {
            "ready" if !works => "check failed",
            status => status,
        }
    }

    /// Whether an internal endpoint is at `path`.
    pub(super) fn is_internal(&self, path: &str) -> bool {
        self.health_path.as_deref() == Some(path)
            || self.ready_path.as_deref() == Some(path)
            || self.profile.as_ref().is_some_and(|p| path == p.path)
            || self.metrics_path.as_ref().is_some_and(|(at, _)| path == at)
    }

    /// The answer of the internal endpoint at `path` (a GET or HEAD), or `None` when it names none.
    pub(super) async fn internal(&self, parts: &http::request::Parts, path: &str) -> Option<Response> {
        if self.health_path.as_deref() == Some(path) {
            let draining = self.draining();
            return Some(uncached(fyrqo::json_status(
                &serde_json::json!({ "status": if draining { "draining" } else { "ok" } }),
                if draining { 503 } else { 200 },
            )));
        }
        if self.ready_path.as_deref() == Some(path) {
            let status = self.checked().await;
            let code = if status == "ready" { 200 } else { 503 };
            return Some(uncached(fyrqo::json_status(&serde_json::json!({ "status": status }), code)));
        }
        if let Some(p) = &self.profile
            && path == p.path
        {
            return Some(self.profile_response(p, parts).await);
        }
        if let (Some(m), Some((mp, token))) = (&self.metrics, &self.metrics_path)
            && path == *mp
        {
            let auth = parts.headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
            // Not found rather than unauthorized: the endpoint does not say it is there.
            if let Some(t) = token
                && !fyrqo::random::same_secret(auth, &format!("Bearer {t}"))
            {
                return Some(fyrqo::text("Not Found", 404));
            }
            let jobs = self.jobs_snapshot().await;
            // Without the scrape itself, which the other counts leave out as well.
            let inflight = self.inflight().saturating_sub(1);
            let dropped = self.telemetry.as_ref().map(|t| t.exporter.dropped());
            let front = match &self.front {
                Some(folder) => crate::beside::front::counts(folder).await,
                None => crate::metrics::Counts::default(),
            };
            let mut r = Response::new(Body::from(m.text(inflight, dropped, jobs.as_ref(), &front)));
            r.headers_mut()
                .insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; version=0.0.4; charset=utf-8"));
            return Some(uncached(r));
        }
        None
    }

    /// The profile endpoint: readings as JSON, with `?heap` the heap profile since the last one, with `?cpu=<seconds>`
    /// a CPU profile. 404 without the token when one is set; heap and CPU profiles outside `dev` only with one
    /// (`fyrqo/serve` answers the same).
    /// The files it reads (`/proc`, the profiler's) are read on the blocking pool, never on a worker thread.
    async fn profile_response(&self, p: &crate::profile::Profile, parts: &http::request::Parts) -> Response {
        let auth = parts.headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
        if let Some(t) = &p.token
            && !fyrqo::random::same_secret(auth, &format!("Bearer {t}"))
        {
            return fyrqo::text("Not Found", 404);
        }
        // Read as `URLSearchParams` reads them (`+` and percent-escapes decoded), so `?cpu=%35` is 5 on both runtimes.
        let pairs = fyrqo::url::query_pairs(parts.uri.query().unwrap_or(""));
        let param = |name: &str| pairs.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());
        let heap = param("heap").is_some();
        let mut r = if let Some(seconds) = param("cpu") {
            cpu_response(crate::profile::cpu_profile(p, &seconds).await)
        } else if !heap {
            let readings = tokio::task::spawn_blocking(crate::profile::readings)
                .await
                .unwrap_or_else(|_| serde_json::json!({ "runtime": "rust" }));
            fyrqo::json_status(&readings, 200)
        } else if !p.heap {
            fyrqo::text("Heap snapshots need FYRQO_PROFILE_TOKEN outside dev.", 404)
        } else if let Some(text) = tokio::task::spawn_blocking(crate::profile::heap_profile).await.ok().flatten() {
            let mut r = fyrqo::text(text, 200);
            r.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
            let name = format!(
                "attachment; filename=\"fyrqo-rust-{}.dhat.json\"",
                std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis())
            );
            if let Ok(v) = HeaderValue::from_str(&name) {
                r.headers_mut().insert(header::CONTENT_DISPOSITION, v);
            }
            r
        } else {
            fyrqo::text(
                "Heap snapshots are not available on rust without `server.profile.heap` (a profiling build).",
                404,
            )
        };
        r.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        r
    }
}
