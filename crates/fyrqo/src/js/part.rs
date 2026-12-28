//! The text of a [`Value`](super::Value): a whole one, or a part of one that shares its memory.

use std::borrow::Cow;
use std::sync::Arc;

/// A text, cheap to clone. A short one is kept in the value itself and asks for no memory. What `slice` gives points
/// into the text it was cut from.
#[derive(Clone)]
pub struct Str(Kept);

// The kind takes one byte, in which a `Value` keeps its own kind as well: it is no larger than a text (see the test).
#[derive(Clone)]
enum Kept {
    /// The first bytes are the text.
    Short(u8, [u8; INLINE]),
    /// One that is written in the code.
    Fixed(&'static str),
    Whole(Arc<str>),
    Part(Arc<Part>),
}

/// So many bytes are left beside the kind and the length of a text where the others have a pointer and a length.
const INLINE: usize = 22;

/// Under so many bytes a copy takes no more memory than a part.
const SHORT: usize = 64;

struct Part {
    whole: Whole,
    from: usize,
    to: usize,
}

/// The text a part is cut from.
#[derive(Clone)]
enum Whole {
    Fixed(&'static str),
    Shared(Arc<str>),
}

impl std::ops::Deref for Whole {
    type Target = str;
    fn deref(&self) -> &str {
        match self {
            Whole::Fixed(text) => text,
            Whole::Shared(text) => text,
        }
    }
}

impl Str {
    /// A text that is written in the code, which needs no copy.
    #[inline]
    #[must_use]
    pub const fn fixed(text: &'static str) -> Str {
        Str(Kept::Fixed(text))
    }

    /// A text of few bytes.
    #[inline]
    #[allow(clippy::cast_possible_truncation)]
    fn short(text: &str) -> Option<Str> {
        let mut bytes = [0; INLINE];
        bytes.get_mut(..text.len())?.copy_from_slice(text.as_bytes());
        Some(Str(Kept::Short(text.len() as u8, bytes)))
    }

    /// The bytes `from..to` of this text. A part under half of the text it would keep in memory is copied, so the ever
    /// shorter parts that a function which calls itself holds take no more than twice the first text.
    pub(crate) fn part(&self, from: usize, to: usize) -> Str {
        if to - from == self.len() {
            return self.clone();
        }
        let (whole, start) = match &self.0 {
            Kept::Short(..) => return self[from..to].into(),
            Kept::Fixed(text) => (Whole::Fixed(text), 0),
            Kept::Whole(text) => (Whole::Shared(text.clone()), 0),
            Kept::Part(part) => (part.whole.clone(), part.from),
        };
        if to - from < SHORT || (to - from) * 2 < whole.len() {
            return self[from..to].into();
        }
        Str(Kept::Part(Arc::new(Part { whole, from: start + from, to: start + to })))
    }
}

impl std::ops::Deref for Str {
    type Target = str;
    #[inline]
    fn deref(&self) -> &str {
        match &self.0 {
            // SAFETY: `short` alone makes these, of the bytes of a whole `&str` and with their number.
            Kept::Short(len, bytes) => unsafe { std::str::from_utf8_unchecked(&bytes[..usize::from(*len)]) },
            Kept::Fixed(text) => text,
            Kept::Whole(text) => text,
            Kept::Part(part) => &part.whole[part.from..part.to],
        }
    }
}

impl From<&str> for Str {
    #[inline]
    fn from(text: &str) -> Str {
        Str::short(text).unwrap_or_else(|| Str(Kept::Whole(text.into())))
    }
}
impl From<Arc<str>> for Str {
    fn from(text: Arc<str>) -> Str {
        Str(Kept::Whole(text))
    }
}
impl From<String> for Str {
    fn from(text: String) -> Str {
        text.as_str().into()
    }
}
impl From<&String> for Str {
    fn from(text: &String) -> Str {
        text.as_str().into()
    }
}
impl From<Box<str>> for Str {
    fn from(text: Box<str>) -> Str {
        (&*text).into()
    }
}
impl From<Cow<'_, str>> for Str {
    fn from(text: Cow<'_, str>) -> Str {
        (&*text).into()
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
    fn a_value_takes_no_more_room_than_the_text_it_can_be() {
        assert_eq!(size_of::<Str>(), 24);
        assert_eq!(size_of::<Value>(), 24);
    }

    #[test]
    fn a_text_is_the_same_however_it_is_kept() {
        for text in [
            "",
            "a",
            "é",
            "0123456789012345678901",
            "01234567890123456789é",
            "01234567890123456789012",
            "日本語日本語日本語",
        ] {
            let whole: std::sync::Arc<str> = text.into();
            let kept = [Str::from(text), Str::from(text.to_string()), Str::fixed(text), Str::from(whole)];
            for one in &kept {
                assert_eq!((&**one, one.clone().len()), (text, text.len()));
                assert!(kept.iter().all(|other| one == other));
            }
        }
        let shares = |text: Str| text.clone().as_ptr() == text.as_ptr();
        assert!(!shares("0123456789012345678901".into()) && shares("01234567890123456789012".into()));
        // A part of a text of the code points into it.
        let code = Value::String(Str::fixed("0123456789012345678901234567890123456789012345678901234567890123456789"));
        assert_eq!(place(&code.slice(&2.into(), &Value::Undefined)), place(&code) + 2);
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
