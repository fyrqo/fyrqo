//! Lists and texts that a loop reads item by item: `for (let i = 0; i < text.length; i++) if (text[i] === ',') n++`.

use super::{Constant, Fault, Value};
use std::sync::{Arc, OnceLock};

/// What a read of an item that is not there gives.
pub(super) const NOTHING: &Value = &Value::Undefined;

/// The text of one ASCII letter: a loop over a text makes none of its own.
#[inline]
fn letter(byte: u8) -> &'static Value {
    static ASCII: Constant = Constant::new();
    let all = ASCII.data(|| Value::array((0..128_u8).map(|i| Value::str(String::from(char::from(i)))).collect()));
    match all {
        Value::Array(all) => all.get(usize::from(byte)).unwrap_or(NOTHING),
        _ => NOTHING,
    }
}

/// A value that a loop reads and does not change. What it is, is found out once, before the loop. A read then lends the
/// item of a list, where a copy would be made and dropped each time.
#[derive(Debug)]
pub struct Items<'a> {
    value: &'a Value,
    kind: Kind<'a>,
}

#[derive(Debug)]
enum Kind<'a> {
    List(&'a [Value]),
    /// JavaScript counts a text in units of UTF-16, which a [`Value`] would have to look for from its start at each read.
    /// The first read finds out whether one is always one byte, and otherwise what they are.
    Text(&'a str, OnceLock<Option<Arc<[u16]>>>),
    Other,
}

#[inline]
fn units<'u>(text: &str, units: &'u OnceLock<Option<Arc<[u16]>>>) -> Option<&'u [u16]> {
    units.get_or_init(|| (!text.is_ascii()).then(|| text.encode_utf16().collect())).as_deref()
}

/// Whether `n` is a position that a list can have.
#[inline]
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss, clippy::float_cmp)]
pub(super) fn is_position(n: f64) -> bool {
    // `fract` is a call of a function on processors without SSE 4.1. The last number that 32 bits hold is no position.
    f64::from(n as u32) == n && n < 4_294_967_295.0
}

impl<'a> Items<'a> {
    #[inline]
    #[must_use]
    pub fn of(value: &'a Value) -> Items<'a> {
        let kind = match value {
            Value::Array(items) => Kind::List(items),
            Value::String(text) => Kind::Text(text, OnceLock::new()),
            _ => Kind::Other,
        };
        Items { value, kind }
    }

    /// `value.length`, as the number it is calculated with.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    #[allow(clippy::cast_precision_loss)]
    pub fn count(&self) -> Result<f64, Fault> {
        match &self.kind {
            Kind::List(items) => Ok(items.len() as f64),
            Kind::Text(text, found) => Ok(units(text, found).map_or(text.len(), <[u16]>::len) as f64),
            Kind::Other => self.value.read("length").map(|length| length.to_number()),
        }
    }

    /// `value.length`.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    pub fn length(&self) -> Result<Value, Fault> {
        match self.kind {
            Kind::Other => self.value.read("length"),
            _ => self.count().map(Value::Number),
        }
    }

    /// `value[at]`. What is not there to lend is put into `made`.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn at<'r>(&'r self, at: f64, made: &'r mut Value) -> Result<&'r Value, Fault> {
        match &self.kind {
            Kind::List(items) if is_position(at) => Ok(items.get(at as usize).unwrap_or(NOTHING)),
            Kind::Text(text, found) if is_position(at) && units(text, found).is_none() => {
                Ok(text.as_bytes().get(at as usize).map_or(NOTHING, |byte| letter(*byte)))
            }
            _ => self.make(at, made),
        }
    }
    #[cold]
    fn make<'r>(&self, at: f64, made: &'r mut Value) -> Result<&'r Value, Fault> {
        *made = self.any(&Value::Number(at))?;
        Ok(made)
    }

    /// `value[at] === text`, without a value for either.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[inline]
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn is(&self, at: f64, text: &str) -> Result<bool, Fault> {
        match (&self.kind, text.as_bytes()) {
            (Kind::Text(own, found), [one]) if is_position(at) && units(own, found).is_none() => {
                Ok(own.as_bytes().get(at as usize) == Some(one))
            }
            _ => Ok(self.at(at, &mut Value::Undefined)?.is_text(text)),
        }
    }

    /// `value[key]`, whatever `key` is.
    ///
    /// # Errors
    /// A `TypeError` for `null` and `undefined`.
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    pub fn any(&self, key: &Value) -> Result<Value, Fault> {
        match (&self.kind, key) {
            (Kind::Text(text, found), Value::Number(n)) if is_position(*n) => {
                let at = *n as usize;
                Ok(match units(text, found) {
                    None => text.get(at..=at).map(Value::str),
                    Some(units) => units.get(at).map(|unit| Value::str(String::from_utf16_lossy(&[*unit]))),
                }
                .unwrap_or_default())
            }
            _ => self.value.read_at(key),
        }
    }
}

