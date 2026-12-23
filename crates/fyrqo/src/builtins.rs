//! The Rust halves of Fyrqo's built-in plugins (`fyrqo/plugins`, RFC 0031 §1), each behind its Cargo feature:
//! `cors`, `rate-limit`, `cache` (CDN purge by tag), `etag` and `security-headers` (CSP nonces and change reports);
//! `compression` is `fyrqo-server`'s. `fyrqo build` turns a feature on only when the app lists the plugin (or sets
//! the config key it replaces), so a binary without it has none of its code.
//!
//! Without its feature, a built-in's functions here do nothing, so the request path reads the same either way, and
//! a binary whose options ask for one it lacks says so when it starts (`missing`). A rate limit is never skipped: a
//! request a limit covers is refused with an error.

use crate::options::AppOptions;

/// Which built-ins this binary has, by plugin name.
pub const COMPILED: [(&str, bool); 9] = [
    ("cors", cfg!(feature = "cors")),
    ("rateLimit", cfg!(feature = "rate-limit")),
    ("cache", cfg!(feature = "cache")),
    ("etag", cfg!(feature = "etag")),
    ("securityHeaders", cfg!(feature = "security-headers")),
    ("sessions", cfg!(feature = "sessions")),
    ("idempotency", cfg!(feature = "idempotency")),
    ("openapi", cfg!(feature = "openapi")),
    ("apiDocs", cfg!(feature = "api-docs")),
];

/// Host plugins are reserved too, even when the application is run without a host crate.
pub(crate) fn reserved(name: &str) -> bool {
    COMPILED.iter().any(|(n, _)| *n == name)
        || matches!(name, "compression" | "health" | "metrics" | "profile" | "telemetry" | "logs" | "requestId")
}

pub(crate) fn serves(media: &str) -> bool {
    let kind = if media.starts_with("text/html") { "apiDocs" } else { "openapi" };
    COMPILED.iter().any(|(name, on)| *name == kind && *on)
}

/// The built-ins `options` ask for that this binary was built without, with the option that asks: printed when the
/// app is built, and the feature stays off.
pub fn missing(options: &AppOptions) -> Vec<(&'static str, &'static str)> {
    let asked = [
        ("cors", "backend.cors", options.cors_options().is_some()),
        ("rateLimit", "app.rateLimit", options.rate_limit.as_ref().is_some_and(|r| !r.is_empty())),
        ("cache", "app.cdn", options.cdn.is_some() && !options.dev),
        ("etag", "app.etag", options.etag.unwrap_or(crate::defaults::ETAG)),
        ("securityHeaders", "security.report", options.security_report.is_some()),
        (
            "securityHeaders",
            "security.cspNonce",
            crate::headers::wants_nonce(options.headers.as_deref().unwrap_or(&[])),
        ),
    ];
    asked
        .into_iter()
        .filter(|(name, _, on)| *on && COMPILED.iter().any(|(n, has)| n == name && !has))
        .map(|(name, option, _)| (name, option))
        .collect()
}

#[cfg(feature = "cors")]
pub(crate) use crate::cors::{is_preflight, preflight, with_cors};

/// Fails on a CORS setting browsers would reject.
#[cfg(feature = "cors")]
pub(crate) fn check_cors(c: &crate::spec::CorsOptions) -> Result<(), String> {
    c.check()
}

/// Without `cors`: no request is a preflight of the app's.
#[cfg(not(feature = "cors"))]
pub(crate) fn is_preflight(_: &http::Method, _: &http::HeaderMap) -> bool {
    false
}

/// Without `cors`: never reached (no request is a preflight); refused if it were.
#[cfg(not(feature = "cors"))]
pub(crate) fn preflight(_: &http::HeaderMap, _: &crate::spec::CorsOptions) -> crate::Response {
    let mut r = http::Response::new(crate::Body::Empty);
    *r.status_mut() = http::StatusCode::FORBIDDEN;
    r
}

/// Without `cors`: no CORS headers, so browsers keep other origins out.
#[cfg(not(feature = "cors"))]
pub(crate) fn with_cors(_: &http::HeaderMap, r: crate::Response, _: &crate::spec::CorsOptions) -> crate::Response {
    r
}

