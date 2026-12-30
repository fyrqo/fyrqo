//! Functions that JavaScript has by a global name: texts in other alphabets, copies, lists of a length, groups.

use super::{List, Object, Value, index_of_key, thrown, to_uint32};
use crate::router::{MalformedUri, decode_uri_with, encode_uri_with};
use crate::stack;
use std::collections::HashMap;
use std::sync::Arc;

/// What an address has as it is, beside what a part of one has: `encodeURI` leaves it, and so does `decodeURI`.
const OF_ADDRESSES: &[u8] = b";/?:@&=+$,#";

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// The most places a list gets at once: with an empty value each, as much memory as the longest text.
const LIST_LIMIT: usize = super::STRING_LIMIT / size_of::<Value>();

/// The most a level of `JSON.stringify(value, null, indent)` is moved in.
const MOST_INDENT: usize = 10;

/// What every object has from JavaScript, and what every list has beside: `'map' in list`.
const OF_OBJECTS: &str = "constructor hasOwnProperty isPrototypeOf propertyIsEnumerable toLocaleString toString \
     valueOf __proto__ __defineGetter__ __defineSetter__ __lookupGetter__ __lookupSetter__";
const OF_LISTS: &str = "length at concat copyWithin entries every fill filter find findIndex findLast findLastIndex \
     flat flatMap forEach includes indexOf join keys lastIndexOf map pop push reduce reduceRight reverse shift slice \
     some sort splice toReversed toSorted toSpliced unshift values with";

fn malformed(_: MalformedUri) -> crate::Error {
    thrown("URIError", "URI malformed")
}

/// `decodeURIComponent(v)`.
pub fn decode_uri_component(v: &Value) -> crate::Result<Value> {
    decode_uri_with(&v.to_js_string(), b"").map(Value::str).map_err(malformed)
}

/// `decodeURI(v)`: what means something in an address stays as it is.
pub fn decode_uri(v: &Value) -> crate::Result<Value> {
    decode_uri_with(&v.to_js_string(), OF_ADDRESSES).map(Value::str).map_err(malformed)
}

/// `encodeURI(v)`.
pub fn encode_uri(v: &Value) -> Value {
    Value::str(encode_uri_with(&v.to_js_string(), OF_ADDRESSES))
}

fn invalid() -> crate::Error {
    thrown("InvalidCharacterError", "The string contains invalid characters.")
}

/// `btoa(v)`: each character is a byte.
pub fn btoa(v: &Value) -> crate::Result<Value> {
    let text = v.to_js_string();
    let bytes: Vec<u8> =
        text.chars().map(|c| u8::try_from(u32::from(c))).collect::<Result<_, _>>().map_err(|_| invalid())?;
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for part in bytes.chunks(3) {
        let bits = part.iter().fold(0u32, |all, &b| (all << 8) | u32::from(b)) << (8 * (3 - part.len()));
        for place in 0..4 {
            let letter = BASE64[(bits >> (18 - 6 * place)) as usize & 63];
            out.push(if place > part.len() { '=' } else { char::from(letter) });
        }
    }
    Ok(Value::str(out))
}

/// `atob(v)`: each byte is a character. White space is left out, and the signs at the end may be missing.
pub fn atob(v: &Value) -> crate::Result<Value> {
    let text = v.to_js_string();
    let mut letters: Vec<u8> = text.bytes().filter(|b| !matches!(b, b'\t' | b'\n' | 0x0c | b'\r' | b' ')).collect();
    if letters.len().is_multiple_of(4) {
        for _ in 0..2 {
            letters.pop_if(|last| *last == b'=');
        }
    }
    if letters.len() % 4 == 1 {
        return Err(invalid());
    }
    let mut out = String::with_capacity(letters.len());
    let (mut bits, mut count) = (0u32, 0);
    for letter in letters {
        let value = match letter {
            b'A'..=b'Z' => letter - b'A',
            b'a'..=b'z' => letter - b'a' + 26,
            b'0'..=b'9' => letter - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(invalid()),
        };
        bits = (bits << 6) | u32::from(value);
        count += 6;
        if count >= 8 {
            count -= 8;
            #[allow(clippy::cast_possible_truncation)]
            out.push(char::from((bits >> count) as u8));
        }
    }
    Ok(Value::str(out))
}