impl Value {
    /// `value === text`, without a value for `text`.
    #[inline]
    pub fn is_text(&self, text: &str) -> bool {
        matches!(self, Value::String(own) if **own == *text)
    }

    /// `value ?? other`.
    #[inline]
    #[must_use]
    pub fn or<'a>(&'a self, other: &'a Value) -> &'a Value {
        if self.is_nullish() { other } else { self }
    }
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
            let items = Items::of(&value);
            let length = value.read("length").unwrap();
            assert!(strict_eq(&items.length().unwrap(), &length));
            assert_eq!(items.count().unwrap().to_bits(), length.to_number().to_bits());
            for key in &keys {
                let other = value.read_at(key).unwrap();
                assert!(strict_eq(&items.any(key).unwrap(), &other), "{value:?}[{key:?}]");
                let Value::Number(at) = *key else { continue };
                let mut made = Value::Undefined;
                let lent = items.at(at, &mut made).unwrap();
                assert!(strict_eq(lent, &other), "{value:?}[{at}]");
                let or = Value::str("or");
                assert!(strict_eq(lent.or(&or), if other.is_nullish() { &or } else { &other }));
                for text in ["a", "日", "\u{fffd}", "", "ab"] {
                    let same = strict_eq(&other, &Value::str(text));
                    assert_eq!(items.is(at, text).unwrap(), same, "{value:?}[{at}] {text}");
                    assert_eq!(lent.is_text(text), same);
                }
            }
        }
        for missing in [Value::Undefined, Value::Null] {
            let (items, mut made) = (Items::of(&missing), Value::Undefined);
            let said = missing.read_at(&keys[0]).unwrap_err().to_string();
            assert_eq!(items.any(&keys[0]).unwrap_err().to_string(), said);
            assert_eq!(items.at(-1.0, &mut made).unwrap_err().to_string(), said);
            assert!(items.is(0.0, "a").is_err() && items.count().is_err() && items.length().is_err());
        }
    }

    #[test]
    fn adding_in_place_is_adding() {
        let list = Value::array(vec![Value::Number(1.0), Value::str("a")]);
        let all = [Value::Undefined, Value::Null, Value::Bool(true), Value::Number(-0.0), Value::Number(0.1), list]
            .into_iter()
            .chain(["", "1", "é"].map(Value::str))
            .collect::<Vec<_>>();
        for a in &all {
            for b in &all {
                let mut sum = a.clone();
                sum += b;
                let other = crate::js::add(a, b);
                assert_eq!(format!("{sum:?}"), format!("{other:?}"));
            }
        }
    }

    #[test]
    fn a_long_text_takes_as_long_as_its_letters() {
        let started = std::time::Instant::now();
        for end in ["x", "é"] {
            let text = Value::str("abc,".repeat(100_000) + end);
            let (items, mut commas, mut at) = (Items::of(&text), 0, 0.0);
            while at < items.count().unwrap() {
                commas += usize::from(items.any(&Value::Number(at)).unwrap().is_text(","));
                at += 1.0;
            }
            assert_eq!(commas, 100_000);
        }
        // From the start each time, that would be more than 100,000,000,000 letters.
        assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    }
}