/// Without `cors`: nothing to check.
#[cfg(not(feature = "cors"))]
pub(crate) fn check_cors(_: &crate::spec::CorsOptions) -> Result<(), String> {
    Ok(())
}

#[cfg(feature = "rate-limit")]
pub(crate) use crate::rate_limit::{Counts, append, check_in, too_many_requests};

/// The config's rate limits whose path matches `path`: the same with or without the feature, so a limit is seen.
/// Named by their path, so all the ways to ask for an endpoint share a count.
pub fn matching_rules<'a>(
    rules: Option<&indexmap::IndexMap<String, crate::spec::RateLimitRule>>,
    path: impl Into<crate::paths::RequestPath<'a>>,
) -> Vec<(String, crate::spec::RateLimitRule)> {
    let path = path.into();
    rules
        .into_iter()
        .flatten()
        .filter(|(pattern, _)| path.under(pattern))
        .map(|(n, r)| (n.clone(), r.clone()))
        .collect()
}

/// What the limits say about a request (`rate_limit::Limited`): without the feature, nothing is ever counted.
#[cfg(not(feature = "rate-limit"))]
pub(crate) struct Limited {
    pub retry_after: Option<u64>,
}

/// Without `rate-limit`: no counts.
#[cfg(not(feature = "rate-limit"))]
#[derive(Default)]
pub(crate) struct Counts;

/// Without `rate-limit`: a request a limit covers is refused with an error, never let through uncounted.
#[cfg(not(feature = "rate-limit"))]
pub(crate) async fn check_in(
    _: &Counts,
    _: &[(String, crate::spec::RateLimitRule)],
    _: &dyn crate::data::KvStore,
    _: impl Fn(&crate::spec::RateLimitKey) -> Option<String>,
    _: f64,
) -> crate::Result<Limited> {
    Err(crate::other(
        "a rate limit covers this request, but the server was built without the rate-limit feature (the rateLimit() plugin)",
    ))
}

/// Without `rate-limit`: never reached (`check_in` refuses first).
#[cfg(not(feature = "rate-limit"))]
pub(crate) fn too_many_requests(_: &Limited) -> crate::Response {
    let mut r = http::Response::new(crate::Body::Empty);
    *r.status_mut() = http::StatusCode::TOO_MANY_REQUESTS;
    r
}

/// Without `rate-limit`: no headers.
#[cfg(not(feature = "rate-limit"))]
pub(crate) fn append(_: &mut http::HeaderMap, _: &Limited) {}

#[cfg(feature = "cache")]
pub(crate) use crate::cdn::{purge, tag_header};

/// Without `cache`: `app.cdn` is off (the app is built without it), so nothing is purged.
#[cfg(not(feature = "cache"))]
pub(crate) async fn purge(_: &crate::spec::CdnOptions, _: &[String], _: std::sync::Arc<dyn crate::platform::Platform>) {
}

/// Without `cache`: never reached (`app.cdn` is off).
#[cfg(not(feature = "cache"))]
pub(crate) fn tag_header(_: &crate::spec::CdnOptions) -> &str {
    ""
}

/// The ETag of a buffered body, with `etag`; none without it.
pub(crate) fn etag_of(bytes: &[u8]) -> Option<String> {
    #[cfg(feature = "etag")]
    return Some(crate::html::etag_bytes(bytes));
    #[cfg(not(feature = "etag"))]
    {
        let _ = bytes;
        None
    }
}

/// A CSP nonce for a page whose policy asks for one (`security.cspNonce`), with `security-headers`; none without it.
pub(crate) fn nonce_for(rules: &[crate::spec::HeaderRule]) -> Option<std::sync::Arc<str>> {
    #[cfg(feature = "security-headers")]
    return crate::headers::wants_nonce(rules).then(|| {
        let mut bytes = [0u8; 16];
        crate::random::fill(&mut bytes);
        crate::session::b64url(&bytes).into()
    });
    #[cfg(not(feature = "security-headers"))]
    {
        let _ = rules;
        None
    }
}

/// The policy headers with `nonce` in place of `security.cspNonce`'s source.
#[cfg(feature = "security-headers")]
pub(crate) use crate::headers::apply_nonce;

/// Without `security-headers`: no nonce is ever made.
#[cfg(not(feature = "security-headers"))]
pub(crate) fn apply_nonce(_: &mut http::HeaderMap, _: &str) {}
