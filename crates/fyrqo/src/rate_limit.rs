//! Rate limits (RFC 0018): fixed windows counted in `ctx.kv`, answered with the IETF `RateLimit` header fields. The
//! same counts, keys and headers as the TypeScript runtime (`packages/fyrqo/src/server/rate-limit.ts`).

use crate::data::{KvStore, MemoryKv, counted, too_soon};
use crate::defaults::RATE_LIMIT_IPV6_PREFIX;
use crate::spec::{RateLimitKey, RateLimitRule};
use crate::{Response, Result, Value};
use http::{HeaderValue, header};
use std::net::Ipv6Addr;
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};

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
pub use crate::builtins::matching_rules;

/// What this server counted itself, for an app whose store has no counter of its own, or fails.
#[derive(Default)]
pub(crate) struct Counts {
    own: MemoryKv,
    /// The store's failure is told.
    told: AtomicBool,
}

impl Counts {
    /// What the store gave, or `None` when it failed, logged once.
    fn tried<T>(&self, answer: Result<T>) -> Option<T> {
        answer
            .inspect_err(|e| {
                // Workers KV refuses the quick ones as a matter of course.
                if !too_soon(e) && !self.told.swap(true, Ordering::Relaxed) {
                    eprintln!("[fyrqo] rate limits: ctx.kv failed to count, so this server goes by its own: {e}");
                }
            })
            .ok()
    }

    /// Counts one more under `id`. Between the `get` and the `set` of a store without a counter others count too, and
    /// Workers KV takes one write per second to a key. So this server goes by what it counted itself, and such a store
    /// only brings what others counted. A store that fails does not fail the request: this server's own count decides.
    #[allow(clippy::cast_precision_loss)]
    async fn add(&self, kv: &dyn KvStore, id: &str, ttl: u64) -> u64 {
        if kv.counts() {
            return match self.tried(kv.increment(id, ttl).await) {
                Some(count) => count,
                None => self.own.count(id, 0, ttl),
            };
        }
        let found = self.tried(kv.get(id).await).map_or(0, |found| counted(&found));
        // Nothing waits in this step, so each of the requests that come at once gets a count of its own.
        let count = self.own.count(id, found, ttl);
        self.tried(kv.set(id, &Value::Number(count as f64), Some(ttl as f64)).await);
        count
    }
}

/// Whom an address is counted as: an IPv6 one as its network, the first `bits` (`2001:db8:1:2::/64`), an IPv4 one written
/// as IPv6 as that IPv4 address. Any other text is returned as it is.
fn network_of(client: String, bits: u64) -> String {
    let Ok(ip) = client.split('%').next().unwrap_or_default().parse::<Ipv6Addr>() else { return client };
    if let Some(v4) = ip.to_ipv4_mapped() {
        return v4.to_string();
    }
    let bits = u32::try_from(bits).unwrap_or(128).min(128);
    let mask = u128::MAX.checked_shl(128 - bits).unwrap_or(0);
    format!("{}/{bits}", Ipv6Addr::from(u128::from(ip) & mask))
}

/// Counts this request against each rule. `who(key)` names the client for a key; `None` shares one count.
pub async fn check(
    rules: &[(String, RateLimitRule)],
    kv: &dyn KvStore,
    who: impl Fn(&RateLimitKey) -> Option<String>,
    now_ms: f64,
) -> Result<Limited> {
    static DIRECT: OnceLock<Counts> = OnceLock::new();
    check_in(DIRECT.get_or_init(Counts::default), rules, kv, who, now_ms).await
}

/// [`check`], with what this server counted itself.
pub(crate) async fn check_in(
    counts: &Counts,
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
        if matches!(key, RateLimitKey::Ip) && client == "?" {
            static MISSING: std::sync::Once = std::sync::Once::new();
            MISSING.call_once(|| {
                eprintln!(
                    "[fyrqo] IP rate limit has no trusted clientAddress. Requests without an address share a counter."
                )
            });
        }
        let slot = now / window;
        let client = network_of(client, rule.ipv6_prefix.map_or(RATE_LIMIT_IPV6_PREFIX, u64::from));
        let id = format!("fyrqo:rate:{name}:{client}:{slot}");
        let count = counts.add(kv, &id, window).await;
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
                RateLimitRule { limit: 2, window: 60, key: None, ipv6_prefix: None },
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

    /// `packages/fyrqo/test/server/rate-limit.test.ts` runs the same cases: both runtimes count in one store.
    #[test]
    fn an_address_is_counted_as_its_network() {
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/rate-limit-clients.json");
        let fixture: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        for case in fixture["cases"].as_array().unwrap() {
            let address = case["address"].as_str().unwrap().to_string();
            let ipv6_prefix = case["ipv6Prefix"].as_u64().map(|bits| u16::try_from(bits).unwrap());
            let rules = [("x".to_string(), RateLimitRule { limit: 1, window: 60, key: None, ipv6_prefix })];
            let kv = crate::data::MemoryKv::default();
            futures_executor::block_on(check(&rules, &kv, move |_| Some(address.clone()), 0.0)).unwrap();
            let key = format!("fyrqo:rate:x:{}:0", case["client"].as_str().unwrap());
            assert!(!futures_executor::block_on(kv.get(&key)).unwrap().is_nullish(), "{case}");
        }
    }
}
