//! What the server learns from the app behind it (RFC 0029): the matched route, for the metrics, spans and logs, and
//! the request's phases, for `Server-Timing` and the slow-request log. The app sends both in headers between Fyrqo's
//! own parts, which the server removes. `fyrqo/serve` does the same in `observe.ts`.

use crate::profile::Profile;
use fyrqo::Response;
use fyrqo::defaults as d;
use http::{HeaderMap, HeaderName, HeaderValue, header};
use serde::ser::SerializeMap;

/// Whether this request gets `Server-Timing`: `profile` on, and the request carries its token (in `dev`, none set).
pub fn timing_allowed(profile: Option<&Profile>, headers: &HeaderMap) -> bool {
    let Some(p) = profile.filter(|p| p.timing) else { return false };
    let Some(token) = &p.token else { return true };
    let auth = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
    fyrqo::random::same_secret(auth, &format!("Bearer {token}"))
}

/// The route (`""` when none matched) and the phases (`""` when not measured) on `response`, removed from it: the
/// client never sees either header.
pub fn told(response: &mut Response) -> (String, String) {
    const ROUTE: HeaderName = HeaderName::from_static(d::ROUTE_HEADER);
    const TIMING: HeaderName = HeaderName::from_static(d::TIMING_HEADER);
    let headers = response.headers_mut();
    let mut take =
        |name: HeaderName| headers.remove(name).and_then(|v| v.to_str().ok().map(str::to_string)).unwrap_or_default();
    let route = take(ROUTE);
    (route, take(TIMING))
}

/// Removes them from the answer to a request of which nothing is told.
pub fn untell(response: &mut Response) {
    let ours = |name: &HeaderName| name == d::ROUTE_HEADER || name == d::TIMING_HEADER;
    // An answer has few headers, so it is quicker to look at each than to look for two.
    if response.headers().keys().any(ours) {
        told(response);
    }
}

/// Adds `Server-Timing`: the app's phases and the server's `total` (appended to the app's own entries).
pub fn add_server_timing(response: &mut Response, entries: &str, total_ms: f64) {
    if let Ok(v) = HeaderValue::from_str(&fyrqo::timing::with_total(entries, total_ms)) {
        response.headers_mut().append("server-timing", v);
    }
}

/// Writes a failure of the server's own to the log: as text, or as a line of the JSON log (`logs()`).
pub fn log_failure(json: bool, what: &str, why: &str) {
    if json {
        let at = fyrqo::js::iso_string(
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64),
        );
        let error = serde_json::json!({ "at": at, "what": what, "name": "Error", "message": why });
        eprintln!("{}", serde_json::json!({ "error": error }));
    } else {
        eprintln!("[fyrqo] {what}: {why}");
    }
}

/// The phases of a slow request, as a JSON object in their order.
pub struct Phases(pub Vec<(&'static str, f64)>);

impl serde::Serialize for Phases {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut map = s.serialize_map(Some(self.0.len()))?;
        for (name, ms) in &self.0 {
            map.serialize_entry(name, ms)?;
        }
        map.end()
    }
}

/// One slow request, as the slow-request log writes it (one JSON line, `{"slow":{…}}`, on stderr).
#[derive(serde::Serialize)]
pub struct SlowEntry {
    pub time: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub method: String,
    /// The path and query, the query's secrets redacted as in the access log.
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
    pub status: u16,
    pub ms: f64,
    pub phases: Phases,
    pub runtime: &'static str,
}

impl SlowEntry {
    /// The entry for a request past `profile.slow`; its times come with `with_times`.
    pub fn new(time: String, id: Option<String>, method: &str, path: String, route: &str, status: u16) -> SlowEntry {
        SlowEntry {
            time,
            id,
            method: method.to_string(),
            path,
            route: (!route.is_empty()).then(|| route.to_string()),
            status,
            ms: 0.0,
            phases: Phases(Vec::new()),
            runtime: "rust",
        }
    }

    /// The entry with its total, to a tenth of a millisecond, and the phases its app measured (`entries`).
    pub fn with_times(mut self, entries: &str, total_ms: f64) -> SlowEntry {
        self.ms = (total_ms * 10.0).round() / 10.0;
        self.phases = Phases(fyrqo::timing::phases_of(entries));
        self
    }
}

/// Where slow-request lines go.
pub type SlowWriter = std::sync::Arc<dyn Fn(&SlowEntry) + Send + Sync>;

/// The default: one JSON line on stderr, `{"slow":{…}}`, as `fyrqo/serve` writes it.
pub fn stderr_writer() -> SlowWriter {
    std::sync::Arc::new(|e: &SlowEntry| eprintln!("{}", serde_json::json!({ "slow": e })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_token_decides_and_dev_needs_none() {
        let profile = |token: Option<&str>, timing| Profile {
            path: d::PROFILE_PATH.into(),
            token: token.map(str::to_string),
            heap: timing,
            cpu: timing,
            cpu_max: d::PROFILE_CPU_MAX_SECONDS,
            timing,
            slow: None,
        };
        let mut with = HeaderMap::new();
        with.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer t0"));
        assert!(timing_allowed(Some(&profile(Some("t0"), true)), &with));
        assert!(!timing_allowed(Some(&profile(Some("t0"), true)), &HeaderMap::new()));
        assert!(timing_allowed(Some(&profile(None, true)), &HeaderMap::new()));
        assert!(!timing_allowed(Some(&profile(None, false)), &with));
        assert!(!timing_allowed(None, &with));
    }

    #[test]
    fn slow_entries_keep_the_phase_order() {
        let mut e = SlowEntry::new("t".into(), None, "GET", "/a".into(), "", 200);
        e.phases = Phases(fyrqo::timing::phases_of("render;dur=2, hooks;dur=1"));
        assert_eq!(
            serde_json::to_string(&e).unwrap_or_default(),
            r#"{"time":"t","method":"GET","path":"/a","status":200,"ms":0.0,"phases":{"hooks":1.0,"render":2.0},"runtime":"rust"}"#
        );
    }
}

/// `path?query` with the values of the named query parameters (lowercase) replaced; the rest is kept byte for byte.
pub fn redact_query(target: &str, names: &[String]) -> String {
    let Some((path, query)) = target.split_once('?') else { return target.to_string() };
    if names.is_empty() {
        return target.to_string();
    }
    let parts: Vec<String> = query
        .split('&')
        .map(|part| match part.split_once('=') {
            Some((raw, _)) => {
                let spaced = raw.replace('+', " ");
                let name = fyrqo::router::decode_uri_component(&spaced).unwrap_or(spaced).to_lowercase();
                if names.contains(&name) { format!("{raw}={}", d::LOG_REDACTED) } else { part.to_string() }
            }
            None => part.to_string(),
        })
        .collect();
    format!("{path}?{}", parts.join("&"))
}

#[cfg(test)]
mod log_tests {
    use super::redact_query;

    #[test]
    fn secrets_in_the_query_are_redacted_in_any_case() {
        let names: Vec<String> =
            fyrqo::defaults::LOG_REDACT.iter().map(|n| n.to_string()).chain(["email".to_string()]).collect();
        assert_eq!(
            redact_query("/cb?code=abc&state=s1&Access_Token=t&email=a%40b&page=2&flag", &names),
            "/cb?code=[redacted]&state=s1&Access_Token=[redacted]&email=[redacted]&page=2&flag"
        );
        assert_eq!(redact_query("/plain", &names), "/plain");
    }
}
