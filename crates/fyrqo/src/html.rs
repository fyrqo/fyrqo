//! HTML output, byte-identical to the TypeScript server runtime (`@fyrqo/server/runtime`).

use crate::js::Value;
use std::fmt::Write as _;

/// Escapes text for HTML content and double-quoted attributes (`& < > " '`).
pub fn escape(s: &str) -> std::borrow::Cow<'_, str> {
    if !s.bytes().any(|b| matches!(b, b'&' | b'<' | b'>' | b'"' | b'\'')) {
        return std::borrow::Cow::Borrowed(s);
    }
    let mut out = String::with_capacity(s.len() + 16);
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    std::borrow::Cow::Owned(out)
}

/// Renders any child value to escaped HTML (`esc` in the TS runtime).
pub fn esc(v: &Value) -> String {
    let mut out = String::new();
    esc_into(&mut out, v);
    out
}

pub fn esc_into(out: &mut String, v: &Value) {
    match v {
        Value::Undefined | Value::Null | Value::Bool(_) => {}
        // Settled promises render their value; pending ones render nothing (like `esc`).
        Value::Promise(p) => {
            if let Some(Ok(v)) = p.peek() {
                esc_into(out, &v);
            }
        }
        Value::Html(h) => out.push_str(h),
        Value::Array(items) => {
            for item in items.iter() {
                esc_into(out, item);
            }
        }
        other => out.push_str(&escape(&other.to_js_string())),
    }
}

/// A raw value (for `innerHTML`).
pub fn raw(v: &Value) -> String {
    if v.is_nullish() { String::new() } else { v.to_js_string() }
}

fn kebab(key: &str) -> String {
    if key.starts_with("--") {
        return key.to_string();
    }
    let mut out = String::with_capacity(key.len() + 4);
    for c in key.chars() {
        if c.is_ascii_uppercase() {
            out.push('-');
            out.push(c.to_ascii_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}

/// One attribute with its leading space, or nothing (`ssrAttr`).
pub fn attr(name: &str, value: &Value) -> String {
    let name = if name == "className" { "class" } else { name };
    let v = match (name, value) {
        ("class", Value::Array(items)) => {
            Value::str(items.iter().filter(|v| v.truthy()).map(Value::to_js_string).collect::<Vec<_>>().join(" "))
        }
        ("class", Value::Object(o)) => {
            let names = crate::js::own_properties(o).filter(|(_, v)| v.truthy()).map(|(k, _)| k.as_str());
            Value::str(names.collect::<Vec<_>>().join(" "))
        }
        ("style", Value::Object(o)) => Value::str(
            crate::js::own_properties(o)
                .filter(|(_, v)| !v.is_nullish() && !matches!(v, Value::Bool(false)))
                .map(|(k, v)| format!("{}:{}", kebab(k), v.to_js_string()))
                .collect::<Vec<_>>()
                .join(";"),
        ),
        // ARIA states are the words "true" and "false": `aria-pressed={false}` is a toggle that is off.
        (n, Value::Bool(b)) if n.starts_with("aria-") => Value::str(if *b { "true" } else { "false" }),
        _ => value.clone(),
    };
    match v {
        Value::Undefined | Value::Null | Value::Bool(false) => String::new(),
        Value::Bool(true) => format!(" {name}"),
        // An object for any other attribute is a custom element's property, set in the browser.
        Value::Object(_) | Value::Array(_) | Value::Promise(_) | Value::File(_) | Value::Response(_) => String::new(),
        v => format!(" {name}=\"{}\"", escape(&v.to_js_string())),
    }
}

/// A props object as attributes, skipping events, refs, children and `client:*` (`ssrSpread`).
pub fn spread(props: &Value) -> String {
    let mut out = String::new();
    for (key, v) in props.entries() {
        if key == "children" || key == "ref" || key.starts_with("client:") || not_attribute(&key) {
            continue;
        }
        out.push_str(&attr(if key == "htmlFor" { "for" } else { &key }, &v));
    }
    out
}

/// Keys a spread never writes (`NOT_ATTRIBUTE` in TS): events in any case (`onclick: "…"` from
/// data would be script, dropped as React does), and names with a space, quote, `<>/=` or control.
fn not_attribute(key: &str) -> bool {
    let b = key.as_bytes();
    b.is_empty()
        || (b.len() > 2 && b[..2].eq_ignore_ascii_case(b"on"))
        || key.chars().any(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '/' | '=') || c.is_control())
}

/// `<name a="b">` with escaped attribute values.
pub fn tag(name: &str, attrs: &[(&str, &str)]) -> String {
    let mut out = format!("<{name}");
    for (k, v) in attrs {
        let _ = write!(out, " {k}=\"{}\"", escape(v));
    }
    out.push('>');
    out
}

/// `html` (markup Fyrqo wrote, never the page's own) with `nonce` on each script.
pub fn with_nonce<'a>(html: &'a str, nonce: Option<&str>) -> std::borrow::Cow<'a, str> {
    // Without a nonce, the markup as it is: every page's head scripts go through here.
    match nonce {
        Some(n) => std::borrow::Cow::Owned(html.replace("<script", &format!("<script nonce=\"{n}\""))),
        None => std::borrow::Cow::Borrowed(html),
    }
}

