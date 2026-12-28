//! How texts are made: one of several parts, and one that a loop adds to (`for (const row of rows) csv += line(row)`).

use super::{Value, primitive};
use std::cell::Cell;
use std::sync::OnceLock;

/// A draft that grew larger than this is not kept for the next text.
const KEPT: usize = 4096;

thread_local! {
    /// Where [`drafted`] writes. Its room stays, so a short text asks for memory once: at its own size.
    static DRAFT: Cell<String> = const { Cell::new(String::new()) };
}

/// The text that `write` writes.
pub(super) fn drafted(write: impl FnOnce(&mut String)) -> Value {
    // One that `write` drafts in the meantime finds none, and makes its own.
    let mut draft = DRAFT.try_with(Cell::take).unwrap_or_default();
    write(&mut draft);
    let text = Value::str(draft.as_str());
    if draft.capacity() <= KEPT {
        draft.clear();
        let _ = DRAFT.try_with(|kept| kept.set(draft));
    }
    text
}

/// The text of one character.
pub(super) fn of_char(c: char) -> Value {
    Value::str(&*c.encode_utf8(&mut [0; 4]))
}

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
    fn a_text_of_parts_is_its_own() {
        let inner = |out: &mut String| out.push_str(drafted(|out| out.push('b')).as_str().unwrap());
        let one = drafted(|out| {
            out.push('a');
            inner(out);
            out.push('c');
        });
        let long = drafted(|out| out.push_str(&"é".repeat(KEPT)));
        assert_eq!((one.as_str(), drafted(|_| ()).as_str()), (Some("abc"), Some("")));
        assert_eq!(long.as_str().map(str::len), Some(2 * KEPT));
        assert_eq!(['a', 'é', '😀'].map(of_char).map(|v| v.to_js_string()), ["a", "é", "😀"]);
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
