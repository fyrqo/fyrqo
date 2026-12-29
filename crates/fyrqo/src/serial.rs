//! The serialized form of state the server hands to the browser (RFC 0016), as the TS runtime writes it
//! (`packages/fyrqo/src/config/serial.ts`, which describes the form): the same bytes for the same value, held
//! to it by the shared fixtures in `packages/fyrqo/test/spec/fixtures/serial.json`.
//!
//! The encoder writes the state a page hands over. A `Value` has no dates, maps or sets; the rest of the form is
//! here: `undefined`, `NaN`, `±Infinity` and `-0` as negative indexes, holes are not possible, and an array or
//! object shared by two places (one `Arc`) is written once. The decoder ([`parse`]) reads a `session` store's copy
//! back (RFC 0016), which either runtime wrote: what a `Value` can't hold (a date, a map, a hole, a cycle) is an
//! error, and the store starts from its defaults, as the TS runtime does with a copy it can't read.

use crate::js::{Object, Value, own_properties, write_json_string, write_number};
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
    String(crate::js::Str),
}

/// Where a walk is, for the error it may end with.
pub(crate) enum Path<'a> {
    Root,
    Item(&'a Path<'a>, usize),
    Field(&'a Path<'a>, &'a str),
}

impl std::fmt::Display for Path<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Path::Root => Ok(()),
            Path::Item(of, i) => write!(f, "{of}[{i}]"),
            Path::Field(of, key) => write!(f, "{of}.{key}"),
        }
    }
}

/// Fails before a value nested too deep uses up the stack. Where it is says little then.
fn check_depth() -> Result<(), SerialError> {
    crate::stack::check().map_err(|_| error("Maximum call stack size exceeded", &Path::Root))
}

struct Writer {
    nodes: Vec<String>,
    seen: HashMap<Seen, usize>,
}

impl Writer {
    fn index(&mut self, v: &Value, path: &Path<'_>) -> Result<i64, SerialError> {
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
            Value::Html(_) | Value::Children(_) => {
                return Err(error("a rendered element can't be serialized", path));
            }
            Value::Function => return Err(error("a function can't be serialized", path)),
            Value::Promise(_) => return Err(error("a pending value can't be serialized", path)),
            Value::File(_) => return Err(error("a File can't be serialized", path)),
            Value::Response(_) => return Err(error("a fetch response can't be serialized: read it first", path)),
            Value::Error(_) => return Err(error("an error can't be serialized: use its message", path)),
            Value::Url(u) => Seen::Shared(Arc::as_ptr(u) as usize),
            Value::Undefined => unreachable!("special"),
        };
        if let Some(&i) = self.seen.get(&key) {
            return Ok(i as i64);
        }
        let i = self.nodes.len();
        self.seen.insert(key, i);
        self.nodes.push(String::new());
        check_depth()?;
        let node = self.node(v, path)?;
        self.nodes[i] = node;
        Ok(i as i64)
    }

    fn node(&mut self, v: &Value, path: &Path<'_>) -> Result<String, SerialError> {
        let mut out = String::new();
        match v {
            Value::Null => out.push_str("null"),
            Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Value::Number(n) => write_number(&mut out, *n),
            Value::String(s) => write_json_string(&mut out, s),
            Value::Array(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    let at = self.index(item, &Path::Item(path, i))?;
                    let _ = write!(out, "{at}");
                }
                out.push(']');
            }
            Value::Object(o) => self.object(&mut out, o, path)?,
            Value::Url(u) => {
                out.push_str("[\"URL\",");
                write_json_string(&mut out, &u.href());
                out.push(']');
            }
            _ => unreachable!("not a node"),
        }
        Ok(out)
    }

    fn object(&mut self, out: &mut String, o: &Object, path: &Path<'_>) -> Result<(), SerialError> {
        out.push('{');
        for (n, (key, item)) in own_properties(o).enumerate() {
            if n > 0 {
                out.push(',');
            }
            write_json_string(out, key);
            let at = self.index(item, &Path::Field(path, key))?;
            let _ = write!(out, ":{at}");
        }
        out.push('}');
        Ok(())
    }
}

fn error(message: &str, path: &Path<'_>) -> SerialError {
    SerialError { message: message.into(), path: path.to_string() }
}

/// `value` in the serialized form, as JSON text: what `JSON.stringify(serialize(value))` gives in the TS runtime.
pub fn stringify(value: &Value) -> Result<String, SerialError> {
    if let Some(s) = special_of(value) {
        return Ok(s.to_string());
    }
    let mut w = Writer { nodes: Vec::new(), seen: HashMap::new() };
    w.index(value, &Path::Root)?;
    Ok(format!("[{}]", w.nodes.join(",")))
}

