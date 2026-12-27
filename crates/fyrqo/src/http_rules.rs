//! HTTP rules the app and the production server both apply: cookies, `Vary`, `If-None-Match`, request ids, status
//! titles and `Retry-After`. One copy each here, as `packages/fyrqo/src/config/http.ts` is for the TypeScript runtime;
//! `scripts/http-parity.test.ts` checks the status titles of both agree.

use http::{HeaderMap, HeaderName, HeaderValue, header};
use std::borrow::Cow;

/// One line for each header of a request, as JavaScript's `Headers` gives it: the values of a repeated one are joined.
/// Browsers send several `Cookie` lines over HTTP/2 (RFC 9113 §8.2.3). Raw bytes in one are read as Latin-1, so that
/// they do not hide the cookies beside them. `Host` stays as it came: whoever reads it takes the first.
pub fn one_line_each(headers: &mut HeaderMap) {
    if headers.len() != headers.keys_len() {
        let repeated = |name: &HeaderName| *name != header::HOST && headers.get_all(name).iter().nth(1).is_some();
        let names: Vec<HeaderName> = headers.keys().filter(|name| repeated(name)).cloned().collect();
        for name in names {
            let mark: &[u8] = if name == header::COOKIE { b"; " } else { b", " };
            let lines: Vec<&[u8]> = headers.get_all(&name).iter().map(HeaderValue::as_bytes).collect();
            if let Ok(line) = HeaderValue::from_bytes(&lines.join(mark)) {
                headers.insert(name, line);
            }
        }
    }
    let cookies = headers.get(header::COOKIE).map(HeaderValue::as_bytes);
    if let Some(raw) = cookies.filter(|line| std::str::from_utf8(line).is_err())
        && let Ok(line) = HeaderValue::from_bytes(crate::response::latin1(raw).as_bytes())
    {
        headers.insert(header::COOKIE, line);
    }
}

/// Whether Fetch forbids the method: a JavaScript `Request` cannot have it, however it is written.
pub fn is_forbidden_method(method: &str) -> bool {
    ["CONNECT", "TRACE", "TRACK"].iter().any(|m| m.eq_ignore_ascii_case(method))
}

/// What a server answers a method that no app is asked for: 405 for one that Fetch forbids, 501 for `get`. Names of
/// methods are case-sensitive (RFC 9110 §9.1), and a JavaScript `Request` would make a `GET` of it.
pub fn method_refusal(method: &str) -> Option<u16> {
    if is_forbidden_method(method) {
        return Some(405);
    }
    let renamed = |known: &&str| known.eq_ignore_ascii_case(method) && *known != method;
    ["DELETE", "GET", "HEAD", "OPTIONS", "PATCH", "POST", "PUT"].iter().any(renamed).then_some(501)
}

/// Whether `name` can be a cookie's name (an RFC 9110 token).
pub fn is_cookie_name(name: &str) -> bool {
    !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// One cookie of a `Cookie` header, decoded. The first of two with one name wins (browsers send the most specific
/// path first); a value that is not valid percent-encoding is kept as it is.
pub fn read_cookie(header: Option<&str>, name: &str) -> Option<String> {
    header.unwrap_or("").split(';').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        let k = k.trim();
        if k.is_empty() || k != name || !is_cookie_name(k) {
            return None;
        }
        let v = v.trim();
        let v = v.strip_prefix('"').and_then(|s| s.strip_suffix('"')).unwrap_or(v);
        Some(crate::router::decode_uri_component(v).unwrap_or_else(|_| v.to_string()))
    })
}

/// RFC 9110 §13.1.2: whether `If-None-Match` matches an ETag (weak comparison, as for GET and HEAD).
pub fn none_match(header: Option<&str>, tag: &str) -> bool {
    let Some(header) = header else { return false };
    let bare = tag.strip_prefix("W/").unwrap_or(tag);
    header.split(',').any(|t| {
        let v = t.trim();
        v == "*" || v.strip_prefix("W/").unwrap_or(v) == bare
    })
}

/// `vary` with `field` added, or `None` when it is already there (or `*`, which varies on everything).
pub fn vary_with(vary: Option<&str>, field: &str) -> Option<String> {
    let listed = vary.unwrap_or("").split(',').map(str::trim);
    if listed.clone().any(|v| v == "*" || v.eq_ignore_ascii_case(field)) {
        return None;
    }
    Some(match vary {
        Some(v) if !v.is_empty() => format!("{v}, {field}"),
        _ => field.to_string(),
    })
}

