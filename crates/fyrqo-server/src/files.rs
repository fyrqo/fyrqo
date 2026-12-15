//! Static files, with the same rules as `@fyrqo/serve`: pretty URLs, hashed assets cached
//! forever, ETag / Last-Modified with 304, ranges with 206/416, no traversal or dotfiles.

use crate::options::StaticOptions;
use bytes::Bytes;
use futures_util::StreamExt;
use fyrqo::defaults as d;
use fyrqo::{Body, Response};
use http::{HeaderMap, HeaderValue, Method, StatusCode};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;
use tokio::io::{AsyncReadExt, AsyncSeekExt};

fn media_type(ext: &str) -> &'static str {
    match ext {
        ".html" | ".htm" => "text/html; charset=utf-8",
        ".js" | ".mjs" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" | ".map" => "application/json",
        ".webmanifest" => "application/manifest+json",
        ".xml" => "application/xml",
        ".txt" => "text/plain; charset=utf-8",
        ".md" => "text/markdown; charset=utf-8",
        ".csv" => "text/csv; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".avif" => "image/avif",
        ".ico" => "image/x-icon",
        ".woff" => "font/woff",
        ".woff2" => "font/woff2",
        ".ttf" => "font/ttf",
        ".otf" => "font/otf",
        ".wasm" => "application/wasm",
        ".pdf" => "application/pdf",
        ".zip" => "application/zip",
        ".mp4" => "video/mp4",
        ".webm" => "video/webm",
        ".mp3" => "audio/mpeg",
        ".ogg" => "audio/ogg",
        ".wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

fn extension(path: &str) -> String {
    let slash = path.rfind('/').map_or(0, |i| i + 1);
    path[slash..].rfind('.').map(|i| path[slash + i..].to_ascii_lowercase()).unwrap_or_default()
}

fn radix36(mut n: u64) -> String {
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        let d = u8::try_from(n % 36).unwrap_or(0);
        out.push(if d < 10 { b'0' + d } else { b'a' + d - 10 });
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// `W/"size-mtime"` in base 36, exactly like `@fyrqo/serve`.
/// RFC 9110 §13.1.5: `If-Range` holds for a strong ETag equal to this file's (a weak one never
/// does), or for a date equal to its `Last-Modified`.
pub fn if_range_holds(value: &str, tag: &str, mtime_ms: u64) -> bool {
    let v = value.trim();
    if v.starts_with("W/") {
        return false;
    }
    if v.starts_with('"') {
        return !tag.starts_with("W/") && v == tag;
    }
    parse_http_date(v).is_some_and(|secs| secs == mtime_ms / 1000)
}

pub fn file_etag(size: u64, mtime_ms: u64) -> String {
    format!("W/\"{}-{}\"", radix36(size), radix36(mtime_ms))
}

/// A single `bytes=` range: `Ok(None)` = whole file, `Err(())` = 416.
#[allow(clippy::result_unit_err)]
pub fn parse_range(header: &str, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some(spec) = header.trim().strip_prefix("bytes=") else { return Ok(None) };
    if spec.contains(',') {
        return Ok(None);
    }
    let Some((a, b)) = spec.split_once('-') else { return Ok(None) };
    let (a, b) = (a.trim(), b.trim());
    if !a.bytes().all(|c| c.is_ascii_digit()) || !b.bytes().all(|c| c.is_ascii_digit()) {
        return Ok(None);
    }
    if a.is_empty() && b.is_empty() {
        return Ok(None);
    }
    if a.is_empty() {
        let suffix = digits(b)?;
        if suffix == 0 {
            return Err(());
        }
        return Ok(Some((size.saturating_sub(suffix), size.saturating_sub(1))));
    }
    let start = digits(a)?;
    let end = if b.is_empty() { size.saturating_sub(1) } else { digits(b)?.min(size.saturating_sub(1)) };
    if start >= size || end < start {
        return Err(());
    }
    Ok(Some((start, end)))
}

/// A decimal number of a Range header, saturating: a value past u64 is past any file, as in TS.
fn digits(s: &str) -> Result<u64, ()> {
    if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) {
        return Err(());
    }
    Ok(s.parse().unwrap_or(u64::MAX))
}

/// Parses an HTTP date (IMF-fixdate) into seconds since the epoch.
fn parse_http_date(s: &str) -> Option<u64> {
    let parts: Vec<&str> = s.split_whitespace().collect();
    if parts.len() != 6 {
        return None;
    }
    let day: u64 = parts[1].parse().ok().filter(|d| (1..=31).contains(d))?;
    let month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        .iter()
        .position(|m| *m == parts[2])? as u64
        + 1;
    // In range, so the arithmetic below cannot overflow on a hostile `If-Modified-Since`.
    let year: i64 = parts[3].parse().ok().filter(|y| (1970..=9999).contains(y))?;
    let hms: Vec<u64> = parts[4].split(':').filter_map(|p| p.parse().ok()).collect();
    if hms.len() != 3 || hms[0] > 23 || hms[1] > 59 || hms[2] > 60 {
        return None;
    }
    let days = days_from_civil(year, month, day);
    Some(u64::try_from(days).ok()? * 86400 + hms[0] * 3600 + hms[1] * 60 + hms[2])
}

fn days_from_civil(y: i64, m: u64, d: u64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    #[allow(clippy::cast_possible_wrap)]
    let (m, d) = (m as i64, d as i64);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Formats seconds since the epoch as an HTTP date.
pub fn http_date(secs: u64) -> String {
    let days = i64::try_from(secs / 86400).unwrap_or(0);
    let rem = secs % 86400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    let weekday = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][usize::try_from(days.rem_euclid(7)).unwrap_or(0)];
    let month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        [usize::try_from(m - 1).unwrap_or(0)];
    format!("{weekday}, {d:02} {month} {y} {:02}:{:02}:{:02} GMT", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// The route path of a prerendered page's file: `/about.html` → `/about`, `/blog/index.html` → `/blog`.
fn page_path(file: &str, index: Option<&str>) -> String {
    let path = match index {
        Some(i) if file.ends_with(&format!("/{i}")) => &file[..file.len() - i.len()],
        _ => file,
    };
    let path = path.strip_suffix(".html").unwrap_or(path);
    let path = if path.len() > 1 { path.strip_suffix('/').unwrap_or(path) } else { path };
    if path.is_empty() { "/".to_string() } else { path.to_string() }
}

/// Serves a file for this request, or `None` for the app to handle. `path` is the request's, still encoded; `search`
/// its query string (`?a=1`, or empty).
pub async fn serve_static(
    method: &Method,
    path: &str,
    search: &str,
    headers: &HeaderMap,
    options: &StaticOptions,
    served: &(dyn Fn(&str) -> bool + Sync),
) -> Option<Response> {
    if method != Method::GET && method != Method::HEAD {
        return None;
    }
    let mut pathname = fyrqo::router::decode_uri_component(path).ok()?;
    if pathname.contains('\0') || pathname.contains('\\') {
        return None;
    }
    // `app.trailingSlash`: a slash the app redirects goes to it; `always` and `ignore` find `/about/`'s page by
    // `/about`, and `always` sends a page asked for without its slash to the URL with it.
    let mode = fyrqo::paths::slash_mode(options.trailing_slash);
    let slash = fyrqo::paths::trailing_slash(&pathname, mode);
    let page = match &slash {
        Some(fyrqo::paths::Slash::Redirect(_)) if pathname.ends_with('/') => return None,
        Some(fyrqo::paths::Slash::Path(p)) => {
            pathname = p.clone();
            true
        }
        _ => false,
    };
    let add_slash = matches!(slash, Some(fyrqo::paths::Slash::Redirect(_)));
    if !options.dotfiles.unwrap_or(d::STATIC_DOTFILES) && pathname.contains("/.") {
        return None;
    }
    let index = match &options.index {
        Some(fyrqo::spec::Toggle::Off) => None,
        Some(fyrqo::spec::Toggle::On(s)) => Some(s.clone()),
        None => Some(d::INDEX_FILE.to_string()),
    };
    let candidates: Vec<String> = if pathname == "/" {
        index.as_ref().map(|i| vec![format!("/{i}")]).unwrap_or_default()
    } else if !extension(&pathname).is_empty() || !options.html_extension.unwrap_or(d::STATIC_HTML_EXTENSION) {
        if page { Vec::new() } else { vec![pathname.clone()] }
    } else if page {
        vec![format!("{pathname}.html")]
    } else {
        vec![format!("{pathname}.html"), pathname.clone()]
    };
    let root = PathBuf::from(options.dir.as_deref().filter(|d| !d.is_empty())?);
    for candidate in candidates {
        let rel = Path::new(candidate.trim_start_matches('/'));
        if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
            return None;
        }
        // A prerendered page is a route: one the deployment's lists leave out is not served (the app answers 404).
        if candidate.ends_with(".html") && !served(&page_path(&candidate, index.as_deref())) {
            return None;
        }
        let full = root.join(rel);
        let Ok(meta) = tokio::fs::metadata(&full).await else { continue };
        if !meta.is_file() {
            continue;
        }
        // `always`: a page asked for without its slash goes to the URL with it (files stay where they are), the path
        // as the request wrote it (still encoded).
        if add_slash && candidate != pathname {
            let mut r = http::Response::new(Body::Empty);
            *r.status_mut() = StatusCode::PERMANENT_REDIRECT;
            let to = format!("{}/{search}", fyrqo::url::local_path(path));
            if let Ok(v) = HeaderValue::from_str(&to) {
                r.headers_mut().insert(http::header::LOCATION, v);
            }
            return Some(r);
        }
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(0));
        return Some(respond(method, &full, meta.len(), mtime, &pathname, headers, options).await);
    }
    None
}

async fn respond(
    method: &Method,
    path: &Path,
    size: u64,
    mtime: u64,
    pathname: &str,
    req: &HeaderMap,
    o: &StaticOptions,
) -> Response {
    let ext = extension(&path.to_string_lossy());
    let prefix = o.immutable_prefix.as_deref().unwrap_or(d::ASSETS_PREFIX);
    // Each validator can be turned off (`server.static.etag`, `lastModified`): then its header is not sent and its
    // request header is not answered.
    let tag = o.etag.unwrap_or(d::STATIC_ETAG).then(|| file_etag(size, mtime));
    let dated = o.last_modified.unwrap_or(d::STATIC_LAST_MODIFIED);
    let mut h = HeaderMap::new();
    let set = |h: &mut HeaderMap, k: &'static str, v: &str| {
        if let Ok(v) = HeaderValue::from_str(v) {
            h.insert(k, v);
        }
    };
    set(&mut h, "content-type", o.types.get(&ext).map_or(media_type(&ext), String::as_str));
    let cc = if pathname.starts_with(prefix) {
        o.immutable_cache_control.as_deref().unwrap_or(d::CACHE_IMMUTABLE)
    } else {
        o.cache_control.as_deref().unwrap_or(d::CACHE_REVALIDATE)
    };
    set(&mut h, "cache-control", cc);
    if let Some(tag) = &tag {
        set(&mut h, "etag", tag);
    }
    if dated {
        set(&mut h, "last-modified", &http_date(mtime / 1000));
    }
    // `security` and `headers` from the config; the cache-control above is a default they may replace.
    if let Some(rules) = &o.headers {
        fyrqo::headers::apply_header_rules(&mut h, pathname, rules, &["cache-control"]);
    }
    let get = |k: &str| req.get(k).and_then(|v| v.to_str().ok());
    let inm = tag.as_deref().and_then(|t| get("if-none-match").map(|inm| (inm, t)));
    let unchanged = match (inm, get("if-modified-since").filter(|_| dated)) {
        (Some((inm, tag)), _) => fyrqo::http_rules::none_match(Some(inm), tag),
        (None, Some(ims)) => parse_http_date(ims).is_some_and(|since| mtime / 1000 <= since),
        _ => false,
    };
    let build = |status: u16, body: Body, h: HeaderMap| {
        let mut r = http::Response::new(body);
        *r.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
        *r.headers_mut() = h;
        r
    };
    if unchanged {
        return build(304, Body::Empty, h);
    }
    let ranges = o.ranges.unwrap_or(d::STATIC_RANGES);
    if ranges {
        set(&mut h, "accept-ranges", "bytes");
    }
    // Ranges are for GET only (RFC 9110 §14.2): HEAD describes the whole file.
    let range_header = if ranges && method == Method::GET { get("range") } else { None };
    // If-Range: only honour the range when the client's copy is this version.
    let if_range = get("if-range");
    // Against the validators that are on: one that is off never holds, so the whole file is sent.
    let holds = |ir: &str| {
        let v = ir.trim_start();
        if v.starts_with("W/") || v.starts_with('"') {
            tag.as_deref().is_some_and(|t| if_range_holds(ir, t, mtime))
        } else {
            dated && if_range_holds(ir, "", mtime)
        }
    };
    let range = match range_header {
        Some(r) if if_range.is_none_or(holds) => parse_range(r, size),
        _ => Ok(None),
    };
    let Ok(range) = range else {
        set(&mut h, "content-range", &format!("bytes */{size}"));
        return build(416, Body::Empty, h);
    };
    let (start, end) = range.unwrap_or((0, size.saturating_sub(1)));
    let len = if size == 0 { 0 } else { end - start + 1 };
    set(&mut h, "content-length", &len.to_string());
    if range.is_some() {
        set(&mut h, "content-range", &format!("bytes {start}-{end}/{size}"));
    }
    let status = if range.is_some() { 206 } else { 200 };
    if method == Method::HEAD || len == 0 {
        return build(status, Body::Empty, h);
    }
    build(status, file_body(path.to_path_buf(), start, len).await, h)
}