/// The value a serialized form stands for (`deserialize` in the TS runtime), from its JSON.
pub fn parse(form: &serde_json::Value) -> Result<Value, SerialError> {
    if let Some(n) = form.as_i64() {
        return from_special(n);
    }
    let nodes = form.as_array().filter(|n| !n.is_empty()).ok_or_else(|| error("not serialized data", &Path::Root))?;
    let mut reader = Reader { nodes, made: vec![None; nodes.len()], open: vec![false; nodes.len()] };
    reader.at(&serde_json::Value::from(0), &Path::Root)
}

fn from_special(n: i64) -> Result<Value, SerialError> {
    match n {
        special::UNDEFINED => Ok(Value::Undefined),
        special::NAN => Ok(Value::Number(f64::NAN)),
        special::INFINITY => Ok(Value::Number(f64::INFINITY)),
        special::NEGATIVE_INFINITY => Ok(Value::Number(f64::NEG_INFINITY)),
        special::NEGATIVE_ZERO => Ok(Value::Number(-0.0)),
        _ => Err(error("not serialized data", &Path::Root)),
    }
}

/// `["URL", href]`, when a `Url` holds all of the address: a request's, without credentials or a fragment.
fn url(node: &[serde_json::Value]) -> Option<Value> {
    let [tag, href] = node else { return None };
    let href = href.as_str().filter(|_| tag == "URL")?;
    let whole = |url: &crate::Url| url.href() == href && !url.host.contains('@');
    crate::Url::parse(href).filter(whole).map(|url| url.to_value())
}

struct Reader<'a> {
    nodes: &'a [serde_json::Value],
    /// Each node once read: a part used in two places is one `Arc`.
    made: Vec<Option<Value>>,
    /// The nodes being read: one met again is inside itself, which a `Value` can't be.
    open: Vec<bool>,
}

impl Reader<'_> {
    fn at(&mut self, index: &serde_json::Value, path: &Path<'_>) -> Result<Value, SerialError> {
        let i = index.as_i64().ok_or_else(|| error("not serialized data", path))?;
        if i < 0 {
            return from_special(i).map_err(|e| SerialError { path: path.to_string(), ..e });
        }
        let at = usize::try_from(i)
            .ok()
            .filter(|&at| at < self.nodes.len())
            .ok_or_else(|| error("not serialized data", path))?;
        if let Some(v) = &self.made[at] {
            return Ok(v.clone());
        }
        if self.open[at] {
            return Err(error("a value inside itself can't be read here", path));
        }
        self.open[at] = true;
        check_depth()?;
        let nodes = self.nodes;
        let v = match &nodes[at] {
            serde_json::Value::Array(items) if items.first().is_some_and(serde_json::Value::is_string) => {
                let tag = items[0].as_str().unwrap_or_default();
                url(items).ok_or_else(|| error(&format!("a {tag} can't be read here"), path))?
            }
            serde_json::Value::Array(items) => {
                let mut out = Vec::with_capacity(items.len());
                for (k, j) in items.iter().enumerate() {
                    out.push(self.at(j, &Path::Item(path, k))?);
                }
                Value::array(out)
            }
            serde_json::Value::Object(o) => {
                let mut out = Vec::with_capacity(o.len());
                for (k, j) in o {
                    out.push((k.clone(), self.at(j, &Path::Field(path, k))?));
                }
                Value::object(out)
            }
            leaf => Value::from(leaf.clone()),
        };
        self.open[at] = false;
        self.made[at] = Some(v.clone());
        Ok(v)
    }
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

    #[test]
    fn reads_back_what_it_writes() {
        let tag = Value::array(vec![Value::str("a"), Value::Number(-0.0), Value::Undefined]);
        let v = Value::object([("x", tag.clone()), ("y", tag), ("n", Value::Number(f64::INFINITY))]);
        let form: serde_json::Value = serde_json::from_str(&stringify(&v).unwrap()).unwrap();
        let back = parse(&form).unwrap();
        assert_eq!(stringify(&back).unwrap(), stringify(&v).unwrap());
        // The shared part is one again.
        let (Value::Array(x), Value::Array(y)) = (back.get("x"), back.get("y")) else { panic!("arrays") };
        assert!(Arc::ptr_eq(&x, &y));
        assert!(matches!(parse(&serde_json::json!(-1)), Ok(Value::Undefined)));
    }

    #[test]
    fn what_a_value_cannot_hold_is_an_error() {
        for (form, message) in [
            (
                serde_json::json!([{ "at": 1 }, ["Date", "2026-01-01T00:00:00.000Z"]]),
                "a Date can't be read here at .at",
            ),
            (serde_json::json!([{ "me": 0 }]), "a value inside itself can't be read here at .me"),
            (serde_json::json!([[1, -2], 1]), "not serialized data at [1]"),
            (serde_json::json!([[5]]), "not serialized data at [0]"),
            (serde_json::json!([]), "not serialized data"),
            (serde_json::json!({ "a": 1 }), "not serialized data"),
        ] {
            assert_eq!(parse(&form).unwrap_err().to_string(), message);
        }
    }
}
