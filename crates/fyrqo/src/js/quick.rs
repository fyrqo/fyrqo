//! JSON as nearly every request has it, read in one pass over its text. What is unusual or wrong is left to the reader
//! of `json.rs`, which also says what is wrong with it.

use super::json::as_it_is;
use super::{Fields, Key, Value};
use std::borrow::Cow;
use std::sync::Arc;

/// How many lists and objects may be inside each other here.
const LEVELS: usize = 64;

/// As many digits make a number that an `f64` has exactly.
const EXACT: usize = 15;

/// The value of `text`, or `None` where the other reader has to look.
pub(super) fn read(text: &str) -> Option<Value> {
    let mut json = Reader { text, at: 0 };
    let value = json.value(0)?;
    json.next().is_none().then_some(value)
}

struct Reader<'a> {
    text: &'a str,
    /// How far it is read.
    at: usize,
}

impl<'a> Reader<'a> {
    fn rest(&self) -> &[u8] {
        self.text.as_bytes().get(self.at..).unwrap_or_default()
    }

    fn here(&self) -> Option<u8> {
        self.text.as_bytes().get(self.at).copied()
    }

    /// The next byte that is no space.
    fn next(&mut self) -> Option<u8> {
        while let Some(b' ' | b'\n' | b'\r' | b'\t') = self.here() {
            self.at += 1;
        }
        self.here()
    }

    /// Goes past `byte` where it comes next.
    fn takes(&mut self, byte: u8) -> bool {
        let there = self.next() == Some(byte);
        self.at += usize::from(there);
        there
    }

    /// After an item of a list or an object: whether another one follows, or `end`.
    fn goes_on(&mut self, end: u8) -> Option<bool> {
        if self.takes(b',') { Some(true) } else { self.takes(end).then_some(false) }
    }

    fn value(&mut self, level: usize) -> Option<Value> {
        match self.next()? {
            b'"' => self.string().map(Value::str),
            b'{' => self.object(level + 1),
            b'[' => self.list(level + 1),
            b't' => self.word("true", Value::Bool(true)),
            b'f' => self.word("false", Value::Bool(false)),
            b'n' => self.word("null", Value::Null),
            _ => self.number(),
        }
    }

    fn word(&mut self, word: &str, value: Value) -> Option<Value> {
        let there = self.rest().starts_with(word.as_bytes());
        self.at += word.len();
        there.then_some(value)
    }

    fn list(&mut self, level: usize) -> Option<Value> {
        self.at += 1;
        let mut items = Vec::new();
        let mut more = level <= LEVELS && !self.takes(b']');
        while more {
            items.push(self.value(level)?);
            more = self.goes_on(b']')?;
        }
        (level <= LEVELS).then(|| Value::array(items))
    }

    fn object(&mut self, level: usize) -> Option<Value> {
        self.at += 1;
        let mut fields = Fields::default();
        let mut more = level <= LEVELS && !self.takes(b'}');
        while more {
            if self.next()? != b'"' {
                return None;
            }
            let key = Key::from(self.string()?);
            if !self.takes(b':') {
                return None;
            }
            // The last one of a name counts, at the place of the first.
            let value = self.value(level)?;
            fields.set(key, value);
            more = self.goes_on(b'}')?;
        }
        (level <= LEVELS).then(|| Value::Object(Arc::new(fields.into())))
    }

