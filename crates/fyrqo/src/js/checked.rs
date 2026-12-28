//! Reads and calls that throw where JavaScript throws. Compiled TypeScript uses them for every value it knows nothing
//! about, so that a request which reads a member of `null` ends with an error on both runtimes.

use super::Value;
use crate::Error;
use crate::answers::Exit;

/// The error of a read or a call JavaScript refuses. One pointer, so that the result of a read is no larger than a
/// value.
#[derive(Debug)]
pub struct Fault(Box<Error>);

impl Fault {
    pub(crate) fn new(name: &'static str, message: impl Into<String>) -> Fault {
        Fault(Box::new(thrown(name, message)))
    }
}

impl std::fmt::Display for Fault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

impl From<Fault> for Error {
    fn from(fault: Fault) -> Error {
        *fault.0
    }
}

impl From<Fault> for Exit {
    fn from(fault: Fault) -> Exit {
        Exit::Thrown(*fault.0)
    }
}

/// An error of JavaScript's own, with the `name` that `catch (e)` reads.
pub(crate) fn thrown(name: &'static str, message: impl Into<String>) -> Error {
    Error::Thrown { name, message: message.into(), cause: None }
}

/// The kinds of value a method belongs to, as bits (`compiler/rust/methods.ts` names them).
pub mod kind {
    pub const TEXT: u8 = 1;
    pub const LIST: u8 = 2;
    pub const NUMBER: u8 = 4;
    pub const BOOLEAN: u8 = 8;
    pub const OBJECT: u8 = 16;
}

fn kind_of(v: &Value) -> u8 {
    match v {
        Value::Undefined | Value::Null => 0,
        Value::String(_) => kind::TEXT,
        Value::Array(_) => kind::LIST,
        Value::Number(_) => kind::NUMBER,
        Value::Bool(_) => kind::BOOLEAN,
        // It acts like the value it is.
        Value::Children(c) => kind_of(&c.value),
        _ => kind::OBJECT,
    }
}

#[cold]
fn no_member(of: &Value, name: &str) -> Fault {
    Fault::new("TypeError", format!("Cannot read properties of {} (reading '{name}')", of.to_js_string()))
}

#[cold]
fn no_function(call: &str) -> Fault {
    Fault::new("TypeError", format!("{call} is not a function"))
}

/// The method a call names: `trim` of `user.name.trim`.
fn method(call: &str) -> &str {
    call.rsplit('.').next().unwrap_or(call)
}

impl Value {
    /// `v.name`, of a value that may be missing.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    pub fn read(&self, name: &str) -> Result<Value, Fault> {
        if self.is_nullish() { Err(no_member(self, name)) } else { Ok(self.get(name)) }
    }

    /// The same for code that only looks at it, which needs no copy of what an object has. `made`: holds anything else.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    pub fn lend<'a>(&'a self, name: &str, made: &'a mut Value) -> Result<&'a Value, Fault> {
        if self.is_nullish() { Err(no_member(self, name)) } else { Ok(self.lend_of(name, made)) }
    }

    /// The same of a value that is there.
    #[inline]
    pub fn lend_of<'a>(&'a self, name: &str, made: &'a mut Value) -> &'a Value {
        if let Value::Object(fields) = self {
            return fields.get(name).unwrap_or(super::items::NOTHING);
        }
        *made = self.get(name);
        made
    }

    /// `v[key]`, of a value that may be missing.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    pub fn read_at(&self, key: &Value) -> Result<Value, Fault> {
        if self.is_nullish() { Err(no_member(self, &key.to_js_string())) } else { Ok(self.index(key)) }
    }

    /// The value itself, for the method that `call` names (`user.name.trim`), which values of `kinds` have.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`, and for a value without this method.
    #[inline]
    pub fn on(&self, kinds: u8, call: &str) -> Result<&Value, Fault> {
        // A field of an object hides the method of its name, and no value holds a function.
        let hidden = matches!(self, Value::Object(o) if o.contains_key(method(call)));
        if kinds & kind_of(self) != 0 && !hidden {
            return Ok(self);
        }
        self.there(call)?;
        Err(no_function(call))
    }

    /// Before the arguments of `call` run: JavaScript looks the method up first.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    pub fn there(&self, call: &str) -> Result<(), Fault> {
        if self.is_nullish() { Err(no_member(self, method(call))) } else { Ok(()) }
    }
}

