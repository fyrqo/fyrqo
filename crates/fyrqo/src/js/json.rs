//! `JSON.parse`, straight into a [`Value`].

use super::{Object, Value, thrown};
use serde::de::{DeserializeSeed, Deserializer, Error as _, MapAccess, SeqAccess, Visitor};
use serde_json::error::Category;
use std::fmt;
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
    let mut json = serde_json::Deserializer::from_str(text);
    json.disable_recursion_limit();
    let value = Read.deserialize(&mut json)?;
    json.end()?;
    Ok(value)
}

/// Data that the app has written out, from the JSON the build made of it: a large table, an imported `.json` file, the
/// `ImageSource` of an imported image.
pub fn from_json(text: &str) -> Value {
    parse(text).unwrap_or_default()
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

#[cfg(test)]
mod tests {
    use super::*;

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
