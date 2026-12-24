//! `multipart/form-data` bodies (RFC 7578), as `request.formData()` reads them in TS: every part
//! with its name; a part with a `filename` is a file. A part's content is a slice of the body, never
//! a copy, so a form holds no more than the body the server's limit let in.

use bytes::Bytes;
use std::ops::Range;

/// One part of a multipart body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Part {
    pub name: String,
    /// The `filename` of a file part (it may be empty); `None` for a text field.
    pub filename: Option<String>,
    /// The part's own `Content-Type` header, as sent.
    pub content_type: Option<String>,
    /// The part's bytes: a slice of the body.
    pub content: Bytes,
}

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
        (!v.is_empty() && v.len() <= 70 && v.bytes().all(|b| (32..=126).contains(&b))).then(|| v.to_string())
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
    let mut rest = disposition;
    while let Some((_, args)) = rest.split_once(';') {
        let (k, after) = args.split_once('=')?;
        let value = after.trim_start();
        let mut text = String::new();
        let mut chars = value.chars();
        if value.starts_with('"') {
            chars.next();
            loop {
                match chars.next()? {
                    '\\' if chars.as_str().starts_with('"') => text.push(chars.next()?),
                    '"' => break,
                    c => text.push(c),
                }
            }
            rest = chars.as_str();
        } else {
            let i = value.find(';').unwrap_or(value.len());
            text.push_str(value[..i].trim());
            rest = &value[i..];
        }
        if k.trim().eq_ignore_ascii_case(key) {
            return Some(text);
        }
    }
    None
}

/// A header of a part, by name.
fn header(head: &str, name: &str) -> Option<String> {
    head.split("\r\n")
        .find_map(|line| line.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case(name)))
        .map(|(_, v)| v.trim().to_string())
}

impl Part {
    pub(crate) fn field(self, read_at: f64) -> (String, crate::js::Value) {
        use crate::js::Value;
        let value = match self.filename {
            Some(name) => Value::File(std::sync::Arc::new(crate::js::File {
                name,
                content_type: self.content_type.map_or_else(|| "text/plain".into(), |t| t.to_ascii_lowercase()),
                last_modified: read_at,
                bytes: self.content,
            })),
            None => Value::str(String::from_utf8_lossy(&self.content)),
        };
        (self.name, value)
    }
}

enum Step {
    Start,
    Headers(usize),
    Data(usize, Part),
    Done,
}

/// A prefix parser. It holds offsets only. Files returned by finish share their backing storage.
pub(crate) struct Scan {
    marker: Vec<u8>,
    at: usize,
    step: Step,
    fields: Vec<(Part, Range<usize>)>,
}

impl Scan {
    pub(crate) fn new(boundary: &str) -> Self {
        Self { marker: format!("\r\n--{boundary}").into_bytes(), at: 0, step: Step::Start, fields: Vec::new() }
    }

    fn delimiter(&mut self, body: &[u8], first: bool) -> Option<(usize, usize, bool)> {
        while self.at < body.len() {
            let marker = if first && self.at == 0 { &self.marker[2..] } else { &self.marker[..] };
            let rest = &body[self.at..];
            if rest.len() < marker.len() + 2
                && rest[..rest.len().min(marker.len())].iter().zip(marker).all(|(a, b)| a == b)
            {
                return None;
            }
            if let Some(tail) = rest.strip_prefix(marker) {
                let last = tail.starts_with(b"--");
                if last || tail.starts_with(b"\r\n") {
                    return Some((self.at, self.at + marker.len() + 2, last));
                }
            }
            self.at += 1;
            self.at += body[self.at..].iter().position(|b| *b == b'\r').unwrap_or(body.len() - self.at);
        }
        None
    }

    /// Advance through any complete parts, then check even a partially received file.
    pub(crate) fn feed(&mut self, body: &[u8], mut check: impl FnMut(&Part, usize, bool) -> bool) -> bool {
        let cap = crate::defaults::MULTIPART_HEADERS as usize;
        loop {
            if let Step::Headers(start) = self.step {
                let Some(end) = find(body, b"\r\n\r\n", self.at) else {
                    self.at = body.len().saturating_sub(3).max(start);
                    return self.at - start <= cap;
                };
                if end - start > cap {
                    return false;
                }
                let text = String::from_utf8_lossy(&body[start..end]);
                let Some(disp) = header(&text, "content-disposition") else { return false };
                if !disp.split(';').next().is_some_and(|s| s.trim().eq_ignore_ascii_case("form-data")) {
                    return false;
                }
                let Some(name) = param(&disp, "name") else { return false };
                let part = Part {
                    name,
                    filename: param(&disp, "filename"),
                    content_type: header(&text, "content-type"),
                    content: Bytes::new(),
                };
                self.at = end + 4;
                self.step = Step::Data(self.at, part);
            }
            if matches!(self.step, Step::Done) {
                return true;
            }
            let first = matches!(self.step, Step::Start);
            let Some((end, next, last)) = self.delimiter(body, first) else {
                return match &self.step {
                    Step::Data(start, part) => check(part, self.at - start, false),
                    _ => self.at <= cap,
                };
            };
            if first && end > cap {
                return false;
            }
            let step = std::mem::replace(&mut self.step, if last { Step::Done } else { Step::Headers(next) });
            if let Step::Data(start, part) = step {
                if !check(&part, end - start, true) {
                    return false;
                }
                self.fields.push((part, start..end));
            }
            self.at = next;
        }
    }