/// What `const { a, b } = v` takes its names from. `source`: `v` as the code has it.
///
/// # Errors
/// A `TypeError` for `null` and `undefined`.
pub fn fields_of(v: Value, source: &str) -> Result<Value, Fault> {
    if v.is_nullish() {
        let what = v.to_js_string();
        return Err(Fault::new("TypeError", format!("Cannot destructure '{source}' as it is {what}.")));
    }
    Ok(v)
}

/// What `Object.keys(v)`, `values` and `entries` list.
///
/// # Errors
/// A `TypeError` for `null` and `undefined`.
pub fn object(v: &Value) -> Result<&Value, Fault> {
    if v.is_nullish() {
        return Err(Fault::new("TypeError", "Cannot convert undefined or null to object"));
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn says(result: Result<impl std::fmt::Debug, Fault>) -> String {
        Error::from(result.unwrap_err()).to_string()
    }

    #[test]
    fn a_result_is_no_larger_than_a_value() {
        assert_eq!(size_of::<Result<Value, Fault>>(), size_of::<Value>());
    }

    #[test]
    fn a_missing_value_has_no_members() {
        for (missing, name) in [(Value::Null, "null"), (Value::Undefined, "undefined")] {
            let read = format!("TypeError: Cannot read properties of {name} (reading 'x')");
            assert_eq!(says(missing.read("x")), read);
            assert_eq!(says(missing.read_at(&Value::str("x"))), read);
            assert_eq!(says(missing.on(kind::TEXT, "user.x")), read);
            assert_eq!(says(missing.there("user.x")), read);
            assert_eq!(says(object(&missing)), "TypeError: Cannot convert undefined or null to object");
            assert_eq!(
                says(fields_of(missing, "user")),
                format!("TypeError: Cannot destructure 'user' as it is {name}.")
            );
        }
    }

    #[test]
    fn other_values_give_undefined_for_a_missing_member() {
        for there in [Value::Bool(false), Value::Number(0.0), Value::str(""), Value::array(Vec::new())] {
            assert!(matches!(there.read("x"), Ok(Value::Undefined)));
            assert!(matches!(there.read_at(&Value::Null), Ok(Value::Undefined)));
        }
        assert_eq!(Value::str("ab").read("length").unwrap().to_js_string(), "2");
    }

    #[test]
    fn a_member_that_is_lent_is_the_one_that_is_read() {
        let object = Value::object([("a", Value::from(1)), ("length", Value::str("own")), ("none", Value::Undefined)]);
        let list = Value::array(vec![Value::from(1), Value::from(2)]);
        for v in [object, list, Value::str("é😀"), Value::from(5), Value::from(true), Value::Null, Value::Undefined]
        {
            for name in ["a", "length", "none", "0", "1", "other", "toString"] {
                let (mut made, read) = (Value::Undefined, v.read(name));
                let lent = v.lend(name, &mut made).map(Value::to_json);
                match (lent, read) {
                    (Ok(lent), Ok(read)) => assert_eq!(lent, read.to_json(), "{name}"),
                    (lent, read) => assert_eq!(lent.unwrap_err().to_string(), read.unwrap_err().to_string()),
                }
            }
        }
    }

    #[test]
    fn a_method_belongs_to_its_kinds() {
        let text = Value::str("a");
        assert!(text.on(kind::TEXT | kind::LIST, "a.slice").is_ok());
        assert_eq!(says(text.on(kind::LIST, "a.map")), "TypeError: a.map is not a function");
        assert_eq!(says(Value::from(5).on(kind::TEXT, "user.age.trim")), "TypeError: user.age.trim is not a function");
        let own = Value::object([("toString", Value::from(1))]);
        assert_eq!(says(own.on(kind::OBJECT, "own.toString")), "TypeError: own.toString is not a function");
        assert!(Value::object([("a", Value::Null)]).on(kind::OBJECT, "own.toString").is_ok());
    }

    #[test]
    fn a_fault_is_thrown_with_its_name() {
        let exit = Exit::from(Fault::new("RangeError", "x"));
        let Exit::Thrown(error) = exit else { panic!("returned") };
        let caught = crate::answers::caught(error);
        assert_eq!(caught.get("name").to_js_string(), "RangeError");
        assert_eq!(caught.get("message").to_js_string(), "x");
    }
}