/// Replaces a streamed region's fallback; identical to the TS runtime's `SWAP_SCRIPT`.
pub const SWAP_SCRIPT: &str = "<script>customElements.get(\"fyrqo-swap\")||customElements.define(\"fyrqo-swap\",class extends HTMLElement{connectedCallback(){const t=this.previousElementSibling;if(t?.dataset.fq){document.getElementById(\"fq\"+t.dataset.fq)?.replaceWith(t.content);t.remove()}this.remove()}})</script>";

/// A weak ETag from a body: its UTF-16 length and 32-bit FNV-1a over UTF-16 code units, so
/// the TS and Rust runtimes tag the same page identically.
#[cfg(feature = "etag")]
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
#[cfg(feature = "etag")]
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

#[cfg(feature = "etag")]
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

#[cfg(test)]
mod tests {
    #[test]
    fn with_nonce_borrows_without_a_nonce() {
        let html = "<script>a</script>";
        assert!(matches!(super::with_nonce(html, None), std::borrow::Cow::Borrowed(_)));
        assert_eq!(super::with_nonce(html, Some("n")), "<script nonce=\"n\">a</script>");
    }

    use super::*;

    #[test]
    fn escaping_and_attributes() {
        assert_eq!(escape("<a href=\"x\">'&'</a>"), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
        assert_eq!(
            attr("className", &Value::array(vec!["a".into(), Value::Bool(false), "b".into()])),
            " class=\"a b\""
        );
        assert_eq!(
            attr("class", &Value::object([("on", Value::Bool(true)), ("off", Value::Bool(false))])),
            " class=\"on\""
        );
        assert_eq!(
            attr("style", &Value::object([("fontSize", "2px".into()), ("--x", 1.into()), ("color", Value::Null)])),
            " style=\"font-size:2px;--x:1\""
        );
        assert_eq!(attr("disabled", &Value::Bool(true)), " disabled");
        assert_eq!(attr("hidden", &Value::Bool(false)), "");
        assert_eq!(attr("aria-pressed", &Value::Bool(false)), " aria-pressed=\"false\"");
        assert_eq!(attr("aria-expanded", &Value::Bool(true)), " aria-expanded=\"true\"");
        assert_eq!(attr("data", &Value::object([("a", 1.into())])), "");
        assert_eq!(attr("title", &"a\"b".into()), " title=\"a&quot;b\"");
        let props =
            Value::object([("htmlFor", "x".into()), ("onClick", 1.into()), ("children", 1.into()), ("id", "i".into())]);
        assert_eq!(spread(&props), " for=\"x\" id=\"i\"");
        // Props from data: an `onclick` string and names that would end the tag (as ssrSpread).
        let hostile = Value::object([
            ("title", "t".into()),
            ("onclick", "alert(1)".into()),
            ("OnMouseOver", "x".into()),
            ("\"><script>", 1.into()),
            ("a b", 1.into()),
            ("", 1.into()),
            ("on", "y".into()),
        ]);
        assert_eq!(spread(&hostile), " title=\"t\" on=\"y\"");
        assert_eq!(esc(&Value::array(vec![Value::html("<b>"), "<".into(), Value::Null, 0.into()])), "<b>&lt;0");
    }

    #[test]
    #[cfg(feature = "etag")]
    fn etags_match_the_ts_runtime() {
        // Values computed with packages/fyrqo/src/server/handler.ts `etag`.
        assert_eq!(etag(""), "W/\"0-ztntfp\"");
        assert_eq!(etag("hello"), "W/\"5-m3bicr\"");
        // Bytes: their text when UTF-8; else the bytes, one unit each (the TS runtime's `etagOf`).
        assert_eq!(etag_bytes(b"hello"), etag("hello"));
        assert_eq!(etag_bytes(&[0x80, 0x81]), "W/\"2-13qlflm\"");
        assert_ne!(etag_bytes(&[0x80]), etag_bytes(&[0x81]));
    }
}
