//! Texts that a loop reads letter by letter: `for (let i = 0; i < text.length; i++) if (text[i] === ',') n++`.

use super::{Fault, Value};
use std::sync::{Arc, OnceLock};

/// What a loop finds out about a text the first time it reads its length or a letter. JavaScript counts in units of
/// UTF-16, which a [`Value`] would have to look for from the start of the text each time.
#[derive(Clone, Debug, Default)]
pub struct Letters {
    /// The units of a text in which one is not always one byte.
    units: OnceLock<Option<Arc<[u16]>>>,
}

impl Letters {
    fn of(&self, text: &str) -> Option<&[u16]> {
        self.units.get_or_init(|| (!text.is_ascii()).then(|| text.encode_utf16().collect())).as_deref()
    }
}

impl Value {
    /// `text.length` in a loop that has `letters` of this value alone.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    pub fn read_length(&self, letters: &Letters) -> Result<Value, Fault> {
        match self {
            Value::Array(items) => Ok(Value::Number(items.len() as f64)),
            Value::String(text) => Ok(Value::Number(letters.of(text).map_or(text.len(), <[u16]>::len) as f64)),
            other => other.read("length"),
        }
    }

    /// `text[key]` in a loop that has `letters` of this value alone.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn read_letter(&self, letters: &Letters, key: &Value) -> Result<Value, Fault> {
        match (self, key) {
            (Value::Array(_), _) => Ok(self.index(key)),
            (Value::String(text), Value::Number(n)) if is_position(*n) => {
                let at = *n as usize;
                Ok(match letters.of(text) {
                    None => text.get(at..=at).map(Value::str),
                    Some(units) => units.get(at).map(|unit| Value::str(String::from_utf16_lossy(&[*unit]))),
                }
                .unwrap_or_default())
            }
            _ => self.read_at(key),
        }
    }
}

/// Whether `n` is a position that a list can have.
#[inline]
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::float_cmp)]
pub(super) fn is_position(n: f64) -> bool {
    // `fract` is a call of a function on processors without SSE 4.1. The last number that 32 bits hold is no position.
    f64::from(n as u32) == n && n < 4_294_967_295.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::js::strict_eq;

    #[test]
    fn a_loop_reads_what_a_single_read_gives() {
        let keys: Vec<Value> = [-1.0, -0.0, 0.0, 0.5, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 1e10, f64::NAN, f64::INFINITY]
            .map(Value::Number)
            .into_iter()
            .chain(["1", "length", "x"].map(Value::str))
            .collect();
        let list = Value::array(vec![Value::Null, Value::Number(1.0)]);
        for value in [Value::str(""), Value::str("abcd"), Value::str("aé日😀b"), list, Value::Number(1.0)] {
            let letters = Letters::default();
            assert!(strict_eq(&value.read_length(&letters).unwrap(), &value.read("length").unwrap()));
            for key in &keys {
                let (one, other) = (value.read_letter(&letters, key).unwrap(), value.read_at(key).unwrap());
                assert!(strict_eq(&one, &other), "{value:?}[{key:?}]");
            }
        }
        for missing in [Value::Undefined, Value::Null] {
            let letters = Letters::default();
            let (one, other) = (missing.read_letter(&letters, &keys[0]), missing.read_at(&keys[0]));
            assert_eq!(one.unwrap_err().to_string(), other.unwrap_err().to_string());
            assert!(missing.read_length(&letters).is_err());
        }
    }

    #[test]
    fn a_long_text_takes_as_long_as_its_letters() {
        let started = std::time::Instant::now();
        for end in ["x", "é"] {
            let text = Value::str("abc,".repeat(100_000) + end);
            let (letters, mut commas, mut at) = (Letters::default(), 0, 0.0);
            while at < text.read_length(&letters).unwrap().to_number() {
                commas += usize::from(text.read_letter(&letters, &Value::Number(at)).unwrap().as_str() == Some(","));
                at += 1.0;
            }
            assert_eq!(commas, 100_000);
        }
        // From the start each time, that would be more than 100,000,000,000 letters.
        assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    }
}
