//! Text that a loop adds to: `for (const row of rows) csv += line(row)`.

use super::{Value, primitive};
use std::sync::OnceLock;

/// A `let` whose text grows in place, as in a JavaScript engine. A [`Value`] has its text whole: with one, each line
/// would copy all of those before it.
#[derive(Clone, Debug, Default)]
pub struct Text {
    text: String,
    /// The text as a value, until more is added.
    read: OnceLock<Value>,
}

impl Text {
    pub fn new(start: &Value) -> Text {
        Text { text: start.to_js_string(), read: OnceLock::new() }
    }

    /// `text += value`.
    pub fn push(&mut self, value: &Value) {
        self.read.take();
        match primitive(value) {
            Value::String(more) => self.text.push_str(&more),
            other => self.text.push_str(&other.to_js_string()),
        }
    }

    /// The text where it is read. One that a loop reads after each line is copied each time.
    pub fn value(&self) -> &Value {
        self.read.get_or_init(|| Value::str(self.text.as_str()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::js::add;

    #[test]
    fn what_is_added_is_added_as_javascript_does() {
        let start = Value::str("a");
        let (mut text, mut whole) = (Text::new(&start), start);
        let list = Value::array(vec![Value::Number(1.0), Value::Null, Value::str("é")]);
        for value in [Value::str("b\n"), Value::Number(0.5), Value::Null, Value::Undefined, list, Value::Bool(true)] {
            text.push(&value);
            whole = add(&whole, &value);
            assert_eq!(text.value().to_js_string(), whole.to_js_string());
        }
        assert_eq!(whole.to_js_string(), "ab\n0.5nullundefined1,,étrue");
        // It may be added to itself.
        let twice = text.value().clone();
        text.push(&twice);
        assert_eq!(text.value().to_js_string(), whole.to_js_string().repeat(2));
    }

    #[test]
    fn a_long_text_takes_as_long_as_its_lines() {
        let line = Value::str("0123456789;a customer with a name;12.50;2026-12-24;paid;x\n");
        let started = std::time::Instant::now();
        let mut text = Text::new(&Value::str(""));
        for _ in 0..200_000 {
            text.push(&line);
        }
        assert_eq!(text.value().length().to_number(), 200_000.0 * line.length().to_number());
        // Copied whole for each line, that would be more than 1,000 GB.
        assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    }
}