    /// The string that begins here. One without escapes needs no copy.
    fn string(&mut self) -> Option<Cow<'a, str>> {
        let from = self.at;
        self.at += 1;
        let mut escapes = false;
        loop {
            self.at += as_it_is(self.rest());
            match self.here()? {
                b'"' => break,
                b'\\' => {
                    escapes = true;
                    // The one after it does not end the string. Within a letter of several bytes the search goes on.
                    self.at += 2;
                }
                _ => return None,
            }
        }
        self.at += 1;
        let text = self.text.get(from..self.at)?;
        if escapes {
            return serde_json::from_str(text).ok().map(Cow::Owned);
        }
        text.get(1..text.len() - 1).map(Cow::Borrowed)
    }

    /// Goes past the digits that come, at least one: how many, and the number they make while it is small.
    fn digits(&mut self) -> Option<(usize, u64)> {
        let (from, mut number) = (self.at, 0u64);
        while let Some(digit @ b'0'..=b'9') = self.here() {
            number = number.wrapping_mul(10).wrapping_add(u64::from(digit - b'0'));
            self.at += 1;
        }
        (self.at > from).then_some((self.at - from, number))
    }

    fn number(&mut self) -> Option<Value> {
        let from = self.at;
        let negative = self.here() == Some(b'-');
        self.at += usize::from(negative);
        let zero = self.here() == Some(b'0');
        let (count, number) = self.digits()?;
        if zero && count > 1 {
            return None;
        }
        let mut whole = count <= EXACT;
        if self.here() == Some(b'.') {
            whole = false;
            self.at += 1;
            self.digits()?;
        }
        if let Some(b'e' | b'E') = self.here() {
            whole = false;
            self.at += 1;
            self.at += usize::from(matches!(self.here(), Some(b'+' | b'-')));
            self.digits()?;
        }
        if whole {
            #[allow(clippy::cast_precision_loss)]
            let number = number as f64;
            return Some(Value::Number(if negative { -number } else { number }));
        }
        let number = self.text.get(from..self.at)?.parse::<f64>().ok()?;
        number.is_finite().then_some(Value::Number(number))
    }
}

#[cfg(test)]
mod tests {
    use super::super::json::read_anything;
    use super::{LEVELS, Value, read};

    fn both(text: &str) -> [Option<String>; 2] {
        [read(text), read_anything(text.as_bytes()).ok()].map(|value| value.map(|v: Value| format!("{v:?}")))
    }

    #[test]
    fn it_reads_what_the_other_reader_does() {
        let deep = "[".repeat(LEVELS) + &"]".repeat(LEVELS);
        let texts = [
            " { \"a\" : [ 1 , -2.5 , true , false , null ] , \"b\" : { } , \"\" : [ ] }\n",
            r#"{"a":1,"b":2,"a":"\u00e9 \" \\ \/ \ud83d\ude00","\n":"é"}"#,
            "[0,-0,0.1,-0.0,1e3,1E-7,2.5e+3,999999999999999,1234567890123456,9007199254740993,0.30000000000000004,1e-400]",
            "\"\"",
            &deep,
        ];
        for text in texts {
            let [quick, other] = both(text);
            assert!(quick.is_some(), "{text}");
            assert_eq!(quick, other, "{text}");
        }
    }

    /// Texts with a byte left out, put in or made another: it never reads one that the other reader refuses, or in
    /// another way.
    #[test]
    fn it_leaves_what_is_wrong_to_the_other_reader() {
        let text = r#"{"ab":[1.5,-20,"x\n",true,null],"c":{"d":false,"e":1e2},"é":"\u00e9\\"}"#;
        let (mut quick, mut wrong) = (0, 0);
        for at in 0..text.len() {
            for new in ["", " ", "\"", "\\", ",", ":", "[", "}", "0", "-", ".", "e", "n", "\n", "\u{1}", "ü", "/"] {
                for cut in [0, 1] {
                    let (Some(before), Some(after)) = (text.get(..at), text.get(at + cut..)) else { continue };
                    let changed = format!("{before}{new}{after}");
                    let [read, other] = both(&changed);
                    assert!(read.is_none() || read == other, "{changed}");
                    quick += usize::from(read.is_some());
                    wrong += usize::from(other.is_none());
                    assert_eq!(read.is_some(), other.is_some(), "{changed}");
                }
            }
        }
        assert!(quick > 100 && wrong > 1000, "{quick} {wrong}");
    }

    #[test]
    fn a_deep_or_a_huge_one_is_for_the_other_reader() {
        let deep = "[".repeat(LEVELS + 1) + &"]".repeat(LEVELS + 1);
        assert!(read(&deep).is_none() && read_anything(deep.as_bytes()).is_ok());
        assert!(read("1e400").is_none());
    }
}