    pub(crate) fn finish(self, body: &Bytes) -> Option<Vec<Part>> {
        matches!(self.step, Step::Done).then(|| self.complete(body))
    }

    /// The parts that were read to their end.
    pub(crate) fn complete(self, body: &Bytes) -> Vec<Part> {
        self.fields.into_iter().map(|(part, range)| Part { content: body.slice(range), ..part }).collect()
    }
}

fn walk(body: &[u8], boundary: &str) -> Option<Vec<(Part, Range<usize>)>> {
    let mut scan = Scan::new(boundary);
    (scan.feed(body, |_, _, _| true) && matches!(scan.step, Step::Done)).then_some(scan.fields)
}

/// Every named part of a multipart body, in order, text fields and files; `None` if it is not one.
/// The contents are slices of `body`: nothing is copied.
pub fn parts(body: &Bytes, boundary: &str) -> Option<Vec<Part>> {
    let found = walk(body, boundary)?;
    Some(found.into_iter().map(|(part, content)| Part { content: body.slice(content), ..part }).collect())
}

/// The text fields of a multipart body, in order, without its files (a `route()` body keeps only the
/// string fields of a form, in TS too); `None` if it is not one.
pub fn text_fields(body: &[u8], boundary: &str) -> Option<Vec<(String, String)>> {
    let found = walk(body, boundary)?;
    Some(
        found
            .into_iter()
            .filter(|(part, _)| part.filename.is_none())
            .map(|(part, content)| (part.name, String::from_utf8_lossy(&body[content]).into_owned()))
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const BODY: &str = "------x1\r\nContent-Disposition: form-data; name=\"title\"\r\n\r\nHello\r\nworld\r\n\
                        ------x1\r\nContent-Disposition: form-data; name=\"avatar\"; filename=\"a.png\"\r\n\
                        Content-Type: image/png\r\n\r\n\u{1}PNG\r\n\
                        ------x1\r\ncontent-disposition: form-data; name=\"n\"\r\n\r\n42\r\n------x1--\r\n";

    #[test]
    fn text_fields_without_files() {
        let ty = "multipart/form-data; boundary=\"----x1\"";
        let b = boundary(ty).unwrap();
        assert_eq!(b, "----x1");
        assert_eq!(
            text_fields(BODY.as_bytes(), &b),
            Some(vec![("title".into(), "Hello\r\nworld".into()), ("n".into(), "42".into())])
        );
        assert_eq!(boundary("application/x-www-form-urlencoded"), None);
        assert_eq!(text_fields(b"no boundary here", &b), None);
        // Truncated: no closing delimiter is not a panic.
        assert_eq!(text_fields(b"------x1\r\nContent-Disposition: form-data; name=\"a\"\r\n\r\nx", &b), None);
    }

    #[test]
    fn parts_keep_files() {
        let body = Bytes::from(BODY);
        let found = parts(&body, "----x1").unwrap();
        let summary: Vec<_> = found
            .iter()
            .map(|p| (p.name.as_str(), p.filename.as_deref(), p.content_type.as_deref(), &p.content[..]))
            .collect();
        assert_eq!(
            summary,
            vec![
                ("title", None, None, &b"Hello\r\nworld"[..]),
                ("avatar", Some("a.png"), Some("image/png"), &b"\x01PNG"[..]),
                ("n", None, None, &b"42"[..]),
            ]
        );
        // A file's bytes are the body's own: a slice, not a copy.
        let file = &found[1].content;
        assert!(body.as_ptr() <= file.as_ptr() && file.as_ptr() < body.as_ptr().wrapping_add(body.len()));
        // A file input left empty is a part with an empty file name and no content: still a file.
        let empty =
            Bytes::from("--b\r\nContent-Disposition: form-data; name=\"f\"; filename=\"\"\r\n\r\n\r\n--b--\r\n");
        let found = parts(&empty, "b").unwrap();
        assert_eq!((found[0].filename.as_deref(), found[0].content.len()), (Some(""), 0));
        assert_eq!(parts(&Bytes::from("no boundary here"), "b"), None);
        assert_eq!(parts(&Bytes::from("--b\r\nContent-Disposition: form-data; name=\"a\"\r\n\r\nx"), "b"), None);
    }
}
