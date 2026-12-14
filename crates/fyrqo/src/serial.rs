//! The serialized form of state the server hands to the browser (RFC 0016), as the TS runtime writes it
//! (`packages/fyrqo/src/config/serial.ts`, which describes the form): the same bytes for the same value, held
//! to it by the shared fixtures in `packages/fyrqo/test/spec/fixtures/serial.json`.
//!
//! The Rust runtime only writes state, so this is the encoder. A `Value` has no dates, maps or sets; the rest
//! of the form is here: `undefined`, `NaN`, `±Infinity` and `-0` as negative indexes, holes are not possible,
//! and an array or object shared by two places (one `Arc`) is written once.

use crate::js::{Object, Value, number_to_string, own_properties, write_json_string};
use std::collections::HashMap;
use std::fmt::Write as _;
use std::sync::Arc;

/// The values written as a negative index (`SPECIAL` in the TS runtime).
pub mod special {
    pub const UNDEFINED: i64 = -1;
    pub const HOLE: i64 = -2;
    pub const NAN: i64 = -3;
    pub const INFINITY: i64 = -4;
    pub const NEGATIVE_INFINITY: i64 = -5;
    pub const NEGATIVE_ZERO: i64 = -6;
}

/// A value that can't be serialized (a rendered element, a pending value, a file), and where it was.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SerialError {
    pub message: String,
    /// Where in the value: `.user.avatar`, `[2]`, or empty for the value itself.
    pub path: String,
}

impl std::fmt::Display for SerialError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.path.is_empty() { f.write_str(&self.message) } else { write!(f, "{} at {}", self.message, self.path) }
    }
}

impl std::error::Error for SerialError {}

fn special_of(v: &Value) -> Option<i64> {
    match v {
        Value::Undefined => Some(special::UNDEFINED),
        Value::Number(n) if n.is_nan() => Some(special::NAN),
        Value::Number(n) if *n == f64::INFINITY => Some(special::INFINITY),
        Value::Number(n) if *n == f64::NEG_INFINITY => Some(special::NEGATIVE_INFINITY),
        Value::Number(n) if *n == 0.0 && n.is_sign_negative() => Some(special::NEGATIVE_ZERO),
        _ => None,
    }
}

/// What makes two nodes one: the same array or object (`Arc`), or an equal primitive.
#[derive(Hash, PartialEq, Eq)]
enum Seen {
    Shared(usize),
    Null,
    Bool(bool),
    Number(u64),
    String(Arc<str>),
}

struct Writer {
    nodes: Vec<String>,
    seen: HashMap<Seen, usize>,
}

impl Writer {
    fn index(&mut self, v: &Value, path: &str) -> Result<i64, SerialError> {
        if let Some(s) = special_of(v) {
            return Ok(s);
        }
        let key = match v {
            Value::Null => Seen::Null,
            Value::Bool(b) => Seen::Bool(*b),
            // +0 only: -0 is special.
            Value::Number(n) => Seen::Number(n.to_bits()),
            Value::String(s) => Seen::String(s.clone()),
            Value::Array(a) => Seen::Shared(Arc::as_ptr(a) as *const () as usize),
            Value::Object(o) => Seen::Shared(Arc::as_ptr(o) as *const () as usize),
            Value::Html(_) => return Err(error("a rendered element can't be serialized", path)),
            Value::Promise(_) => return Err(error("a pending value can't be serialized", path)),
            Value::File(_) => return Err(error("a File can't be serialized", path)),
            Value::Response(_) => return Err(error("a fetch response can't be serialized: read it first", path)),
            Value::Undefined => unreachable!("special"),
        };
        if let Some(&i) = self.seen.get(&key) {
            return Ok(i as i64);
        }
        let i = self.nodes.len();
        self.seen.insert(key, i);
        self.nodes.push(String::new());
        let node = self.node(v, path)?;
        self.nodes[i] = node;
        Ok(i as i64)
    }

    fn node(&mut self, v: &Value, path: &str) -> Result<String, SerialError> {
        let mut out = String::new();
        match v {
            Value::Null => out.push_str("null"),
            Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Value::Number(n) => out.push_str(&number_to_string(*n)),
            Value::String(s) => write_json_string(&mut out, s),
            Value::Array(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    let at = self.index(item, &format!("{path}[{i}]"))?;
                    let _ = write!(out, "{at}");
                }
                out.push(']');
            }
            Value::Object(o) => self.object(&mut out, o, path)?,
            _ => unreachable!("not a node"),
        }
        Ok(out)
    }

    fn object(&mut self, out: &mut String, o: &Object, path: &str) -> Result<(), SerialError> {
        out.push('{');
        for (n, (key, item)) in own_properties(o).enumerate() {
            if n > 0 {
                out.push(',');
            }
            write_json_string(out, key);
            let at = self.index(item, &format!("{path}.{key}"))?;
            let _ = write!(out, ":{at}");
        }
        out.push('}');
        Ok(())
    }
}

fn error(message: &str, path: &str) -> SerialError {
    SerialError { message: message.into(), path: path.into() }
}

/// `value` in the serialized form, as JSON text: what `JSON.stringify(serialize(value))` gives in the TS runtime.
pub fn stringify(value: &Value) -> Result<String, SerialError> {
    if let Some(s) = special_of(value) {
        return Ok(s.to_string());
    }
    let mut w = Writer { nodes: Vec::new(), seen: HashMap::new() };
    w.index(value, "")?;
    Ok(format!("[{}]", w.nodes.join(",")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_special_values_alone_and_as_indexes() {
        assert_eq!(stringify(&Value::Undefined).unwrap(), "-1");
        assert_eq!(stringify(&Value::Number(-0.0)).unwrap(), "-6");
        let v = Value::array(vec![Value::Number(f64::NAN), Value::Number(f64::INFINITY), Value::Undefined]);
        assert_eq!(stringify(&v).unwrap(), "[[-3,-4,-1]]");
    }

    #[test]
    fn a_shared_part_and_equal_primitives_are_written_once() {
        let tag = Value::array(vec![Value::str("a")]);
        let v = Value::object([("x", tag.clone()), ("y", tag), ("z", Value::str("a"))]);
        assert_eq!(stringify(&v).unwrap(), r#"[{"x":1,"y":1,"z":2},[2],"a"]"#);
    }

    #[test]
    fn what_cannot_be_serialized_names_where_it_was() {
        let v = Value::object([("view", Value::array(vec![Value::html("<b>")]))]);
        let e = stringify(&v).unwrap_err();
        assert_eq!(e.to_string(), "a rendered element can't be serialized at .view[0]");
    }
}
