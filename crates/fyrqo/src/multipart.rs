//! `multipart/form-data` bodies (RFC 7578), as `request.formData()` reads them in TS: every part
//! with its name; a part with a `filename` is a file. A part's content is a slice of the body, never
//! a copy, so a form holds no more than the body the server's limit let in.

use crate::js::trim_space;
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
    if crate::http_rules::media_type(Some(content_type)) != "multipart/form-data" {
        return None;
    }
    let fits = |v: &String| !v.is_empty() && v.len() <= 70 && v.bytes().all(|b| (32..=126).contains(&b));
    param(content_type, "boundary").filter(fits)
}

fn find(hay: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from > hay.len() {
        return None;
    }
    hay[from..].windows(needle.len()).position(|w| w == needle).map(|i| i + from)
}

/// The quoted text that `text` starts with (its first quote is taken off already), and the rest from its end on.
fn quoted(text: &str) -> (String, &str) {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i] != b'"' {
        i += if bytes[i] == b'\\' { 2 } else { 1 };
    }
    // Each quote that is left has a `\` before it. The last one is the end: a browser sends the file `a\` as `"a\"`.
    let end = if i < bytes.len() { i } else { text.rfind('"').unwrap_or(text.len()) };
    (text[..end].replace("\\\"", "\""), &text[end..])
}

/// A parameter of a header, as `parameter` in `multipart.ts` reads it: `; key=value`, or `; key="value"` in which a `;`
/// is data and `\"` a quote.
fn param(header: &str, key: &str) -> Option<String> {
    let mut rest = header;
    while let Some((_, args)) = rest.split_once(';') {
        let end = args.find(';').unwrap_or(args.len());
        rest = &args[end..];
        let Some((k, value)) = args[..end].split_once('=') else { continue };
        let mut text = trim_space(value).to_string();
        if text.starts_with('"') {
            (text, rest) = quoted(args[k.len()..].split_once('"')?.1);
        }
        if trim_space(k).eq_ignore_ascii_case(key) {
            return Some(text);
        }
    }
    None
}

/// A header of a part, by name.
fn header(head: &str, name: &str) -> Option<String> {
    head.split("\r\n")
        .find_map(|line| line.split_once(':').filter(|(k, _)| trim_space(k).eq_ignore_ascii_case(name)))
        .map(|(_, v)| trim_space(v).to_string())
}

impl Part {
    pub(crate) fn field(self, read_at: f64) -> (String, crate::js::Value) {
        use crate::js::Value;
        let value = match self.filename {
            Some(name) => {
                let content_type = self.content_type.map_or_else(|| "text/plain".into(), |t| t.to_ascii_lowercase());
                // The `type` of a `File` is printable ASCII, or empty.
                let printable = content_type.bytes().all(|b| (32..=126).contains(&b));
                Value::File(std::sync::Arc::new(crate::js::File {
                    name,
                    content_type: if printable { content_type } else { String::new() },
                    last_modified: read_at,
                    bytes: self.content,
                }))
            }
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
            // The first delimiter may start the body, or follow an empty line.
            let starts = first && self.at == 0 && body[0] != b'\r';
            let marker = if starts { &self.marker[2..] } else { &self.marker[..] };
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
                if !disp.split(';').next().is_some_and(|s| trim_space(s).eq_ignore_ascii_case("form-data")) {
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
