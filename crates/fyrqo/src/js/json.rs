//! `JSON.parse`, straight into a [`Value`], and how the texts and numbers of `JSON.stringify` are written.

use super::{Object, Value, thrown};
use serde::de::{DeserializeSeed, Deserializer, Error as _, MapAccess, SeqAccess, Visitor};
use serde_json::error::Category;
use std::fmt::{self, Write as _};
use std::sync::Arc;

/// Reads one value, and itself again for each one inside: as deep as the thread's stack takes it.
struct Read;

impl<'de> DeserializeSeed<'de> for Read {
    type Value = Value;
    fn deserialize<D: Deserializer<'de>>(self, json: D) -> Result<Value, D::Error> {
        json.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Read {
    type Value = Value;

    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON value")
    }
    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_bool<E>(self, b: bool) -> Result<Value, E> {
        Ok(Value::Bool(b))
    }
    fn visit_i64<E>(self, n: i64) -> Result<Value, E> {
        Ok(Value::from(n))
    }
    fn visit_u64<E>(self, n: u64) -> Result<Value, E> {
        Ok(Value::from(n))
    }
    fn visit_f64<E>(self, n: f64) -> Result<Value, E> {
        Ok(Value::Number(n))
    }
    fn visit_str<E>(self, s: &str) -> Result<Value, E> {
        Ok(Value::str(s))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut list: A) -> Result<Value, A::Error> {
        crate::stack::check().map_err(A::Error::custom)?;
        let mut items = Vec::new();
        while let Some(item) = list.next_element_seed(Read)? {
            items.push(item);
        }
        Ok(Value::array(items))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Value, A::Error> {
        crate::stack::check().map_err(A::Error::custom)?;
        let mut fields = Object::new();
        while let Some(key) = map.next_key::<String>()? {
            // The last one of a name counts, at the place of the first.
            let value = map.next_value_seed(Read)?;
            fields.insert(key, value);
        }
        Ok(Value::Object(Arc::new(fields)))
    }
}

/// The value a JSON text stands for.
pub fn parse(text: &str) -> Result<Value, serde_json::Error> {
    if let Some(value) = super::quick::read(text) {
        return Ok(value);
    }
    let mut json = serde_json::Deserializer::from_str(text);
    json.disable_recursion_limit();
    let value = Read.deserialize(&mut json)?;
    json.end()?;
    Ok(value)
}

/// The same for the body of a request: as deep as `serde_json` reads by itself.
pub(crate) fn read_body(bytes: &[u8]) -> Result<Value, serde_json::Error> {
    std::str::from_utf8(bytes).ok().and_then(super::quick::read).map_or_else(|| read_anything(bytes), Ok)
}

/// Any JSON, and why something is none.
pub(super) fn read_anything(bytes: &[u8]) -> Result<Value, serde_json::Error> {
    let mut json = serde_json::Deserializer::from_slice(bytes);
    let value = Read.deserialize(&mut json)?;
    json.end()?;
    Ok(value)
}

/// Data that the app has written out, from the JSON the build made of it: a large table, an imported `.json` file, the
/// `ImageSource` of an imported image.
pub fn from_json(text: &str) -> Value {
    parse(text).unwrap_or_default()
}

/// Begins the text that stands for a part in the JSON of a table: this character, which no text has, and its number.
const PART: char = '\u{10ffff}';

/// The same for a large table with some code in it (`unit: KG`): `parts` are the values of that code.
pub fn from_json_with(text: &str, parts: Vec<Value>) -> Value {
    let mut value = from_json(text);
    fill(&mut value, &parts);
    value
}

fn fill(value: &mut Value, parts: &[Value]) {
    match value {
        Value::String(text) => {
            let at = text.strip_prefix(PART).and_then(|at| at.parse::<usize>().ok());
            if let Some(part) = at.and_then(|at| parts.get(at)) {
                *value = part.clone();
            }
        }
        Value::Array(items) => {
            for item in Arc::get_mut(items).into_iter().flat_map(|items| items.iter_mut()) {
                fill(item, parts);
            }
        }
        Value::Object(fields) => {
            if let Some(fields) = Arc::get_mut(fields) {
                fields.each_value(|field| fill(field, parts));
            }
        }
        _ => {}
    }
}

/// `JSON.parse(text)` in compiled code, and `await res.json()`.
///
/// # Errors
/// A `SyntaxError` when `text` is no JSON, a `RangeError` when it is nested too deep to read.
pub fn json_parse(text: &str) -> crate::Result<Value> {
    parse(text).map_err(|e| match e.classify() {
        Category::Data => crate::stack::exceeded().into(),
        _ => thrown("SyntaxError", e.to_string()),
    })
}

/// Where the first byte of `text` is that JSON writes in another way in a string: a quote, a backslash or a control
/// character. Its length when there is none. It looks at eight bytes at once.
pub(crate) fn as_it_is(text: &[u8]) -> usize {
    const ONES: u64 = u64::from_ne_bytes([1; 8]);
    const HIGH: u64 = ONES << 7;
    // The lowest bit that this sets is right: a wrong one stands only above it.
    let zero = |word: u64| word.wrapping_sub(ONES) & !word & HIGH;
    let (words, rest) = text.as_chunks::<8>();
    for (i, word) in words.iter().enumerate() {
        let word = u64::from_le_bytes(*word);
        let control = word.wrapping_sub(ONES * 0x20) & !word & HIGH;
        let found = control | zero(word ^ (ONES * u64::from(b'"'))) | zero(word ^ (ONES * u64::from(b'\\')));
        if found != 0 {
            return i * 8 + found.trailing_zeros() as usize / 8;
        }
    }
    let special = |byte: &u8| *byte < 0x20 || *byte == b'"' || *byte == b'\\';
    text.len() - rest.len() + rest.iter().position(special).unwrap_or(rest.len())
}

/// A string as `JSON.stringify` writes it.
pub(crate) fn write_json_string(out: &mut String, mut s: &str) {
    out.reserve(s.len() + 2);
    out.push('"');
    loop {
        // What stops it has one byte, so both cuts are between two characters.
        let (same, rest) = s.split_at(as_it_is(s.as_bytes()));
        out.push_str(same);
        let Some(&byte) = rest.as_bytes().first() else { break };
        match byte {
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            b'\t' => out.push_str("\\t"),
            8 => out.push_str("\\b"),
            12 => out.push_str("\\f"),
            _ => {
                let _ = write!(out, "\\u{byte:04x}");
            }
        }
        s = &rest[1..];
    }
    out.push('"');
}

/// A finite number as JavaScript writes it, without a text of its own in between.
pub(crate) fn write_number(out: &mut String, n: f64) {
    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss)]
    let small = n as u32;
    if f64::from(small) != n {
        out.push_str(ryu_js::Buffer::new().format(n));
        return;
    }
    // Most are small whole ones. `-0` is `0` here, as in JavaScript.
    let (mut digits, mut at, mut left) = ([0; 10], 10, small);
    loop {
        at -= 1;
        digits[at] = b'0' + (left % 10) as u8;
        left /= 10;
        if left == 0 {
            break;
        }
    }
    out.extend(digits[at..].iter().map(|&digit| char::from(digit)));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_is_written_as_letter_by_letter() {
        let letter = |c: char| match c {
            '"' => "\\\"".to_string(),
            '\\' => "\\\\".to_string(),
            '\n' => "\\n".to_string(),
            '\r' => "\\r".to_string(),
            '\t' => "\\t".to_string(),
            '\u{8}' => "\\b".to_string(),
            '\u{c}' => "\\f".to_string(),
            c if c < ' ' => format!("\\u{:04x}", c as u32),
            c => c.to_string(),
        };
        // Each special letter, and those that differ from one by a bit, at every place of a word.
        let odd = (0..0x24).chain([0x5b, 0x5c, 0x5d, 0x7f, 0x80, 0xa2, 0xdc, 0x2028, 0x1_f389]);
        for c in odd.filter_map(char::from_u32) {
            for before in 0..18 {
                let text = format!("{}{c}{c}é\"{}", "a".repeat(before), "z".repeat(before / 2));
                let mut out = String::new();
                write_json_string(&mut out, &text);
                assert_eq!(out, format!("\"{}\"", text.chars().map(letter).collect::<String>()), "{text:?}");
            }
        }
    }

    #[test]
    fn a_number_is_written_as_javascript_does() {
        let whole = [0.0, -0.0, 1.0, 9.0, 10.0, 99.0, 100.0, 4_294_967_295.0, 4_294_967_296.0, -1.0, 1e21];
        for n in whole.into_iter().chain([0.5, -2.5, 1e-7, 5e-324, f64::MAX, 9_007_199_254_740_991.0]) {
            let mut out = String::new();
            write_number(&mut out, n);
            assert_eq!(out, crate::js::number_to_string(n));
        }
    }

    #[test]
    fn reads_what_json_has() {
        let text =
            r#" {"b":[1,-2.5,true,null,"\u00e9\n"],"a":{"":{}},"b2":9007199254740993,"a":18446744073709551615} "#;
        let v = parse(text).unwrap();
        let json = r#"{"b":[1,-2.5,true,null,"é\n"],"a":18446744073709552000,"b2":9007199254740992}"#;
        assert_eq!(v.to_json().unwrap(), json);
        for text in ["", "{", "[1,]", "{\"a\":1,}", "1 2", "undefined", "'a'", "01", "[1}", "nul"] {
            let error = json_parse(text).unwrap_err().to_string();
            assert!(error.starts_with("SyntaxError: "), "{text}: {error}");
        }
    }

    #[test]
    fn a_body_is_read_as_the_value_of_its_tree() {
        let deep = |n: usize| format!("{}{}", "[".repeat(n), "]".repeat(n));
        let texts = [
            r#" {"b":[1,-2.5,true,null,"\u00e9\n"],"a":{"":{}},"b2":9007199254740993,"a":18446744073709551615} "#
                .into(),
            r#"{"b":1,"a":2,"b":{"c":[]},"":-0.0,"n":1e400}"#.into(),
            r#"[-0,1e-400,-9223372036854775808,0.1,123456789012345678901234567890]"#.into(),
            deep(127),
            deep(128),
            deep(1000),
            "\"\\ud800\"".into(),
            "{\"a\":1,}".into(),
            "1 2".into(),
            String::new(),
        ];
        let bytes = [b"\"\xff\"".to_vec(), b"{\"\xff\":1}".to_vec()];
        for text in texts.into_iter().map(String::into_bytes).chain(bytes) {
            let tree = serde_json::from_slice::<serde_json::Value>(&text).map(Value::from).map_err(|e| e.to_string());
            let read = read_body(&text).map_err(|e| e.to_string());
            let written = |v: Result<Value, String>| v.map(|v| v.to_json().unwrap());
            assert_eq!(written(read), written(tree), "{}", String::from_utf8_lossy(&text));
        }
    }

    #[test]
    fn the_parts_of_a_table_stand_in_their_places() {
        let text = r##"[{"id":1,"unit":"#0","tags":["#","#2"]},{"unit":"#1","unit":"#3","at":"#1"}]"##;
        let parts = vec![Value::str("kg"), Value::Number(-0.0), Value::Undefined, Value::object([("a", Value::Null)])];
        let table = from_json_with(&text.replace('#', "\u{10ffff}"), parts);
        let (first, second) = (table.get("0"), table.get("1"));
        assert_eq!(first.to_json().unwrap(), "{\"id\":1,\"unit\":\"kg\",\"tags\":[\"\u{10ffff}\",null]}");
        assert!(matches!(first.get("tags").get("1"), Value::Undefined));
        // Of two fields with one name the last one counts.
        assert_eq!(second.get("unit").to_json().unwrap(), r#"{"a":null}"#);
        assert!(second.get("at").to_number().is_sign_negative());
    }

    #[test]
    fn text_nested_too_deep_is_an_error() {
        let run = || {
            let nested = |n: usize| format!("{}{}", "[".repeat(n), "]".repeat(n));
            for text in [nested(1_000_000), "{\"a\":".repeat(1_000_000), "[".repeat(1_000_000)] {
                let error = json_parse(&text).unwrap_err().to_string();
                assert_eq!(error, "RangeError: Maximum call stack size exceeded");
            }
            // Deeper than what a request's body may be.
            assert_eq!(json_parse(&nested(300)).unwrap().to_json().unwrap(), nested(300));
        };
        std::thread::Builder::new().stack_size(1024 * 1024).spawn(run).unwrap().join().unwrap();
    }
}