/// Small files are read at once; larger ones stream.
async fn file_body(path: PathBuf, start: u64, len: u64) -> Body {
    const SMALL: u64 = 64 * 1024;
    let Ok(mut file) = tokio::fs::File::open(&path).await else { return Body::Empty };
    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return Body::Empty;
    }
    if len <= SMALL {
        let mut buf = vec![0; usize::try_from(len).unwrap_or(0)];
        return match file.read_exact(&mut buf).await {
            Ok(_) => Body::Full(Bytes::from(buf)),
            Err(_) => Body::Empty,
        };
    }
    let stream =
        tokio_util::io::ReaderStream::new(file.take(len)).map(|r| r.map_err(|e| Box::new(e) as fyrqo::body::BoxError));
    Body::stream(stream)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn if_range_compares_strongly_or_by_exact_date() {
        let tag = file_etag(10, 1_700_000_000_123);
        assert!(!if_range_holds(&tag, &tag, 1_700_000_000_123));
        assert!(!if_range_holds("\"abc\"", &tag, 1_700_000_000_123));
        assert!(if_range_holds("\"abc\"", "\"abc\"", 0));
        let lm = http_date(1_700_000_000);
        assert!(if_range_holds(&lm, &tag, 1_700_000_000_123));
        assert!(!if_range_holds(&http_date(1_699_999_999), &tag, 1_700_000_000_123));
        assert!(!if_range_holds("yesterday", &tag, 1_700_000_000_123));
    }

    #[test]
    fn helpers_match_the_ts_server() {
        assert_eq!(file_etag(10, 1000), "W/\"a-rs\"");
        assert_eq!(parse_range("bytes=-0", 10), Err(()));
        assert_eq!(parse_range("bytes=5-2", 10), Err(()));
        assert_eq!(parse_range("bytes=-", 10), Ok(None));
        assert_eq!(parse_range("items=0-1", 10), Ok(None));
        assert_eq!(parse_range("bytes=-20", 10), Ok(Some((0, 9))));
        assert_eq!(parse_range("bytes=2-5", 10), Ok(Some((2, 5))));
        assert_eq!(parse_range("bytes=0-1,4-5", 10), Ok(None));
        // Past u64: past any file, clamped as in TS (it was a 416).
        assert_eq!(parse_range("bytes=2-99999999999999999999999", 10), Ok(Some((2, 9))));
        assert_eq!(parse_range("bytes=-99999999999999999999999", 10), Ok(Some((0, 9))));
        assert_eq!(parse_range("bytes=99999999999999999999999-", 10), Err(()));
        assert_eq!(http_date(1_767_225_600), "Thu, 01 Jan 2026 00:00:00 GMT");
        assert_eq!(parse_http_date("Thu, 01 Jan 2026 00:00:00 GMT"), Some(1_767_225_600));
        // Out of range parts are not a date (they overflowed in debug builds).
        assert_eq!(parse_http_date("Thu, 99999999999999999 Jan 2026 00:00:00 GMT"), None);
        assert_eq!(parse_http_date("Thu, 01 Jan 2026 99999999999999999:00:00 GMT"), None);
        assert_eq!(parse_http_date("Thu, 01 Jan 9223372036854775807 00:00:00 GMT"), None);
    }
}
