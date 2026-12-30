//! Errors of the app's own classes: `class NotFound extends Error { constructor(readonly id: string) { … } }`.

use crate::Value;
use crate::answers::caught;
use crate::error::Error;
use std::sync::Arc;

/// An error of a class of the app, with its fields. Compiled code makes it.
#[derive(Clone, Debug)]
pub struct OwnError {
    /// `error.name`, unless the class sets the field.
    name: &'static str,
    /// What stands for its class, and for each class above it.
    marks: &'static [&'static str],
    message: String,
    fields: Vec<(&'static str, Value)>,
}

impl OwnError {
    /// `error.name`
    #[must_use]
    pub fn name(&self) -> &'static str {
        self.name
    }

    /// `error.message`
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }

    /// Whether `mark` stands for its class or for one above it.
    pub(crate) fn is_of(&self, mark: &str) -> bool {
        self.marks.contains(&mark)
    }

    /// The field `key`, when the class has set it.
    pub(crate) fn field(&self, key: &str) -> Option<&Value> {
        self.fields.iter().find(|(name, _)| *name == key).map(|(_, value)| value)
    }

    /// What `Object.keys(e)` and `JSON.stringify(e)` see.
    pub(crate) fn fields(&self) -> Value {
        Value::object(self.fields.iter().cloned())
    }

    /// Sets a field, which stays at its place when it is there already.
    fn set(&mut self, name: &'static str, value: Value) {
        match self.fields.iter_mut().find(|(known, _)| *known == name) {
            Some((_, old)) => *old = value,
            None => self.fields.push((name, value)),
        }
    }
}

/// What the constructor of a class that extends `Error` makes: `super(message)`, and the fields it sets.
pub fn made(message: &Value, fields: Vec<(&'static str, Value)>) -> Value {
    let message = if matches!(message, Value::Undefined) { String::new() } else { message.to_js_string() };
    with_fields(OwnError { name: "Error", marks: &[], message, fields: Vec::new() }, fields)
}

/// What the constructor of a class makes of the error of the class above it.
pub fn extended(above: &Value, fields: Vec<(&'static str, Value)>) -> Value {
    match of(above) {
        Some(Error::Own(own)) => with_fields(Arc::unwrap_or_clone(own), fields),
        _ => made(above, fields),
    }
}

fn with_fields(mut own: OwnError, fields: Vec<(&'static str, Value)>) -> Value {
    for (name, value) in fields {
        own.set(name, value);
    }
    caught(Error::Own(Arc::new(own)))
}

fn of(value: &Value) -> Option<Error> {
    if let Value::Error(e) = value { Some(e.error()) } else { None }
}

/// `new NotFound(id)`: what its constructor made, as an error of its class. One that JavaScript has, `new
/// RangeError(text)`, is known by its name.
pub fn own(name: &'static str, marks: &'static [&'static str], made: &Value) -> Error {
    match of(made) {
        Some(Error::Own(own)) if marks == [name] => Error::Thrown { name, message: own.message.clone(), cause: None },
        Some(Error::Own(own)) => Error::Own(Arc::new(OwnError { name, marks, ..Arc::unwrap_or_clone(own) })),
        Some(other) => other,
        None => crate::other(made.to_js_string()),
    }
}

/// `value instanceof Error`
pub fn is_error(value: &Value) -> Value {
    Value::Bool(matches!(value, Value::Error(e) if !e.is_response()))
}

/// `value instanceof NotFound`. `mark`: what stands for the class, the name of one that JavaScript has, or nothing for
/// `HttpError`.
pub fn is_own(value: &Value, mark: &str) -> Value {
    Value::Bool(matches!(value, Value::Error(e) if e.is_of(mark)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MARKS: &[&str] = &["a#Missing", "a#AppError"];

    fn missing() -> Error {
        let above = made(&Value::str("No row 7"), vec![("code", Value::str("app")), ("name", Value::str("AppError"))]);
        own("Missing", MARKS, &extended(&above, vec![("id", Value::from(7)), ("code", Value::str("missing"))]))
    }

    #[test]
    fn is_of_its_class_and_of_those_above() {
        let e = caught(missing());
        let is = |mark| matches!(is_own(&e, mark), Value::Bool(true));
        assert!(is("a#Missing") && is("a#AppError"));
        assert!(!is("b#Missing") && !is("") && !is("TypeError"));
        assert!(matches!(is_error(&e), Value::Bool(true)));
        assert!(matches!(is_error(&Value::str("No row 7")), Value::Bool(false)));
    }

    #[test]
    fn has_its_fields_in_their_order_and_is_thrown_again_with_them() {
        let Value::Error(e) = caught(missing()) else { panic!("no error") };
        let Value::Error(again) = caught(e.error()) else { panic!("no error") };
        assert_eq!(again.own().to_json().unwrap_or_default(), r#"{"code":"missing","name":"AppError","id":7}"#);
        assert_eq!(again.get("name").to_js_string(), "AppError");
        assert_eq!(again.get("message").to_js_string(), "No row 7");
        assert_eq!(again.to_string(), "AppError: No row 7");
    }

    #[test]
    fn a_class_of_javascript_is_known_by_its_name() {
        let e = own("RangeError", &["RangeError"], &made(&Value::Undefined, vec![]));
        assert!(matches!(e, Error::Thrown { name: "RangeError", ref message, .. } if message.is_empty()));
        assert!(matches!(is_own(&caught(e), "RangeError"), Value::Bool(true)));
        assert!(matches!(is_own(&caught(crate::error(404, "x")), ""), Value::Bool(true)));
    }
}
