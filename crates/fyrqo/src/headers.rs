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

/// `response` with the `cache` of its route's rules, which keeps it out of shared caches: that holds for an error as well,
/// whoever threw it. What the app itself says stays, and a `headers` rule may still replace it (`keptByRule` in TS).
pub(crate) fn kept_by_rule(response: &mut crate::Response, cache: &str) {
    let ours = response.extensions().get::<Defaulted>().is_some_and(|d| d.0.contains(&"cache-control"));
    let open = match response.headers().get(http::header::CACHE_CONTROL) {
        Some(said) => ours && said == "private",
        None => response.status() != http::StatusCode::SWITCHING_PROTOCOLS,
    };
    if let Some(value) = header_value(cache).filter(|_| open) {
        response.headers_mut().insert(http::header::CACHE_CONTROL, value);
        response.extensions_mut().get_or_insert_default::<Defaulted>().0.push("cache-control");
    }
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
    Lines::of(resolve_where(rules, |rule| path.under(rule))).put(headers, defaults);
}

/// `apply_header_rules` for a file that goes by several names (as it is called, its address, its route's path).
#[doc(hidden)]
pub fn apply_file_rules(headers: &mut HeaderMap, names: &[&str], rules: &[HeaderRule], defaults: &[&str]) {
    let resolved = resolve_where(rules, |rule| names.iter().any(|name| RequestPath::from(*name).under(rule)));
    Lines::of(resolved).put(headers, defaults);
}

/// What some rules say, in the form that goes on an answer: a value to set, or `None` to remove the header. A name or a
/// value that no header can have is left out.
pub(crate) struct Lines(Vec<(HeaderName, Option<http::HeaderValue>)>);

/// A copy shares nothing with its original, whose counters the requests on other processors write to.
impl Clone for Lines {
    fn clone(&self) -> Lines {
        let own_name = |name: &HeaderName| HeaderName::from_bytes(name.as_str().as_bytes()).unwrap_or(name.clone());
        let own = |value: &http::HeaderValue| {
            http::HeaderValue::from_bytes(value.as_bytes()).unwrap_or_else(|_| value.clone())
        };
        Lines(self.0.iter().map(|(name, value)| (own_name(name), value.as_ref().map(own))).collect())
    }
}

impl Lines {
    fn of(resolved: Vec<Said<'_>>) -> Lines {
        let line = |(name, value): Said<'_>| {
            let name = HeaderName::from_bytes(name.as_bytes()).ok()?;
            match value {
                Some(value) => Some((name, Some(header_value(value)?))),
                None => Some((name, None)),
            }
        };
        Lines(resolved.into_iter().filter_map(line).collect())
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Puts them on an answer: one that it has already stays, unless it is one of the framework's `defaults`.
    pub(crate) fn put(&self, headers: &mut HeaderMap, defaults: &[&str]) {
        for (name, value) in &self.0 {
            match value {
                None => {
                    headers.remove(name);
                }
                Some(value) => {
                    if !headers.contains_key(name) || defaults.contains(&name.as_str()) {
                        headers.insert(name, value.clone());
                    }
                }
            }
        }
    }
}

/// What an app's header rules come to, as far as no request changes it.
#[derive(Clone)]
pub(crate) struct Ready {
    /// The lines of every answer, when no rule is for some paths only.
    pub(crate) everywhere: Option<Lines>,
    /// A policy asks for a nonce (`security.cspNonce`).
    nonce: bool,
}

impl Ready {
    /// What the config of an app says; from here on its answers are marked as its config needs them.
    pub(crate) fn of(options: &crate::options::AppOptions) -> crate::near::Near<Ready> {
        if options.etag.unwrap_or(crate::defaults::ETAG) {
            crate::response::mark_whole();
        }
        crate::near::Near::new(Ready::new(options.headers.as_deref().unwrap_or(&[])))
    }

    fn new(rules: &[HeaderRule]) -> Ready {
        let everywhere = rules.iter().all(|r| r.path == "/*" || (r.set.is_empty() && r.remove.is_empty()));
        Ready {
            everywhere: everywhere.then(|| Lines::of(resolve_where(rules, |path| path == "/*"))),
            nonce: cfg!(feature = "security-headers") && wants_nonce(rules),
        }
    }

    /// The nonce of a request, when a policy asks for one.
    pub(crate) fn nonce(&self) -> Option<std::sync::Arc<str>> {
        self.nonce.then(crate::builtins::new_nonce)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http::HeaderValue;

    #[test]
    fn rules_for_every_path_say_the_same_made_ready_as_asked_one_by_one() {
        let rules = [
            rule("/*", &[("X-A", "1"), ("Cache-Control", "public"), ("X-Bad", "a\nb"), ("X-Town", "Zürich")], &[]),
            rule("/docs", &[], &[]),
            rule("/*", &[("x-a", "2"), ("not a name", "1")], &["Server", "X-Gone"]),
        ];
        let ready = Ready::new(&rules);
        let lines = ready.everywhere.as_ref().unwrap();
        for defaults in [vec![], vec!["cache-control"]] {
            let mut answer = HeaderMap::new();
            answer.insert("cache-control", HeaderValue::from_static("no-cache"));
            answer.insert("server", HeaderValue::from_static("own"));
            answer.append("x-gone", HeaderValue::from_static("1"));
            answer.append("x-gone", HeaderValue::from_static("2"));
            let (mut by_rule, mut by_copy) = (answer.clone(), answer.clone());
            lines.put(&mut answer, &defaults);
            lines.clone().put(&mut by_copy, &defaults);
            apply_header_rules(&mut by_rule, "/docs/x", &rules, &defaults);
            assert_eq!(answer, by_rule);
            assert_eq!(by_copy, by_rule);
            assert_eq!(answer.get("x-a").unwrap(), "2");
        }
        // One for some paths only: each request asks.
        assert!(Ready::new(&[rule("/docs", &[("x-a", "1")], &[])]).everywhere.is_none());
    }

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
