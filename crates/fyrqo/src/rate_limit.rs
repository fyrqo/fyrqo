//! Rate limits (RFC 0018): fixed windows counted in `ctx.kv`, answered with the IETF `RateLimit` header fields. The
//! same counts, keys and headers as the TypeScript runtime (`packages/fyrqo/src/server/rate-limit.ts`).

use crate::data::KvStore;
use crate::js::Value;
use crate::spec::{RateLimitKey, RateLimitRule};
use crate::{Response, Result};
use http::{HeaderValue, header};

/// What the limits say about a request: headers for its answer, and whether it is refused.
#[derive(Debug, Default, PartialEq)]
pub struct Limited {
    pub headers: Vec<(&'static str, String)>,
    /// Seconds until the window that refused it ends.
    pub retry_after: Option<u64>,
}

/// A structured-field string: `"…"`, with `"` and `\` escaped.
fn sf_string(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        if c == '"' || c == '\\' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// The config rules whose path matches `path`, named by their path.
pub fn matching_rules(
    rules: Option<&indexmap::IndexMap<String, RateLimitRule>>,
    path: &str,
) -> Vec<(String, RateLimitRule)> {
    rules
        .into_iter()
        .flatten()
        .filter(|(pattern, _)| crate::headers::path_matches(pattern, path))
        .map(|(n, r)| (n.clone(), r.clone()))
        .collect()
}

/// Counts this request against each rule. `who(key)` names the client for a key; `None` shares one count.
pub async fn check(
    rules: &[(String, RateLimitRule)],
    kv: &dyn KvStore,
    who: impl Fn(&RateLimitKey) -> Option<String>,
    now_ms: f64,
) -> Result<Limited> {
    let mut out = Limited::default();
    let now = (now_ms / 1000.0).floor() as u64;
    for (name, rule) in rules {
        let window = rule.window.max(1);
        let key = rule.key.unwrap_or(RateLimitKey::Ip);
        let client = match key {
            RateLimitKey::Global => "*".to_string(),
            _ => who(&key).unwrap_or_else(|| "?".to_string()),
        };
        let slot = now / window;
        let id = format!("fyrqo:rate:{name}:{client}:{slot}");
        let count = kv.get(&id).await?.to_number();
        let count = if count.is_finite() && count > 0.0 { count as u64 + 1 } else { 1 };
        kv.set(&id, &Value::Number(count as f64), Some(window as f64)).await?;
        let reset = (slot + 1) * window - now;
        let remaining = rule.limit.saturating_sub(count);
        let n = sf_string(name);
        out.headers.push(("ratelimit-policy", format!("{n};q={};w={window}", rule.limit)));
        out.headers.push(("ratelimit", format!("{n};r={remaining};t={reset}")));
        if count > rule.limit {
            out.retry_after = Some(out.retry_after.unwrap_or(0).max(reset));
        }
    }
    Ok(out)
}

/// The 429 for a refused request.
pub fn too_many_requests(limited: &Limited) -> Response {
    let mut r = http::Response::new(crate::Body::from("Too Many Requests"));
    *r.status_mut() = http::StatusCode::TOO_MANY_REQUESTS;
    let h = r.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/plain; charset=utf-8"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::RETRY_AFTER, HeaderValue::from(limited.retry_after.unwrap_or(1)));
    append(h, limited);
    r
}

/// The limits' headers, added to `headers`.
pub fn append(headers: &mut http::HeaderMap, limited: &Limited) {
    for (k, v) in &limited.headers {
        if let Ok(v) = HeaderValue::from_str(v) {
            headers.append(*k, v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_a_fixed_window_per_client() {
        let kv = crate::data::MemoryKv::default();
        let rules = matching_rules(
            Some(&indexmap::IndexMap::from([(
                "/login".to_string(),
                RateLimitRule { limit: 2, window: 60, key: None },
            )])),
            "/login",
        );
        let at = |ms: f64, ip: &'static str| {
            futures_executor::block_on(check(&rules, &kv, move |_| Some(ip.to_string()), ms)).unwrap()
        };
        let first = at(10_000.0, "a");
        assert_eq!(
            first.headers,
            vec![
                ("ratelimit-policy", "\"/login\";q=2;w=60".to_string()),
                ("ratelimit", "\"/login\";r=1;t=50".to_string())
            ]
        );
        assert_eq!(at(11_000.0, "a").retry_after, None);
        let refused = at(12_000.0, "a");
        assert_eq!(refused.retry_after, Some(48));
        assert_eq!(at(12_000.0, "b").retry_after, None);
        assert_eq!(at(60_000.0, "a").retry_after, None);
        assert_eq!(sf_string("a \"x\""), "\"a \\\"x\\\"\"");
    }
}
