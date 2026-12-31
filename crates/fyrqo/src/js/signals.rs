//! Signals that code hands on: to another component, or in an object or a list. Where a component makes one and reads
//! it by its name, compiled code has the value itself.

use super::{Fields, Key, Value};

/// The names of such an object. An app's own `{ value: 1 }` has others at another address, so it is no signal.
static SIGNAL: [Key; 1] = [Key::fixed("value")];

impl Value {
    /// A signal or a computed with this value: code reads `value` of it, and a page shows it as its value.
    #[must_use]
    pub fn signal(value: Value) -> Value {
        Value::record(&SIGNAL, [value])
    }

    /// What a page shows: the value of a signal, or this value itself.
    #[inline]
    #[must_use]
    pub fn behind(&self) -> &Value {
        let mut shown = self;
        while let Value::Object(o) = shown
            && let Fields::Written(names, values) = &***o
            && std::ptr::eq(names.as_ptr(), SIGNAL.as_ptr())
            && let Some(value) = values.first()
        {
            shown = value;
        }
        shown
    }
}

/// The same for a value that nobody else needs.
#[must_use]
pub fn read(value: Value) -> Value {
    let shown = value.behind();
    if std::ptr::eq(shown, &raw const value) { value } else { shown.clone() }
}

/// `count.peek()` of a signal that code was given.
///
/// # Errors
/// When it is no signal, as JavaScript does.
pub fn peek(value: &Value) -> crate::Result<Value> {
    let held = value.behind();
    if std::ptr::eq(held, value) {
        return Err(super::thrown("TypeError", "peek is not a function"));
    }
    Ok(value.get("value"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::html::{attr, esc, raw};

    #[test]
    fn a_page_shows_a_signal_as_its_value() {
        let of = |value: Value| Value::signal(value);
        let text = of(Value::str("a<"));
        assert_eq!(text.get("value").to_js_string(), "a<");
        assert_eq!(esc(&text), "a&lt;");
        assert_eq!(esc(&of(of(Value::from(2)))), "2");
        assert_eq!(esc(&Value::array(vec![text.clone(), of(Value::Null)])), "a&lt;");
        assert_eq!(attr("title", &text), " title=\"a&lt;\"");
        assert_eq!(attr("hidden", &of(Value::Bool(false))), "");
        assert_eq!(attr("class", &of(Value::array(vec![Value::str("b"), Value::Null]))), " class=\"b\"");
        assert_eq!(raw(&of(Value::str("<b>"))), "<b>");
        assert_eq!(crate::js::rows(of(Value::from(vec!["x", "y"]))).items().len(), 2);
        assert!(!read(of(Value::Bool(false))).truthy());
        assert_eq!(peek(&of(Value::from(3))).unwrap().to_js_string(), "3");
    }

    #[test]
    fn an_object_of_the_app_with_a_value_is_no_signal() {
        let own = Value::object([("value", Value::from(1))]);
        assert_eq!(read(own.clone()).get("value").to_js_string(), "1");
        assert!(matches!(own.behind(), Value::Object(_)));
        assert!(peek(&own).is_err());
    }
}