/// `String.fromCharCode(...units)`. Half of a character is replaced.
#[must_use]
pub fn from_char_codes(units: &Value) -> Value {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let units: Vec<u16> = units.items().iter().map(|unit| to_uint32(unit.to_number()) as u16).collect();
    Value::str(String::from_utf16_lossy(&units))
}

/// `JSON.stringify(v, null, indent)`, where `indent` is the text for a level.
#[must_use]
pub fn indented(v: &Value, indent: &str) -> Value {
    let Some(json) = v.to_json() else { return Value::Undefined };
    let indent: String = indent.chars().take(MOST_INDENT).collect();
    if indent.is_empty() {
        return Value::str(json);
    }
    let mut out = String::with_capacity(json.len() * 2);
    let line = |out: &mut String, level: usize| {
        out.push('\n');
        for _ in 0..level {
            out.push_str(&indent);
        }
    };
    let (mut level, mut quoted, mut escaped) = (0usize, false, false);
    let mut letters = json.chars().peekable();
    while let Some(c) = letters.next() {
        if quoted {
            out.push(c);
            quoted = escaped || c != '"';
            escaped = c == '\\' && !escaped;
            continue;
        }
        match c {
            '[' | '{' => {
                out.push(c);
                // An empty one stays on its line.
                if let Some(end) = letters.next_if(|next| matches!(next, ']' | '}')) {
                    out.push(end);
                } else {
                    level += 1;
                    line(&mut out, level);
                }
            }
            ']' | '}' => {
                level -= 1;
                line(&mut out, level);
                out.push(c);
            }
            ',' => {
                out.push(c);
                line(&mut out, level);
            }
            ':' => out.push_str(": "),
            '"' => {
                out.push(c);
                quoted = true;
            }
            c => out.push(c),
        }
    }
    Value::str(out)
}

/// `structuredClone(v)`: the same data in lists and objects of its own. One that is there twice is one again.
pub fn structured_clone(v: &Value) -> crate::Result<Value> {
    copy(v, &mut HashMap::new())
}

fn copy(v: &Value, made: &mut HashMap<usize, Value>) -> crate::Result<Value> {
    stack::check()?;
    let place = match v {
        Value::Array(items) => Arc::as_ptr(items).addr(),
        Value::Object(fields) => Arc::as_ptr(fields).addr(),
        Value::Children(c) => return copy(&c.value, made),
        Value::Promise(_) | Value::Response(_) | Value::Url(_) | Value::Function | Value::Html(_) => {
            return Err(thrown("DataCloneError", "The object can not be cloned."));
        }
        _ => return Ok(v.clone()),
    };
    if let Some(copy) = made.get(&place) {
        return Ok(copy.clone());
    }
    let new = match v {
        Value::Array(items) => {
            Value::array(items.iter().map(|item| copy(item, made)).collect::<crate::Result<Vec<_>>>()?)
        }
        Value::Object(fields) => {
            let mut all = Object::new();
            all.reserve(fields.len());
            for (name, value) in fields.iter() {
                all.set_new(name.clone(), copy(value, made)?);
            }
            Value::Object(Arc::new(all))
        }
        other => other.clone(),
    };
    made.insert(place, new.clone());
    Ok(new)
}

/// `key in v`, also for what JavaScript gives every object and every list.
pub fn has_key(key: &Value, v: &Value) -> crate::Result<bool> {
    let name = key.to_js_string();
    let is_among = |names: &str| names.split(' ').any(|one| one == name);
    Ok(match v {
        Value::Array(items) => {
            index_of_key(&name).is_some_and(|at| at < items.len()) || is_among(OF_LISTS) || is_among(OF_OBJECTS)
        }
        Value::Object(fields) => fields.contains_key(&name) || is_among(OF_OBJECTS),
        Value::Children(c) => return has_key(key, &c.value),
        Value::Undefined | Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {
            let message = format!("Cannot use 'in' operator to search for '{name}' in {}", v.to_js_string());
            return Err(thrown("TypeError", message));
        }
        other => !matches!(other.get(&name), Value::Undefined) || is_among(OF_OBJECTS),
    })
}

/// `Array.from({ length })`: as many times `undefined`.
pub fn places(length: &Value) -> crate::Result<Value> {
    let length = length.to_number();
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let count = if length.is_nan() { 0 } else { length.max(0.0) as usize };
    if count > LIST_LIMIT {
        return Err(thrown("RangeError", "Invalid array length"));
    }
    Ok(Value::array(vec![Value::Undefined; count]))
}

