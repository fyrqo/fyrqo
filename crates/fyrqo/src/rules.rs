//! Route rules (RFC 0019 §7) on the Rust runtime: what a request's route and path say about its cache, rate limit,
//! headers, CORS, body limit, timeout and response cache, and the plugins' own keys (RFC 0031).
//!
//! The build resolves each route's levels (its layouts outside in, the route, the method) into a
//! [`RouteRuleSet`](crate::spec::RouteRuleSet), so precedence is worked out once, in TypeScript
//! (`packages/fyrqo/src/router/rules.ts`). The config's path rules match the request's path, so they go under the
//! route's per request: [`overlay`] is the one step both runtimes take for that, key by key, with `headers` merged by
//! name and a key in `off` turned off.

use crate::spec::{RouteRules, RuleHeaders, RulesByPath};

/// The rule keys, in the order the TS runtime goes through them.
pub const KEYS: [&str; 8] =
    ["cache", "rateLimit", "headers", "cors", "bodyLimit", "timeout", "revalidate", "prerender"];

/// `next` over `base`: each key `next` sets replaces `base`'s, each it turns off (`off`) drops it, and headers merge
/// by name (a later set or removal of a name wins).
#[must_use]
pub fn overlay(base: &RouteRules, next: &RouteRules) -> RouteRules {
    let mut out = base.clone();
    for key in KEYS {
        let Some(from) = next.from.get(key) else { continue };
        out.from.insert(key.to_string(), from.clone());
        if next.off.iter().any(|k| k == key) {
            clear(&mut out, key);
            if !out.off.iter().any(|k| k == key) {
                out.off.push(key.to_string());
            }
            continue;
        }
        out.off.retain(|k| k != key);
        take(&mut out, next, key);
    }
    // The plugins' keys (RFC 0031): the last level that sets one wins it (`null` too: their hooks off).
    for (key, value) in &next.plugins {
        out.plugins.insert(key.clone(), value.clone());
        if let Some(from) = next.from.get(key) {
            out.from.insert(key.clone(), from.clone());
        }
    }
    out
}

/// Drops one key's value.
fn clear(out: &mut RouteRules, key: &str) {
    match key {
        "cache" => out.cache = None,
        "rateLimit" => out.rate_limit = None,
        "headers" => out.headers = None,
        "cors" => out.cors = None,
        "bodyLimit" => out.body_limit = None,
        "timeout" => out.timeout = None,
        "revalidate" => out.revalidate = None,
        "prerender" => out.prerender = None,
        _ => {}
    }
}

/// Takes one key's value from `next`, when it has one (`headers` merged by name).
fn take(out: &mut RouteRules, next: &RouteRules, key: &str) {
    match key {
        "cache" if next.cache.is_some() => out.cache.clone_from(&next.cache),
        "rateLimit" if next.rate_limit.is_some() => out.rate_limit.clone_from(&next.rate_limit),
        "headers" => {
            if let Some(h) = &next.headers {
                out.headers = Some(merge_headers(out.headers.as_ref(), h));
            }
        }
        "cors" if next.cors.is_some() => out.cors.clone_from(&next.cors),
        "bodyLimit" if next.body_limit.is_some() => out.body_limit = next.body_limit,
        "timeout" if next.timeout.is_some() => out.timeout = next.timeout,
        "revalidate" if next.revalidate.is_some() => out.revalidate.clone_from(&next.revalidate),
        "prerender" if next.prerender.is_some() => out.prerender = next.prerender,
        _ => {}
    }
}

/// The headers of `next` over those of `base`, by name (case-insensitive).
fn merge_headers(base: Option<&RuleHeaders>, next: &RuleHeaders) -> RuleHeaders {
    let named = |n: &str| next.set.keys().chain(next.remove.iter()).any(|k| k.eq_ignore_ascii_case(n));
    let mut set = indexmap::IndexMap::new();
    if let Some(b) = base {
        for (k, v) in &b.set {
            if !named(k) {
                set.insert(k.clone(), v.clone());
            }
        }
    }
    for (k, v) in &next.set {
        set.insert(k.clone(), v.clone());
    }
    let mut remove: Vec<String> =
        base.map(|b| b.remove.iter().filter(|n| !named(n)).cloned().collect()).unwrap_or_default();
    remove.extend(next.remove.iter().cloned());
    RuleHeaders { set, remove }
}

/// The rules of a request at `path`: `base` (`backend.cors`), the path rules that match it in order, then the
/// route's own (`None` where no route answers).
#[must_use]
pub fn effective<'a>(
    base: &RouteRules,
    paths: &[RulesByPath],
    path: impl Into<crate::paths::RequestPath<'a>>,
    own: Option<&RouteRules>,
) -> RouteRules {
    let path = path.into();
    let mut out = base.clone();
    for p in paths {
        if path.under(&p.path) {
            out = overlay(&out, &p.rules);
        }
    }
    match own {
        Some(o) if !o.from.is_empty() => overlay(&out, o),
        _ => out,
    }
}

/// `revalidate` as the response cache takes it.
#[must_use]
pub fn revalidate_of(r: &crate::spec::RuleRevalidate) -> crate::cache::Revalidate {
    crate::cache::Revalidate {
        after: r.after,
        every: r.every,
        stale: r.stale.as_ref().map(|s| match s {
            crate::spec::Toggle::On(n) => *n,
            crate::spec::Toggle::Off => 0.0,
        }),
        tags: r.tags.clone(),
        query: r.query.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules(json: serde_json::Value) -> RouteRules {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn the_route_wins_per_key_and_null_turns_a_key_off() {
        let path = rules(serde_json::json!({
            "cache": "public, max-age=60",
            "timeout": 1000,
            "headers": { "set": { "X-A": "1", "X-B": "1" } },
            "from": { "cache": "/blog/**", "timeout": "/blog/**", "headers": "/blog/**" }
        }));
        let own = rules(serde_json::json!({
            "cache": "no-store",
            "headers": { "set": { "x-b": "2" }, "remove": ["X-A"] },
            "off": ["timeout"],
            "from": { "cache": "blog/[slug]", "timeout": "blog/[slug]", "headers": "blog/[slug]" }
        }));
        let out = effective(
            &RouteRules::default(),
            &[RulesByPath { path: "/blog/**".into(), rules: path }],
            "/blog/hello",
            Some(&own),
        );
        assert_eq!(out.cache.as_deref(), Some("no-store"));
        assert_eq!(out.timeout, None);
        assert_eq!(out.off, vec!["timeout".to_string()]);
        let h = out.headers.unwrap();
        assert_eq!(h.set.get("x-b").map(String::as_str), Some("2"));
        assert!(!h.set.contains_key("X-A") && !h.set.contains_key("X-B"));
        assert_eq!(h.remove, vec!["X-A".to_string()]);
        assert_eq!(out.from.get("cache").map(String::as_str), Some("blog/[slug]"));
    }

    #[test]
    fn path_rules_apply_where_the_path_matches() {
        let path = rules(serde_json::json!({ "bodyLimit": 10, "from": { "bodyLimit": "/api/**" } }));
        let paths = [RulesByPath { path: "/api/**".into(), rules: path }];
        assert_eq!(effective(&RouteRules::default(), &paths, "/api/x", None).body_limit, Some(10));
        assert_eq!(effective(&RouteRules::default(), &paths, "/about", None).body_limit, None);
    }
}
