//! The text of a [`Value`](super::Value): a whole one, or a part of one that shares its memory.

use std::sync::Arc;

/// A text, cheap to clone. What `slice` gives points into the text it was cut from.
#[derive(Clone)]
pub struct Str(Kept);

// Two words, as `Arc<str>` alone: a `Value` is no larger for it (see the test).
#[derive(Clone)]
enum Kept {
    Whole(Arc<str>),
    Part(Arc<Part>),
}

/// Under so many bytes a copy takes no more memory than a part.
const SHORT: usize = 64;

struct Part {
    whole: Arc<str>,
    from: usize,
    to: usize,
}

impl Str {
    /// The bytes `from..to` of this text. A part under half of the text it would keep in memory is copied, so the ever
    /// shorter parts that a function which calls itself holds take no more than twice the first text.
    pub(crate) fn part(&self, from: usize, to: usize) -> Str {
        let (whole, start) = match &self.0 {
            Kept::Whole(whole) => (whole, 0),
            Kept::Part(part) => (&part.whole, part.from),
        };
        if to - from == self.len() {
            return self.clone();
        }
        if to - from < SHORT || (to - from) * 2 < whole.len() {
            return self[from..to].into();
        }
        Str(Kept::Part(Arc::new(Part { whole: whole.clone(), from: start + from, to: start + to })))
    }
}

impl std::ops::Deref for Str {
    type Target = str;
    #[inline]
    fn deref(&self) -> &str {
        match &self.0 {
            Kept::Whole(text) => text,
            Kept::Part(part) => &part.whole[part.from..part.to],
        }
    }
}

impl<T: Into<Arc<str>>> From<T> for Str {
    #[inline]
    fn from(text: T) -> Str {
        Str(Kept::Whole(text.into()))
    }
}

impl AsRef<str> for Str {
    fn as_ref(&self) -> &str {
        self
    }
}

impl std::fmt::Debug for Str {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        std::fmt::Debug::fmt(&**self, f)
    }
}
impl std::fmt::Display for Str {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        std::fmt::Display::fmt(&**self, f)
    }
}
impl PartialEq for Str {
    fn eq(&self, other: &Str) -> bool {
        **self == **other
    }
}
impl Eq for Str {}
impl std::hash::Hash for Str {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        (**self).hash(state);
    }
}

#[cfg(test)]
mod tests {
    use super::Str;
    use crate::Value;

    #[test]
    fn a_text_that_can_be_a_part_takes_no_more_room() {
        assert_eq!(size_of::<Str>(), size_of::<std::sync::Arc<str>>());
        assert_eq!(size_of::<Value>(), 24);
    }

    /// Where the text of a value is in memory.
    fn place(v: &Value) -> usize {
        v.as_str().unwrap().as_ptr() as usize
    }

    #[test]
    fn a_function_that_calls_itself_with_a_shorter_text_holds_no_copy_of_it() {
        let whole = Value::str("a".repeat(1000));
        let (mut held, mut places) = (vec![whole.clone()], std::collections::BTreeSet::from([place(&whole)]));
        while held.last().unwrap().truthy() {
            let next = held.last().unwrap().slice(&1.into(), &Value::Undefined);
            // One that starts right behind the start of the one before it shares its memory.
            if place(&next) != place(held.last().unwrap()) + 1 {
                places.insert(place(&next));
            }
            held.push(next);
        }
        assert_eq!(held.len(), 1001);
        // The whole one, its halves, and each short one.
        assert!(places.len() < 80, "{} texts", places.len());
        assert_eq!(place(&whole.slice(&0.into(), &(-1).into())), place(&whole));
        let spaced = Value::str(format!("  {}\n", "b".repeat(100)));
        assert_eq!((place(&spaced.trim()), spaced.trim().as_str().unwrap().len()), (place(&spaced) + 2, 100));
    }

    #[test]
    fn a_part_is_cut_where_javascript_cuts() {
        // Characters of one, two, three and four bytes; the last is two units of UTF-16.
        let text = "aé日😀".repeat(30);
        let units: Vec<u16> = text.encode_utf16().collect();
        let value = Value::str(text);
        let of = |v: &Value, from: usize, to: usize| v.slice(&from.into(), &to.into()).to_js_string();
        for from in 0..units.len() {
            for to in from..=units.len() {
                assert_eq!(of(&value, from, to), String::from_utf16_lossy(&units[from..to]), "{from}..{to}");
            }
        }
        // A part of a part.
        let part = value.slice(&1.into(), &(-2).into());
        let units = &units[1..units.len() - 2];
        for from in 0..20 {
            let to = units.len() - from;
            assert_eq!(of(&part, from, to), String::from_utf16_lossy(&units[from..to]));
        }
        assert_eq!(part.length().to_number(), units.len() as f64);
        assert_eq!(value.slice(&5.into(), &5.into()).as_str(), Some(""));
    }
}