/// `Object.groupBy(list, by)`: the items of `list` in lists by `names`, which has the name for each.
#[must_use]
pub fn grouped(list: &Value, names: &Value) -> Value {
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut groups: Vec<(String, Vec<Value>)> = Vec::new();
    for (item, name) in list.items().iter().zip(names.items()) {
        let name = name.to_js_string();
        if let Some(&at) = at.get(&name) {
            groups[at].1.push(item.clone());
        } else {
            at.insert(name.clone(), groups.len());
            groups.push((name, vec![item.clone()]));
        }
    }
    Value::object(groups.into_iter().map(|(name, items)| (name, Value::Array(Arc::new(List::from(items))))))
}

/// `crypto.randomUUID()`.
#[must_use]
pub fn random_uuid() -> Value {
    Value::str(crate::app::uuid())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(v: crate::Result<Value>) -> String {
        v.map_or_else(|e| e.to_string(), |v| v.to_js_string())
    }

    #[test]
    fn base64_goes_there_and_back() {
        for (plain, coded) in [("", ""), ("a", "YQ=="), ("ab", "YWI="), ("abc", "YWJj"), ("\u{ff}\u{fe}", "//4=")] {
            assert_eq!(text(btoa(&Value::str(plain))), coded);
            assert_eq!(text(atob(&Value::str(coded))), plain);
            assert_eq!(text(atob(&Value::str(coded.trim_end_matches('=')))), plain);
        }
        assert_eq!(text(atob(&Value::str(" Y Q\n= = "))), "a");
        for wrong in ["a", "YQ=", "YQ===", "Y=Q=", "YQ-_", "é"] {
            assert!(text(atob(&Value::str(wrong))).starts_with("InvalidCharacterError"), "{wrong}");
        }
        assert!(btoa(&Value::str("€")).is_err());
    }

    #[test]
    fn addresses_are_read_as_javascript_reads_them() {
        assert_eq!(text(decode_uri_component(&Value::str("a%20b%2Fc%E2%82%AC+"))), "a b/c€+");
        assert_eq!(text(decode_uri(&Value::str("a%20b%2fc%23%E2%82%AC"))), "a b%2fc%23€");
        assert_eq!(encode_uri(&Value::str("/a b?c=€&d#[e]")).to_js_string(), "/a%20b?c=%E2%82%AC&d#%5Be%5D");
        for wrong in ["%", "%a", "%zz", "%80", "%C0%80", "%ED%A0%80", "%E2%82"] {
            assert_eq!(text(decode_uri(&Value::str(wrong))), "URIError: URI malformed", "{wrong}");
        }
    }

    #[test]
    fn a_copy_shares_nothing_and_keeps_what_is_there_twice() {
        let one = Value::array(vec![Value::from(1)]);
        let both = Value::array(vec![one.clone(), one.clone()]);
        let copied = structured_clone(&both).unwrap();
        let (a, b) = (&copied.items()[0], &copied.items()[1]);
        assert!(super::super::strict_eq(a, b));
        assert!(!super::super::strict_eq(a, &one));
        assert_eq!(copied.to_json(), both.to_json());
        assert!(structured_clone(&Value::Function).is_err());
    }

    #[test]
    fn a_list_has_as_many_places_as_fit() {
        assert_eq!(places(&Value::from(2.9)).unwrap().items().len(), 2);
        assert_eq!(places(&Value::from(-1)).unwrap().items().len(), 0);
        assert_eq!(places(&Value::Number(f64::NAN)).unwrap().items().len(), 0);
        for many in [4e9, 1e300, f64::INFINITY] {
            assert_eq!(text(places(&Value::Number(many))), "RangeError: Invalid array length");
        }
    }

    #[test]
    fn json_is_moved_in_only_around_values() {
        let v = Value::object([
            ("a", Value::str("x:{\\\",[")),
            ("b", Value::array(vec![])),
            ("c", Value::array(vec![Value::Null])),
        ]);
        let want = "{\n  \"a\": \"x:{\\\\\\\",[\",\n  \"b\": [],\n  \"c\": [\n    null\n  ]\n}";
        assert_eq!(indented(&v, "  ").to_js_string(), want);
        assert!(matches!(indented(&Value::Undefined, "  "), Value::Undefined));
    }
}