/// Adds `field` to the `Vary` of an answer, whose fields may be on lines of their own.
pub fn add_vary(headers: &mut HeaderMap, field: &str) {
    let lines: Vec<&str> = headers.get_all(header::VARY).iter().filter_map(|v| v.to_str().ok()).collect();
    if let Some(vary) = vary_with(Some(&lines.join(", ")), field)
        && let Ok(vary) = HeaderValue::from_str(&vary)
    {
        headers.insert(header::VARY, vary);
    }
}

/// Whether a request id the client sent may be used: 1 to 128 letters, digits and `_.:-`.
pub fn is_request_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

/// A `Content-Type` (or `Accept` range) without its parameters, lowercase: `application/json`; `""` for none.
pub fn media_type(header: Option<&str>) -> Cow<'_, str> {
    let named = header.unwrap_or("").split(';').next().unwrap_or("").trim();
    if named.bytes().any(|byte| byte.is_ascii_uppercase()) { named.to_ascii_lowercase().into() } else { named.into() }
}

/// A weight as RFC 9110 §12.4.2 writes it (`0`, `0.5`, `1.000`), else `None`.
fn weight(v: &str) -> Option<f64> {
    let (int, frac) = v.split_once('.').unwrap_or((v, ""));
    let ok = frac.len() <= 3
        && frac.bytes().all(|b| b.is_ascii_digit())
        && (int == "0" || (int == "1" && frac.bytes().all(|b| b == b'0')));
    if ok { v.parse().ok() } else { None }
}

/// The ranges of an `Accept` header (RFC 9110 §12.5.1): type, weight, place. A missing or empty one accepts any.
fn ranges(accept: Option<&str>) -> Vec<(String, f64, usize)> {
    let list = match accept.map(str::trim) {
        Some(a) if !a.is_empty() => a,
        _ => "*/*",
    };
    let mut out = Vec::new();
    for (at, part) in list.split(',').enumerate() {
        let mut parts = part.split(';');
        let mut ty = parts.next().unwrap_or("").trim().to_ascii_lowercase();
        // `*` alone, as some clients send it, is `*/*`.
        if ty == "*" {
            ty = "*/*".to_string();
        }
        let valid = ty.split_once('/').is_some_and(|(a, b)| {
            let token = |s: &str| !s.is_empty() && !s.contains('/') && !s.contains(char::is_whitespace);
            token(a) && token(b)
        });
        if !valid {
            continue;
        }
        let mut q = Some(1.0);
        for p in parts {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            if k.trim().eq_ignore_ascii_case("q") {
                q = weight(v.trim());
            }
        }
        // A weight that isn't one (`q=2`, `q=x`) drops the range rather than guessing.
        if let Some(q) = q {
            out.push((ty, q, at));
        }
    }
    out
}

/// Content negotiation (RFC 9110 §12.5.1): which of `offered` (the server's preferred first) `accept` asks for, by
/// index; `None` when it accepts none. As `negotiate` in `config/http.ts`: each offer takes the weight of its most
/// specific range; the highest weight wins, then the more specific range, then the range listed first, then the
/// server's order. `tests/fixtures/negotiation.json` holds the cases both runtimes pass.
pub fn negotiate(accept: Option<&str>, offered: &[&str]) -> Option<usize> {
    let list = ranges(accept);
    let mut best: Option<(usize, (f64, i32, usize))> = None;
    for (i, offer) in offered.iter().enumerate() {
        let ty = media_type(Some(offer));
        let main = ty.split('/').next().unwrap_or("");
        let wildcard = format!("{main}/*");
        let mut found: Option<(f64, i32, usize)> = None;
        for (range, q, at) in &list {
            let s = if *range == ty {
                2
            } else if *range == wildcard {
                1
            } else if range == "*/*" {
                0
            } else {
                continue;
            };
            if found.is_none_or(|f| s > f.1) {
                found = Some((*q, s, *at));
            }
        }
        let Some(m) = found.filter(|m| m.0 > 0.0) else { continue };
        let better = best.is_none_or(|(_, k)| m.0 > k.0 || (m.0 == k.0 && (m.1 > k.1 || (m.1 == k.1 && m.2 < k.2))));
        if better {
            best = Some((i, m));
        }
    }
    best.map(|(i, _)| i)
}

/// A `Retry-After` value (RFC 9110 §10.2.3) in milliseconds from `now` (Unix time in milliseconds): delay-seconds or an
/// HTTP-date, never below 0. `None` when there is none or it is malformed. As `retryAfter` in `config/http.ts`:
/// `tests/fixtures/retry-after.json` holds the cases both runtimes pass.
pub fn retry_after(value: Option<&str>, now: u64) -> Option<u64> {
    let v = value?.trim();
    if !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()) {
        return Some(v.parse::<u64>().unwrap_or(u64::MAX).saturating_mul(1000));
    }
    Some(crate::download::parse_http_date(v)?.saturating_mul(1000).saturating_sub(now))
}

