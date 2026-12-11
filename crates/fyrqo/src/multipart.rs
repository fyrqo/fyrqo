//! `multipart/form-data` text fields (RFC 7578), as `request.formData()` gives them in TS: name
//! and value of every part without a `filename`. File parts are skipped, as a `route()` body
//! keeps only the string fields of a form.

/// The `boundary` parameter of a `multipart/form-data` content type, unquoted.
pub fn boundary(content_type: &str) -> Option<String> {
    let (kind, params) = content_type.split_once(';')?;
    if !kind.trim().eq_ignore_ascii_case("multipart/form-data") {
        return None;
    }
    params.split(';').find_map(|p| {
        let (k, v) = p.split_once('=')?;
        if !k.trim().eq_ignore_ascii_case("boundary") {
            return None;
        }
        let v = v.trim();
        let v = v.strip_prefix('"').and_then(|v| v.strip_suffix('"')).unwrap_or(v);
        (!v.is_empty() && v.len() <= 70).then(|| v.to_string())
    })
}

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from > hay.len() {
        return None;
    }
    hay[from..].windows(needle.len()).position(|w| w == needle).map(|i| i + from)
}

/// A `name="…"` or `filename="…"` parameter of a `Content-Disposition` header.
fn param(disposition: &str, key: &str) -> Option<String> {
    disposition.split(';').skip(1).find_map(|p| {
        let (k, v) = p.split_once('=')?;
        if !k.trim().eq_ignore_ascii_case(key) {
            return None;
        }
        let v = v.trim();
        Some(v.strip_prefix('"').and_then(|v| v.strip_suffix('"')).unwrap_or(v).to_string())
    })
}

/// The text fields of a multipart body, in order; `None` if it is not one (no opening boundary).
pub fn text_fields(body: &[u8], boundary: &str) -> Option<Vec<(String, String)>> {
    let delimiter = format!("--{boundary}");
    let delimiter = delimiter.as_bytes();
    let mut at = find(body, delimiter, 0)? + delimiter.len();
    let mut fields = Vec::new();
    loop {
        // `--` after a delimiter closes the body.
        if body.get(at..at + 2) == Some(b"--") {
            break;
        }
        let start = find(body, b"\r\n", at)? + 2;
        let head_end = find(body, b"\r\n\r\n", start)?;
        let next = find(body, delimiter, head_end + 4)?;
        // The part's content ends with the CRLF before the next delimiter.
        let content_end = next.checked_sub(2).filter(|&e| e >= head_end + 4 && body.get(e..next) == Some(b"\r\n"));
        let content = &body[head_end + 4..content_end.unwrap_or(next)];
        let head = String::from_utf8_lossy(&body[start..head_end]);
        let disposition = head
            .split("\r\n")
            .find_map(|line| line.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("content-disposition")))
            .map(|(_, v)| v.trim().to_string());
        if let Some(d) = disposition
            && let Some(name) = param(&d, "name")
            && param(&d, "filename").is_none()
        {
            fields.push((name, String::from_utf8_lossy(content).into_owned()));
        }
        at = next + delimiter.len();
    }
    Some(fields)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_fields_without_files() {
        let ty = "multipart/form-data; boundary=\"----x1\"";
        let b = boundary(ty).unwrap();
        assert_eq!(b, "----x1");
        let body = "------x1\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nHello\r\nworld\r\n\
                    ------x1\r\nContent-Disposition: form-data; name=\"avatar\"; filename=\"a.png\"\r\n\
                    Content-Type: image/png\r\n\r\n\u{1}PNG\r\n\
                    ------x1\r\ncontent-disposition: form-data; name=\"n\"\r\n\r\n42\r\n------x1--\r\n";
        assert_eq!(
            text_fields(body.as_bytes(), &b),
            Some(vec![("title".into(), "Hello\r\nworld".into()), ("n".into(), "42".into())])
        );
        assert_eq!(boundary("application/x-www-form-urlencoded"), None);
        assert_eq!(text_fields(b"no boundary here", &b), None);
        // Truncated: no closing delimiter is not a panic.
        assert_eq!(text_fields(b"------x1\r\nContent-Disposition: form-data; name=\"a\"\r\n\r\nx", &b), None);
    }
}
