//! The methods of texts and lists that read an end, a part or an item of them, as JavaScript does.

use super::{byte_at, is_js_space, position, strict_eq, utf16};
use crate::Value;

/// `at` as a place in something of this length, where a negative one counts from the end.
#[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn place(at: &Value, len: usize, from_end: bool) -> Option<usize> {
    let n = at.to_number();
    let n = if n.is_nan() { 0.0 } else { n.trunc() };
    let n = if n < 0.0 && from_end { len as f64 + n } else { n };
    (n >= 0.0 && n < len as f64).then_some(n as usize)
}

/// The unit of UTF-16 at a place. Half of a character is replaced.
fn letter(text: &str, at: &Value, from_end: bool) -> Option<Value> {
    if text.is_ascii() {
        let at = place(at, text.len(), from_end)?;
        return Some(Value::str(&text[at..=at]));
    }
    let units = utf16(text);
    let at = place(at, units.len(), from_end)?;
    Some(Value::str(String::from_utf16_lossy(&units[at..=at])))
}

impl Value {
    /// `text.charAt(at)`: an empty text where there is none.
    #[must_use]
    pub fn char_at(&self, at: &Value) -> Value {
        letter(&self.to_js_string(), at, false).unwrap_or_else(|| Value::str(""))
    }

    /// `text.charCodeAt(at)`: `NaN` where there is none.
    #[must_use]
    pub fn char_code_at(&self, at: &Value) -> Value {
        let text = self.to_js_string();
        let unit = if text.is_ascii() {
            place(at, text.len(), false).map(|at| f64::from(text.as_bytes()[at]))
        } else {
            let units = utf16(&text);
            place(at, units.len(), false).map(|at| f64::from(units[at]))
        };
        Value::Number(unit.unwrap_or(f64::NAN))
    }

    /// `text.codePointAt(at)`: `undefined` where there is none.
    #[must_use]
    pub fn code_point_at(&self, at: &Value) -> Value {
        let text = self.to_js_string();
        if text.is_ascii() {
            return place(at, text.len(), false)
                .map(|at| Value::from(u32::from(text.as_bytes()[at])))
                .unwrap_or_default();
        }
        let units = utf16(&text);
        let Some(at) = place(at, units.len(), false) else { return Value::Undefined };
        let letter = char::decode_utf16(units[at..].iter().copied()).next();
        // The second half of a character has a number of its own.
        letter
            .map(|c| Value::from(c.map_or_else(|half| u32::from(half.unpaired_surrogate()), u32::from)))
            .unwrap_or_default()
    }

    /// `at(place)` on arrays and strings: `-1` is the last one.
    #[must_use]
    pub fn item_at(&self, at: &Value) -> Value {
        match self {
            Value::Array(items) => place(at, items.len(), true).map(|at| items[at].clone()),
            Value::Children(c) => return c.value.item_at(at),
            _ => letter(&self.to_js_string(), at, true),
        }
        .unwrap_or_default()
    }

    /// `lastIndexOf` on arrays (strict equality) and strings (UTF-16 index).
    #[must_use]
    #[allow(clippy::cast_precision_loss)]
    pub fn last_index_of(&self, needle: &Value) -> Value {
        let found = match self {
            Value::Array(items) => items.iter().rposition(|item| strict_eq(item, needle)),
            Value::String(text) => text.rfind(&*needle.to_js_string()).map(|at| text[..at].encode_utf16().count()),
            Value::Children(c) => return c.value.last_index_of(needle),
            _ => None,
        };
        Value::Number(found.map_or(-1.0, |at| at as f64))
    }

    #[must_use]
    pub fn trim_start(&self) -> Value {
        Value::str(self.to_js_string().trim_start_matches(is_js_space))
    }

    #[must_use]
    pub fn trim_end(&self) -> Value {
        Value::str(self.to_js_string().trim_end_matches(is_js_space))
    }

    /// `text.substring(a, b)`: the part between two places, whichever is the first.
    #[must_use]
    pub fn substring(&self, a: &Value, b: &Value) -> Value {
        let text = self.to_js_string();
        let len = text.encode_utf16().count();
        let (a, b) = (position(a, len, 0), position(b, len, len));
        let (from, to) = (a.min(b), a.max(b));
        match (byte_at(&text, from), byte_at(&text, to)) {
            (Some(from), Some(to)) => Value::str(&text[from..to]),
            // Half of a character.
            _ => Value::str(String::from_utf16_lossy(&utf16(&text)[from..to])),
        }
    }

    /// `list.flat()`: the items of the arrays in it, one level deep.
    #[must_use]
    pub fn flat(&self) -> Value {
        let mut all = Vec::new();
        for item in self.items() {
            match item {
                Value::Array(items) => all.extend(items.iter().cloned()),
                one => all.push(one.clone()),
            }
        }
        Value::array(all)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(value: &Value) -> String {
        value.to_js_string()
    }

    #[test]
    fn a_place_counts_units_of_utf_16_and_from_the_end() {
        let word = Value::str("aé日b");
        let at = |n: f64| text(&word.item_at(&Value::Number(n)));
        assert_eq!([at(0.0), at(2.9), at(-1.0), at(-4.0)], ["a", "日", "b", "a"]);
        assert!(matches!(word.item_at(&Value::Number(4.0)), Value::Undefined));
        assert!(matches!(word.item_at(&Value::Number(-5.0)), Value::Undefined));
        assert_eq!(text(&word.char_at(&Value::Number(-1.0))), "");
        assert_eq!(text(&word.char_at(&Value::Number(f64::NAN))), "a");
        assert!(matches!(Value::str("").item_at(&Value::Number(0.0)), Value::Undefined));
    }

    #[test]
    fn a_part_begins_at_the_first_of_two_places() {
        let word = Value::str("a😀bc");
        let part = |a: f64, b: f64| text(&word.substring(&Value::Number(a), &Value::Number(b)));
        assert_eq!([part(3.0, 0.0), part(-5.0, 1.0), part(4.0, 99.0), part(2.0, 2.0)], ["a😀", "a", "c", ""]);
        assert_eq!(text(&word.substring(&Value::Number(3.0), &Value::Undefined)), "bc");
    }

    #[test]
    fn the_last_one_is_found_and_ends_are_cut() {
        let number = |value: &Value| value.to_number();
        assert!((number(&Value::str("a😀a").last_index_of(&Value::str("a"))) - 3.0).abs() < f64::EPSILON);
        assert!((number(&Value::str("abc").last_index_of(&Value::str(""))) - 3.0).abs() < f64::EPSILON);
        assert!((number(&Value::str("abc").last_index_of(&Value::str("x"))) + 1.0).abs() < f64::EPSILON);
        let blank = Value::str("\u{feff} a \u{85}\n");
        assert_eq!(text(&blank.trim_start()), "a \u{85}\n");
        assert_eq!(text(&blank.trim_end()), "\u{feff} a \u{85}");
        let nested = Value::array(vec![Value::array(vec![Value::Null, Value::array(vec![])]), Value::Number(1.0)]);
        assert_eq!(nested.flat().items().len(), 3);
    }
}
