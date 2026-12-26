//! Response headers from the config (`headers` and `security`), applied as `@fyrqo/config/headers` applies them in
//! the TS runtime: the same path matching, the same order, the same precedence.

use crate::paths::RequestPath;
use crate::response::{header_value, latin1};
use crate::spec::HeaderRule;
use http::{HeaderMap, HeaderName};

/// Headers the framework set as defaults on a response (a response extension): rules may replace them.
#[derive(Clone, Debug, Default)]
pub struct Defaulted(pub Vec<&'static str>);

/// Nobody but the visitor keeps the answer: a CDN would follow the fields of its own (RFC 9213) before `Cache-Control`.
pub(crate) fn kept_by_nobody(headers: &mut HeaderMap) {
    headers.insert(http::header::CACHE_CONTROL, http::HeaderValue::from_static("private, no-store"));
    let own = |name: &HeaderName| name.as_str().ends_with("cdn-cache-control") || name == "surrogate-control";
    for name in headers.keys().filter(|name| own(name)).cloned().collect::<Vec<_>>() {
        headers.remove(name);
    }
}

/// `response` as `private` when it is the visitor's `own`: made from the session they came with or from a cookie they
/// sent, one behind a guard that may know them, or one that gives them a cookie. What the app says of caches stays; no
/// `Cache-Control`, or the bare `no-cache` that pages have, does not say who may keep the answer (`ownAnswer` in the TS
/// runtime).
pub(crate) fn own_answer(method: &http::Method, response: &mut crate::Response, own: bool) {
    let headers = response.headers();
    if !(own || headers.contains_key(http::header::SET_COOKIE))
        || !matches!(*method, http::Method::GET | http::Method::HEAD)
    {
        return;
    }
    let value = match headers.get(http::header::CACHE_CONTROL) {
        Some(said) if said == crate::defaults::CACHE_PAGE => crate::defaults::CACHE_GUARDED,
        None if !headers.contains_key(http::header::LOCATION)
            && response.status() != http::StatusCode::SWITCHING_PROTOCOLS =>
        {
            // A `headers` rule of the config may replace it, as it may set the header where there is none.
            response.extensions_mut().get_or_insert_default::<Defaulted>().0.push("cache-control");
            "private"
        }
        _ => return,
    };
    response.headers_mut().insert(http::header::CACHE_CONTROL, http::HeaderValue::from_static(value));
}

/// True if a rule's path covers `path`: the path and what is under it (`crate::paths`).
pub fn path_matches(pattern: &str, path: &str) -> bool {
    crate::paths::path_matches(pattern, path, false)
}

/// Which path-specific rules (not `/*`) setting or removing a document policy (`Content-Security-Policy`,
/// `Permissions-Policy`, `Referrer-Policy`...) apply to `path`: their indices, `,`-joined, as in TS. Pages with
/// different keys are under different policies, so the client router loads them as documents.
pub fn policy_key(rules: &[HeaderRule], path: &str) -> String {
    let policy = |name: &str| {
        let n = name.to_ascii_lowercase();
        n.ends_with("policy") || n.ends_with("policy-report-only")
    };
    rules
        .iter()
        .enumerate()
        .filter(|(_, r)| {
            r.path != "/*"
                && r.path != "/"
                && path_matches(&r.path, path)
                && (r.set.keys().any(|k| policy(k)) || r.remove.iter().any(|k| policy(k)))
        })
        .map(|(i, _)| i.to_string())
        .collect::<Vec<_>>()
        .join(",")
}

/// Whether the rules hold a policy with `security.cspNonce`'s source, to replace per request.
pub fn wants_nonce(rules: &[HeaderRule]) -> bool {
    rules.iter().any(|r| r.set.values().any(|v| v.contains(crate::defaults::CSP_NONCE_SOURCE)))
}

/// The policy headers with `nonce` in place of `security.cspNonce`'s source.
pub fn apply_nonce(headers: &mut HeaderMap, nonce: &str) {
    for name in ["content-security-policy", "content-security-policy-report-only"] {
        let Some(v) = headers.get(name).map(|v| latin1(v.as_bytes())) else { continue };
        if !v.contains(crate::defaults::CSP_NONCE_SOURCE) {
            continue;
        }
        let value = v.replace(crate::defaults::CSP_NONCE_SOURCE, &format!("'nonce-{nonce}'"));
        if let Some(v) = header_value(&value) {
            headers.insert(name, v);
        }
    }
}

/// What the rules that match `path` say about each header, by its name in lower case: the value of the last rule that
/// sets it, or `None` when the last rule to name it removes it (`resolveHeaders` in TS).
pub fn resolve_headers<'a>(rules: &[HeaderRule], path: impl Into<RequestPath<'a>>) -> Vec<(String, Option<String>)> {
    let path = path.into();
    let said = resolve_where(rules, |rule| path.under(rule));
    said.into_iter().map(|(name, value)| (name.to_ascii_lowercase(), value.map(str::to_string))).collect()
}

