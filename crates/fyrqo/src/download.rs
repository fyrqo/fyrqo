//! Shared HTTP representation validators and byte ranges for static and dynamic files.
/// A weak ETag from a body: its UTF-16 length and 32-bit FNV-1a over UTF-16 code units, so
/// the TS and Rust runtimes tag the same page identically.
pub fn etag(body: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    let mut len: u64 = 0;
    for unit in body.encode_utf16() {
        h = (h ^ u32::from(unit)).wrapping_mul(0x0100_0193);
        len += 1;
    }
    format!("W/\"{}-{}\"", radix36(len), radix36(u64::from(h)))
}

/// The ETag of a buffered body: [`etag`] of its text when it is UTF-8, else FNV-1a over the bytes, one unit each,
/// so binary bodies (a codec's) that differ never share a tag. As `etagOf` on the TS runtime.
pub fn etag_bytes(body: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(body) {
        return etag(text);
    }
    let mut h: u32 = 0x811c_9dc5;
    for b in body {
        h = (h ^ u32::from(*b)).wrapping_mul(0x0100_0193);
    }
    format!("W/\"{}-{}\"", radix36(body.len() as u64), radix36(u64::from(h)))
}

fn radix36(mut n: u64) -> String {
    if n == 0 {
        return "0".into();
    }
    let mut digits = Vec::new();
    while n > 0 {
        let d = u8::try_from(n % 36).unwrap_or(0);
        digits.push(if d < 10 { b'0' + d } else { b'a' + d - 10 });
        n /= 36;
    }
    digits.reverse();
    String::from_utf8(digits).unwrap_or_default()
}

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
    let Some((unit, spec)) = header.trim().split_once('=') else { return Ok(None) };
    if !unit.eq_ignore_ascii_case("bytes") {
        return Ok(None);
    }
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
        if size == 0 || suffix == 0 {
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

/// Parses IMF-fixdate and the obsolete RFC 850 and asctime forms accepted by HTTP recipients.
pub fn parse_http_date(s: &str) -> Option<u64> {
    let parts: Vec<_> = s.split_whitespace().collect();
    let (day, month, year, time) = match parts.as_slice() {
        [weekday, day, month, year, time, "GMT"] if weekday.ends_with(',') && year.len() == 4 => {
            (*day, *month, year.parse::<i64>().ok()?, *time)
        }
        [weekday, date, time, "GMT"] if weekday.ends_with(',') => {
            let (day, rest) = date.split_once('-')?;
            let (month, year) = rest.split_once('-')?;
            if year.len() != 2 || !year.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            // Match the two-digit year pivot of Date.parse on the JS runtime.
            let n = year.parse::<i64>().ok()?;
            (day, month, n + if n < 50 { 2000 } else { 1900 }, *time)
        }
        [_, month, day, time, year] if year.len() == 4 => (*day, *month, year.parse::<i64>().ok()?, *time),
        _ => return None,
    };
    let day = day.parse::<u64>().ok().filter(|d| (1..=31).contains(d))?;
    let month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        .iter()
        .position(|m| *m == month)? as u64
        + 1;
    // Bound arithmetic on untrusted conditional request headers.
    if !(1970..=9999).contains(&year) {
        return None;
    }
    let (hour, tail) = time.split_once(':')?;
    let (minute, second) = tail.split_once(':')?;
    let hour = hour.parse::<u64>().ok().filter(|n| *n <= 23)?;
    let minute = minute.parse::<u64>().ok().filter(|n| *n <= 59)?;
    let second = second.parse::<u64>().ok().filter(|n| *n <= 60)?;
    let days = days_from_civil(year, month, day);
    Some(u64::try_from(days).ok()? * 86400 + hour * 3600 + minute * 60 + second)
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

use crate::defaults::CONTENT_TYPE_OPTIONS;
use crate::{Body, Ctx, Response, Value};
use bytes::Bytes;
use http::{HeaderValue, Method, StatusCode, header};

/// The portable endpoint helper. Compiled responses carry bytes, and byte ranges are slices of those bytes.
pub fn file(ctx: &Ctx, mut response: Response, options: &Value) -> Response {
    if response.status() != StatusCode::OK {
        return response;
    }
    // A file can hold anything: the browser keeps to the type it is sent with. The app's own value stays.
    let headers = response.headers_mut();
    headers.entry(header::X_CONTENT_TYPE_OPTIONS).or_insert(HeaderValue::from_static(CONTENT_TYPE_OPTIONS));
    if headers.contains_key(header::CONTENT_ENCODING) {
        return response;
    }
    let data = match response.body() {
        Body::Empty => Bytes::new(),
        Body::Full(bytes) => bytes.clone(),
        Body::Stream(_) | Body::Trailers(_) => return response,
    };
    let size = data.len() as u64;
    let headers = response.headers_mut();
    let modified = match options.get("lastModified") {
        Value::Number(ms) if ms.is_finite() && ms >= 0. => {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            let ms = ms as u64;
            if let Ok(v) = HeaderValue::from_str(&http_date(ms / 1000)) {
                headers.insert(header::LAST_MODIFIED, v);
            }
            Some(ms)
        }
        _ => {
            headers.get(header::LAST_MODIFIED).and_then(|v| v.to_str().ok()).and_then(parse_http_date).map(|s| s * 1000)
        }
    };
    let tag = options
        .get("etag")
        .as_str()
        .map(str::to_owned)
        .or_else(|| headers.get(header::ETAG).and_then(|v| v.to_str().ok()).map(str::to_owned))
        .unwrap_or_else(|| modified.map_or_else(|| etag_bytes(&data), |ms| file_etag(size, ms)));
    if let Some(v) = crate::response::header_value(&tag) {
        headers.insert(header::ETAG, v);
    }
    headers.remove(header::CONTENT_LENGTH);
    let empty = |mut res: Response, status: StatusCode| {
        *res.status_mut() = status;
        *res.body_mut() = Body::Empty;
        res
    };
    let unchanged = match ctx.header("if-none-match") {
        Some(s) => crate::http_rules::none_match(Some(s), &tag),
        None => ctx
            .header("if-modified-since")
            .and_then(parse_http_date)
            .zip(modified)
            .is_some_and(|(s, ms)| ms / 1000 <= s),
    };
    if matches!(ctx.method, Method::GET | Method::HEAD) && unchanged {
        // Keep the length a GET would send so the compressor can select the same representation.
        headers.insert(header::CONTENT_LENGTH, HeaderValue::from(size));
        return empty(response, StatusCode::NOT_MODIFIED);
    }
    if options.get("range").truthy() {
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        let holds = ctx.header("if-range").is_none_or(|s| {
            (s.trim().starts_with('"') || modified.is_some()) && if_range_holds(s, &tag, modified.unwrap_or(0))
        });
        if ctx.method == Method::GET
            && holds
            && let Some(range) = ctx.header("range")
        {
            match parse_range(range, size) {
                Err(()) => {
                    if let Ok(v) = HeaderValue::from_str(&format!("bytes */{size}")) {
                        headers.insert(header::CONTENT_RANGE, v);
                    }
                    return empty(response, StatusCode::RANGE_NOT_SATISFIABLE);
                }
                Ok(Some((start, end))) => {
                    if let Ok(v) = HeaderValue::from_str(&format!("bytes {start}-{end}/{size}")) {
                        headers.insert(header::CONTENT_RANGE, v);
                    }
                    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(end - start + 1));
                    *response.status_mut() = StatusCode::PARTIAL_CONTENT;
                    if let (Ok(a), Ok(b)) = (usize::try_from(start), usize::try_from(end)) {
                        *response.body_mut() = Body::Full(data.slice(a..=b));
                    }
                    return response;
                }
                Ok(None) => {}
            }
        }
    }
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(size));
    if ctx.method == Method::HEAD {
        *response.body_mut() = Body::Empty;
    }
    response
}

#[cfg(test)]
mod date_tests {
    use super::parse_http_date;

    #[test]
    fn all_http_date_forms_are_equivalent() {
        let expected = Some(784_111_777);
        assert_eq!(parse_http_date("Sun, 06 Nov 1994 08:49:37 GMT"), expected);
        assert_eq!(parse_http_date("Sunday, 06-Nov-94 08:49:37 GMT"), expected);
        assert_eq!(parse_http_date("Sun Nov  6 08:49:37 1994"), expected);
        assert_eq!(parse_http_date("Sun, 06 Nov 1994 08:49:x:37 GMT"), None);
    }
}
