//! The API contract rules both runtimes apply to a request (RFC 0019): whether it carries the credential a route's
//! `security` asks for, the `WWW-Authenticate` challenges of a 401, and the path a version header picks. One copy
//! here, as `packages/fyrqo/src/config/api.ts` is for the TypeScript runtime; both test
//! `crates/fyrqo/tests/fixtures/api.json`. The `Deprecation` and `Sunset` values are the build's
//! (`operations.json`), so both runtimes send the same bytes.

use crate::spec::{SecurityCheck, SecurityCheckIn, SecurityCheckType, VersionRule};
use indexmap::IndexMap;

/// The 401 detail both runtimes send when an operation's `security` finds no credential.
pub const MISSING_CREDENTIAL: &str = "The request has no credential this operation accepts.";

/// The problem `type` of that 401 (a `tag:` URI, RFC 4151): what tells the typed client that nothing of the app ran,
/// so the request may go again with a credential.
pub const MISSING_CREDENTIAL_TYPE: &str = "tag:fyrqo.com,2026:missing-credential";

/// Where a credential can be: the request's headers, query and cookies.
pub trait CredentialSource {
    fn header(&self, name: &str) -> Option<String>;
    fn query(&self, name: &str) -> Option<String>;
    fn cookie(&self, name: &str) -> Option<String>;
}

const SPACE: [char; 2] = [' ', '\t'];

/// Whether the request has the credential `scheme` describes, where it says: an `apiKey` in its header, query or
/// cookie, an `http` scheme in `Authorization` (`Bearer <token>`), `oauth2` and `openIdConnect` as a bearer token.
/// Only that it is there and not empty: checking it is the app's. `mutualTLS` is the TLS layer's: it passes.
pub fn has_credential(scheme: &SecurityCheck, from: &dyn CredentialSource) -> bool {
    let want = match scheme.r#type {
        SecurityCheckType::MutualTLS => return true,
        SecurityCheckType::ApiKey => {
            let name = scheme.name.as_deref().unwrap_or("");
            if name.is_empty() {
                return false;
            }
            let value = match scheme.r#in {
                Some(SecurityCheckIn::Query) => from.query(name),
                Some(SecurityCheckIn::Cookie) => from.cookie(name),
                _ => from.header(name),
            };
            return value.is_some_and(|v| !v.is_empty());
        }
        SecurityCheckType::Http => scheme.scheme.as_deref().unwrap_or(""),
        _ => "bearer",
    };
    let value = from.header("authorization").unwrap_or_default();
    let value = value.trim_matches(SPACE);
    match value.split_once(' ') {
        Some((kind, rest)) => {
            !kind.is_empty() && kind.eq_ignore_ascii_case(want) && !rest.trim_matches(SPACE).is_empty()
        }
        None => false,
    }
}

fn quoted(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        if c == '"' || c == '\\' {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('"');
    out
}

/// The `WWW-Authenticate` challenge for `scheme` (`Bearer`, `Basic realm="basicAuth"`), none for `mutualTLS`. A
/// Basic challenge needs a realm (RFC 7617): the scheme's name in `api.security`, which the document shows too.
pub fn challenge_of(scheme: &SecurityCheck, realm: &str) -> Option<String> {
    let name = match scheme.r#type {
        SecurityCheckType::MutualTLS => return None,
        SecurityCheckType::ApiKey => {
            let at = match scheme.r#in {
                Some(SecurityCheckIn::Query) => "query",
                Some(SecurityCheckIn::Cookie) => "cookie",
                _ => "header",
            };
            return Some(format!("ApiKey name={}, in={}", quoted(scheme.name.as_deref().unwrap_or("")), quoted(at)));
        }
        SecurityCheckType::Http => scheme.scheme.as_deref().unwrap_or(""),
        _ => "bearer",
    };
    let mut chars = name.chars();
    let first = chars.next()?;
    let title = format!("{}{}", first.to_uppercase(), chars.as_str());
    Some(if title.eq_ignore_ascii_case("basic") { format!("{title} realm={}", quoted(realm)) } else { title })
}

/// `None` when a request may go on to an operation that names `security` (any one of the schemes is enough; `[]`
/// is public), else the `WWW-Authenticate` value of its 401: each scheme's challenge, in order, once each.
pub fn missing_credential(
    security: &[String],
    schemes: Option<&IndexMap<String, SecurityCheck>>,
    from: &dyn CredentialSource,
) -> Option<String> {
    if security.is_empty() {
        return None;
    }
    let mut challenges: Vec<String> = Vec::new();
    for name in security {
        // A name `api.security` lacks is refused at build time; here it lets nothing through.
        let Some(scheme) = schemes.and_then(|s| s.get(name)) else { continue };
        if has_credential(scheme, from) {
            return None;
        }
        if let Some(c) = challenge_of(scheme, name)
            && !challenges.contains(&c)
        {
            challenges.push(c);
        }
    }
    Some(challenges.join(", "))
}

/// Whether `version` may be a version a header names: letters, digits, `_`, `.` and `-`, a letter or digit first.
fn is_version(version: &str) -> bool {
    version.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && version.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

/// The path a request's version picks (`/users` with `Api-Version: 2` → `/v2/users`), from its header or the
/// default; `None` when it names none, one that isn't a version, or the path is outside the rule's prefix.
pub fn versioned_path(rule: &VersionRule, pathname: &str, header: Option<&str>) -> Option<String> {
    let version = header.filter(|h| !h.is_empty()).or(rule.default.as_deref())?;
    if !is_version(version) {
        return None;
    }
    let prefix = rule.prefix.as_str();
    let rest = pathname.strip_prefix(prefix)?;
    if !prefix.is_empty() && !rest.is_empty() && !rest.starts_with('/') {
        return None;
    }
    Some(format!("{prefix}/{}{rest}", rule.segment.replacen("{version}", version, 1)))
}