/// What rules say of a header: its name as one of them writes it, and the value, or `None` where it is removed.
type Said<'a> = (&'a str, Option<&'a str>);

/// `resolve_headers` with the rules whose path `counts`.
fn resolve_where(rules: &[HeaderRule], counts: impl Fn(&str) -> bool) -> Vec<Said<'_>> {
    let mut out: Vec<Said<'_>> = Vec::new();
    for rule in rules.iter().filter(|r| counts(&r.path)) {
        let set = rule.set.iter().map(|(name, value)| (name.as_str(), Some(value.as_str())));
        for (name, value) in set.chain(rule.remove.iter().map(|name| (name.as_str(), None))) {
            match out.iter_mut().find(|(n, _)| n.eq_ignore_ascii_case(name)) {
                Some(entry) => entry.1 = value,
                None => out.push((name, value)),
            }
        }
    }
    out
}

/// Applies the rules that match `path`, in order; a later rule wins for a header. A header is set when the response
/// lacks it or when it is one of the framework's `defaults`; headers the app set itself are kept. Removing always applies.
pub fn apply_header_rules<'a>(
    headers: &mut HeaderMap,
    path: impl Into<RequestPath<'a>>,
    rules: &[HeaderRule],
    defaults: &[&str],
) {
    let path = path.into();
    apply(headers, resolve_where(rules, |rule| path.under(rule)), defaults);
}

/// `apply_header_rules` for a file that goes by several names (as it is called, its address, its route's path).
#[doc(hidden)]
pub fn apply_file_rules(headers: &mut HeaderMap, names: &[&str], rules: &[HeaderRule], defaults: &[&str]) {
    let resolved = resolve_where(rules, |rule| names.iter().any(|name| RequestPath::from(*name).under(rule)));
    apply(headers, resolved, defaults);
}

fn apply(headers: &mut HeaderMap, resolved: Vec<Said<'_>>, defaults: &[&str]) {
    for (name, value) in resolved {
        let Ok(key) = HeaderName::from_bytes(name.as_bytes()) else { continue };
        match value {
            None => {
                headers.remove(&key);
            }
            Some(v) => {
                if (!headers.contains_key(&key) || defaults.contains(&key.as_str()))
                    && let Some(v) = header_value(v)
                {
                    headers.insert(key, v);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http::HeaderValue;

    fn rule(path: &str, set: &[(&str, &str)], remove: &[&str]) -> HeaderRule {
        HeaderRule {
            path: path.into(),
            set: set.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(),
            remove: remove.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn matches_like_the_ts_runtime() {
        assert!(path_matches("/*", "/"));
        assert!(path_matches("/docs/*", "/docs/a/b"));
        assert!(!path_matches("/docs/*", "/docs"));
        assert!(path_matches("/feed.xml", "/feed.xml"));
        assert!(path_matches("/feed.xml", "/feed.xml/x"));
    }

    #[test]
    fn order_removal_and_precedence() {
        let rules = vec![
            rule("/*", &[("X-A", "all"), ("X-B", "all"), ("Cache-Control", "public, max-age=60")], &[]),
            rule("/docs/*", &[("X-A", "docs")], &["X-B"]),
        ];
        let mut h = HeaderMap::new();
        h.insert("x-b", HeaderValue::from_static("mine"));
        h.insert("x-app", HeaderValue::from_static("1"));
        h.insert("cache-control", HeaderValue::from_static("no-cache"));
        apply_header_rules(&mut h, "/docs/x", &rules, &["cache-control"]);
        assert_eq!(h.get("x-a").unwrap(), "docs");
        assert!(h.get("x-b").is_none());
        assert_eq!(h.get("x-app").unwrap(), "1");
        assert_eq!(h.get("cache-control").unwrap(), "public, max-age=60");
        let mut own = HeaderMap::new();
        own.insert("cache-control", HeaderValue::from_static("private"));
        apply_header_rules(&mut own, "/", &rules, &[]);
        assert_eq!(own.get("cache-control").unwrap(), "private");
    }

    #[test]
    fn a_policy_with_letters_outside_ascii_gets_its_nonce() {
        let mut h = HeaderMap::new();
        let nonce = crate::app::uuid();
        let policy = format!("script-src {}; img-src https://bücher.example", crate::defaults::CSP_NONCE_SOURCE);
        apply_header_rules(&mut h, "/", &[rule("/*", &[("Content-Security-Policy", &policy)], &[])], &[]);
        apply_nonce(&mut h, &nonce);
        let sent = h.get("content-security-policy").map(|v| latin1(v.as_bytes()));
        assert_eq!(sent, Some(format!("script-src 'nonce-{nonce}'; img-src https://bücher.example")));
    }

    #[test]
    fn a_letter_outside_ascii_is_a_byte_as_on_the_ts_runtime() {
        let mut h = HeaderMap::new();
        apply_header_rules(&mut h, "/", &[rule("/*", &[("X-Town", "Zürich")], &[])], &[]);
        assert_eq!(h.get("x-town").map(HeaderValue::as_bytes), Some(&b"Z\xfcrich"[..]));
    }
}