/// RFC 9110 reason phrases, for problem titles and the OpenAPI document's response descriptions.
pub const STATUS_TITLES: &[(u16, &str)] = &[
    (200, "OK"),
    (201, "Created"),
    (202, "Accepted"),
    (204, "No Content"),
    (301, "Moved Permanently"),
    (302, "Found"),
    (303, "See Other"),
    (304, "Not Modified"),
    (307, "Temporary Redirect"),
    (308, "Permanent Redirect"),
    (400, "Bad Request"),
    (401, "Unauthorized"),
    (403, "Forbidden"),
    (404, "Not Found"),
    (405, "Method Not Allowed"),
    (406, "Not Acceptable"),
    (408, "Request Timeout"),
    (409, "Conflict"),
    (410, "Gone"),
    (413, "Content Too Large"),
    (415, "Unsupported Media Type"),
    (422, "Unprocessable Content"),
    (426, "Upgrade Required"),
    (429, "Too Many Requests"),
    (500, "Internal Server Error"),
    (502, "Bad Gateway"),
    (503, "Service Unavailable"),
    (504, "Gateway Timeout"),
];

/// A status's title for an RFC 9457 problem: its reason phrase, or `Error`.
pub fn status_title(status: u16) -> &'static str {
    STATUS_TITLES.iter().find(|(s, _)| *s == status).map_or("Error", |(_, t)| t)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cookies_first_wins_quoted_and_raw_on_bad_encoding() {
        let h = Some(r#"a=1; b="x%20y"; a=2; c=%E0%A4%A; bad name=1"#);
        assert_eq!(read_cookie(h, "a").as_deref(), Some("1"));
        assert_eq!(read_cookie(h, "b").as_deref(), Some("x y"));
        assert_eq!(read_cookie(h, "c").as_deref(), Some("%E0%A4%A"));
        assert_eq!(read_cookie(h, "bad name"), None);
        assert_eq!(read_cookie(None, "a"), None);
    }

    /// As `new Headers()` joins what is appended to it.
    #[test]
    fn a_header_on_several_lines_is_one() {
        let mut headers = HeaderMap::new();
        for (name, value) in [
            ("cookie", "a=1"),
            ("x-tag", "one"),
            ("host", "a.test"),
            ("cookie", "b=2"),
            ("x-tag", "two"),
            ("host", "b"),
        ] {
            headers.append(name, HeaderValue::from_static(value));
        }
        one_line_each(&mut headers);
        assert_eq!(
            (&headers["cookie"], &headers["x-tag"]),
            (&"a=1; b=2".parse().unwrap(), &"one, two".parse().unwrap())
        );
        assert_eq!(headers["host"], "a.test");
        assert_eq!(headers.get_all("cookie").iter().count(), 1);
    }

    #[test]
    fn vary_etag_and_ids() {
        assert_eq!(vary_with(None, "Accept").as_deref(), Some("Accept"));
        assert_eq!(vary_with(Some("Origin"), "accept").as_deref(), Some("Origin, accept"));
        assert_eq!(vary_with(Some("origin, Accept"), "accept"), None);
        assert_eq!(vary_with(Some("*"), "accept"), None);
        let mut headers = HeaderMap::new();
        for line in ["Cookie", "Accept-Language, origin"] {
            headers.append("vary", HeaderValue::from_static(line));
        }
        for field in ["accept-encoding", "Origin", "cookie"] {
            add_vary(&mut headers, field);
        }
        let lines: Vec<&HeaderValue> = headers.get_all("vary").iter().collect();
        assert_eq!(lines, ["Cookie, Accept-Language, origin, accept-encoding"]);
        assert!(none_match(Some(r#"W/"a", "b""#), r#""a""#));
        assert!(none_match(Some("*"), r#"W/"x""#));
        assert!(!none_match(Some(r#""b""#), r#"W/"a""#));
        assert!(!none_match(None, r#""a""#));
        assert!(is_request_id("req_1.a:b-c"));
        assert!(!is_request_id("") && !is_request_id("a b") && !is_request_id(&"a".repeat(129)));
        assert_eq!(status_title(422), "Unprocessable Content");
        assert_eq!(status_title(299), "Error");
    }

    #[test]
    fn retry_after_waits_as_the_ts_runtime_does() {
        let all: serde_json::Value = serde_json::from_str(include_str!("../tests/fixtures/retry-after.json"))
            .expect("fixtures/retry-after.json");
        let now = all["now"].as_u64().unwrap();
        for c in all["cases"].as_array().unwrap() {
            assert_eq!(retry_after(c["value"].as_str(), now), c["ms"].as_u64(), "{c}");
        }
        assert_eq!(retry_after(Some("99999999999999999999999"), now), Some(u64::MAX));
    }
}
