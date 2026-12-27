//! HTML output, byte-identical to the TypeScript server runtime (`@fyrqo/server/runtime`).

use crate::js::Value;

/// How a byte is written in HTML content and double-quoted attributes, where that is another way.
fn escaped(byte: u8) -> Option<&'static str> {
    Some(match byte {
        b'&' => "&amp;",
        b'<' => "&lt;",
        b'>' => "&gt;",
        b'"' => "&quot;",
        b'\'' => "&#39;",
        _ => return None,
    })
}

/// Escapes text for HTML content and double-quoted attributes (`& < > " '`).
pub fn escape(s: &str) -> std::borrow::Cow<'_, str> {
    if !s.bytes().any(|b| escaped(b).is_some()) {
        return std::borrow::Cow::Borrowed(s);
    }
    let mut out = String::with_capacity(s.len() + 16);
    escape_into(&mut out, s);
    std::borrow::Cow::Owned(out)
}

/// The same, at the end of `out`.
pub(crate) fn escape_into(out: &mut String, mut s: &str) {
    // Each of them has one byte, so all cuts are between two characters.
    while let Some((at, text)) = s.bytes().enumerate().find_map(|(at, byte)| Some((at, escaped(byte)?))) {
        out.push_str(&s[..at]);
        out.push_str(text);
        s = &s[at + 1..];
    }
    out.push_str(s);
}

/// The text behind what [`escape`] wrote.
#[cfg(any(feature = "renderer", feature = "security-headers"))]
pub(crate) fn unescape(v: &str) -> String {
    if !v.contains('&') {
        return v.to_string();
    }
    v.replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

/// Renders any child value to escaped HTML (`esc` in the TS runtime).
pub fn esc(v: &Value) -> String {
    let mut out = String::new();
    esc_into(&mut out, v);
    out
}

/// The same without a copy, for markup alone.
#[cfg(feature = "renderer")]
pub(crate) fn markup(v: &Value) -> std::borrow::Cow<'_, str> {
    if let Value::Html(html) = v { std::borrow::Cow::Borrowed(html) } else { esc(v).into() }
}

pub fn esc_into(out: &mut String, v: &Value) {
    write(out, v, true);
}

/// `esc_into` for an element that holds only text (`textarea`, `title`), where the marks around an island's children
/// would show.
pub fn text_into(out: &mut String, v: &Value) {
    write(out, v, false);
}

fn write(out: &mut String, v: &Value, marks: bool) {
    match v {
        Value::Undefined | Value::Null | Value::Bool(_) => {}
        // Settled promises render their value; pending ones render nothing (like `esc`).
        Value::Promise(p) => {
            if let Some(Ok(v)) = p.peek() {
                write(out, &v, marks);
            }
        }
        Value::Html(h) => out.push_str(h),
        Value::Array(items) => crate::js::each_leaf(items, &mut |item| write(out, item, marks)),
        Value::Children(c) => {
            if marks && c.first {
                out.push_str("<!--{-->");
            }
            write(out, &c.value, marks);
            if marks && c.last {
                out.push_str("<!--}-->");
            }
        }
        Value::String(text) => escape_into(out, text),
        other => escape_into(out, &other.to_js_string()),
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
    attribute(name, value, false)
}

/// `data`: an array or an object is written as JSON, for a custom element that gets its data from the HTML.
pub(crate) fn attribute(name: &str, value: &Value, data: bool) -> String {
    if let Value::Children(c) = value {
        return attribute(name, &c.value, data);
    }
    let name = if name == "className" { "class" } else { name };
    // Nearly all are a text.
    if let Value::String(text) = value {
        return quoted(name, text);
    }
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
        (n, Value::Bool(b))
            if n.to_ascii_lowercase().starts_with("aria-")
                || matches!(
                    n.to_ascii_lowercase().as_str(),
                    "draggable" | "spellcheck" | "contenteditable" | "writingsuggestions"
                ) =>
        {
            Value::str(if *b { "true" } else { "false" })
        }
        _ => value.clone(),
    };
    match v {
        Value::Undefined | Value::Null | Value::Bool(false) => String::new(),
        Value::Bool(true) => format!(" {name}"),
        Value::Object(_) | Value::Array(_) if data => quoted(name, &v.to_json().unwrap_or_default()),
        // An object for any other attribute is a custom element's property, set in the browser.
        Value::Object(_)
        | Value::Array(_)
        | Value::Html(_)
        | Value::Promise(_)
        | Value::File(_)
        | Value::Response(_)
        | Value::Error(_)
        | Value::Url(_) => String::new(),
        v => quoted(name, &v.to_js_string()),
    }
}

/// ` name="text"`, in one piece of memory where nothing in it is escaped.
fn quoted(name: &str, text: &str) -> String {
    let mut out = String::with_capacity(name.len() + text.len() + 4);
    out.push(' ');
    out.push_str(name);
    out.push_str("=\"");
    escape_into(&mut out, text);
    out.push('"');
    out
}

/// A props object as attributes, skipping events, refs, children and `client:*` (`ssrSpread`).
pub fn spread(props: &Value) -> String {
    element_attrs(props, "", false, false)
}

pub(crate) fn element_attrs(props: &Value, tag: &str, selection: bool, data: bool) -> String {
    let mut out = String::new();
    for (key, v) in props.entries() {
        if matches!(key.as_str(), "children" | "ref" | "innerHTML" | "innerText" | "textContent")
            || (key == "value" && matches!(tag, "select" | "textarea"))
            || (key == "selected" && tag == "option" && selection)
            || key.starts_with("client:")
            || not_attribute(&key)
        {
            continue;
        }
        out.push_str(&attribute(if key == "htmlFor" { "for" } else { &key }, &v, data));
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
    let mut out = String::new();
    tag_into(&mut out, name, attrs.iter().copied());
    out
}

pub(crate) fn tag_into<'a>(out: &mut String, name: &str, attrs: impl IntoIterator<Item = (&'a str, &'a str)>) {
    out.push('<');
    out.push_str(name);
    for (name, value) in attrs {
        out.push_str(&quoted(name, value));
    }
    out.push('>');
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
pub const SWAP_SCRIPT: &str = "<script>customElements.get(\"fyrqo-swap\")||customElements.define(\"fyrqo-swap\",class extends HTMLElement{connectedCallback(){const t=this.previousElementSibling;if(t?.dataset.fq){const f=document.getElementById(\"fq\"+t.dataset.fq);for(let e=f;e=e?.parentElement;)e.$$html&&=e.$$html.replace(f.outerHTML,()=>t.innerHTML);f?.replaceWith(t.content);t.remove()}this.remove()}})</script>";

#[cfg(feature = "etag")]
pub use crate::download::{etag, etag_bytes};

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
        // Data for a custom element outside an island. Its `class` and `style` are written as everywhere.
        assert_eq!(
            attribute("data", &Value::array(vec![Value::object([("a", "\"<b>".into())])]), true),
            " data=\"[{&quot;a&quot;:&quot;\\&quot;&lt;b&gt;&quot;}]\""
        );
        assert_eq!(attribute("class", &Value::object([("on", Value::Bool(true))]), true), " class=\"on\"");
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
