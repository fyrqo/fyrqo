//! Regular expressions of compiled code. The compiler has written each one out for `regex-lite` (see `patterns.ts`), so
//! that it takes the characters that it takes in JavaScript. Here is what the methods of a text do with it.

use super::{Str, Value, to_uint32};
use regex_lite::{Captures, Regex};
use std::sync::OnceLock;

/// A regular expression where the code uses one, made when it is first asked.
pub struct Pattern {
    source: &'static str,
    /// The groups with a name, and their numbers.
    names: &'static [(&'static str, usize)],
    /// It can tell an emoji from its two halves.
    halves: bool,
    made: OnceLock<Regex>,
}

/// Half of an emoji is a character of the last plane, which JavaScript's own halves never are.
const HALVES: u32 = 0x10_0000;

/// The text that a pattern reads.
struct Read {
    text: Str,
    /// The same with two characters for each emoji, and where these are. For a pattern that can tell.
    apart: Option<(String, Vec<usize>)>,
}

impl Read {
    fn new(text: &Value, halves: bool) -> Read {
        let text = match text {
            Value::String(text) => text.clone(),
            other => other.to_js_string().into(),
        };
        let apart = (halves && has_emoji(&text)).then(|| cut(&text));
        Read { text, apart }
    }

    fn all(&self) -> &str {
        self.apart.as_ref().map_or(&*self.text, |(apart, _)| apart)
    }

    /// The place in the text that `at` stands for.
    fn place(&self, at: usize) -> usize {
        match &self.apart {
            // Each emoji before it has four bytes more here.
            Some((_, emojis)) => at - 4 * emojis.partition_point(|emoji| *emoji < at),
            None => at,
        }
    }

    fn part(&self, from: usize, to: usize) -> Str {
        self.text.part(self.place(from), self.place(to))
    }

    fn part_of(&self, found: &Captures<'_>, group: usize) -> Value {
        found.get(group).map_or(Value::Undefined, |m| Value::String(self.part(m.start(), m.end())))
    }

    /// The place after the next character, for a pattern that found nothing at `at`.
    fn after(&self, at: usize) -> usize {
        at + self.all()[at..].chars().next().map_or(1, char::len_utf8)
    }
}

/// Characters outside the Basic Multilingual Plane, which are two for JavaScript, take four bytes.
fn has_emoji(text: &str) -> bool {
    text.bytes().any(|byte| byte >= 0xF0)
}

fn cut(text: &str) -> (String, Vec<usize>) {
    let (mut apart, mut emojis) = (String::with_capacity(text.len() * 2), Vec::new());
    for c in text.chars() {
        if c.len_utf16() == 1 {
            apart.push(c);
            continue;
        }
        emojis.push(apart.len());
        for unit in c.encode_utf16(&mut [0; 2]) {
            apart.extend(char::from_u32(HALVES + u32::from(*unit) - 0xD800));
        }
    }
    (apart, emojis)
}

/// Counts places as JavaScript does, going on from the last one.
#[derive(Default)]
struct Count {
    at: usize,
    units: usize,
}

impl Count {
    #[allow(clippy::cast_precision_loss)]
    fn to(&mut self, read: &Read, at: usize) -> Value {
        let passed = &read.all()[self.at..at];
        self.units += match &read.apart {
            Some(_) => passed.chars().count(),
            None => passed.chars().map(char::len_utf16).sum(),
        };
        self.at = at;
        Value::Number(self.units as f64)
    }
}

impl Pattern {
    pub const fn new(source: &'static str, names: &'static [(&'static str, usize)]) -> Pattern {
        Pattern { source, names, halves: false, made: OnceLock::new() }
    }

    /// One that reads each emoji as two characters.
    pub const fn of_halves(source: &'static str, names: &'static [(&'static str, usize)]) -> Pattern {
        Pattern { source, names, halves: true, made: OnceLock::new() }
    }

    fn made(&self) -> &Regex {
        self.made.get_or_init(|| match Regex::new(self.source) {
            Ok(made) => made,
            // The compiler lets no such pattern pass.
            Err(error) => panic!("[fyrqo] A regular expression can't be made ({error}): {}", self.source),
        })
    }

    /// Calls `each` with what is found, one after the other, until it gives `false`.
    fn walk(&self, read: &Read, mut each: impl FnMut(&Captures<'_>, (usize, usize)) -> bool) {
        let (made, all, mut at) = (self.made(), read.all(), 0);
        while at <= all.len() {
            let Some(found) = made.captures_at(all, at) else { return };
            let Some(whole) = found.get(0) else { return };
            at = if whole.is_empty() { read.after(whole.end()) } else { whole.end() };
            if !each(&found, (whole.start(), whole.end())) {
                return;
            }
        }
    }

    /// What was found, and the groups.
    fn parts(&self, read: &Read, found: &Captures<'_>) -> Vec<Value> {
        (0..self.made().captures_len()).map(|group| read.part_of(found, group)).collect()
    }

    /// `pattern.test(text)`.
    pub fn test(&self, text: &Value) -> bool {
        match text {
            Value::String(text) if !self.halves || !has_emoji(text) => self.made().is_match(text),
            other => self.made().is_match(Read::new(other, self.halves).all()),
        }
    }

    /// `text.search(pattern)`.
    pub fn search(&self, text: &Value) -> Value {
        let read = Read::new(text, self.halves);
        match self.made().find(read.all()) {
            Some(found) => Count::default().to(&read, found.start()),
            None => Value::Number(-1.0),
        }
    }

    /// `text.match(pattern)` without the flag `g`: a list, or `null`.
    pub fn found(&self, text: &Value) -> Value {
        self.found_at(text, &mut Value::Undefined)
    }

    /// The same, with its `index` in `at`.
    pub fn found_at(&self, text: &Value, at: &mut Value) -> Value {
        let read = Read::new(text, self.halves);
        let mut list = Value::Null;
        self.walk(&read, |found, (start, _)| {
            list = Value::array(self.parts(&read, found));
            *at = Count::default().to(&read, start);
            false
        });
        list
    }

    /// `text.match(pattern)` with the flag `g`: all texts that were found, or `null`.
    pub fn list(&self, text: &Value) -> Value {
        let (read, mut list) = (Read::new(text, self.halves), Vec::new());
        self.walk(&read, |_, (start, end)| {
            list.push(Value::String(read.part(start, end)));
            true
        });
        if list.is_empty() { Value::Null } else { Value::array(list) }
    }

    /// `text.matchAll(pattern)`: a list for each.
    pub fn all(&self, text: &Value) -> Value {
        let (read, mut all) = (Read::new(text, self.halves), Vec::new());
        self.walk(&read, |found, _| {
            all.push(Value::array(self.parts(&read, found)));
            true
        });
        Value::array(all)
    }

    /// The same as pairs of such a list and its `index`.
    pub fn all_at(&self, text: &Value) -> Value {
        let (read, mut all, mut count) = (Read::new(text, self.halves), Vec::new(), Count::default());
        self.walk(&read, |found, (start, _)| {
            all.push(Value::array(vec![Value::array(self.parts(&read, found)), count.to(&read, start)]));
            true
        });
        Value::array(all)
    }

    /// `text.split(pattern, limit)`. The groups are pieces too.
    pub fn split(&self, text: &Value, limit: &Value) -> Value {
        let limit = if matches!(limit, Value::Undefined) { usize::MAX } else { to_uint32(limit.to_number()) as usize };
        let (read, mut pieces, mut from) = (Read::new(text, self.halves), Vec::new(), 0);
        let (made, all) = (self.made(), read.all());
        if limit == 0 || (all.is_empty() && made.is_match(all)) {
            return Value::array(pieces);
        }
        let mut at = 0;
        while at < all.len() {
            let Some(found) = made.captures_at(all, at) else { break };
            let Some(whole) = found.get(0).filter(|whole| whole.start() < all.len()) else { break };
            // Nothing found right after the last piece cuts nothing off.
            if whole.end() == from {
                at = read.after(from);
                continue;
            }
            pieces.push(Value::String(read.part(from, whole.start())));
            pieces.extend((1..made.captures_len()).map(|group| read.part_of(&found, group)));
            if pieces.len() >= limit {
                pieces.truncate(limit);
                return Value::array(pieces);
            }
            (from, at) = (whole.end(), whole.end());
        }
        pieces.push(Value::String(read.part(from, all.len())));
        Value::array(pieces)
    }

    /// `text.replace(pattern, with)` with a text. `all`: the flag `g`.
    pub fn replace(&self, text: &Value, with: &Value, all: bool) -> Value {
        let (read, with) = (Read::new(text, self.halves), with.to_js_string());
        let (mut out, mut last) = (String::with_capacity(read.text.len()), 0);
        self.walk(&read, |found, (start, end)| {
            let (from, to) = (read.place(start), read.place(end));
            out.push_str(&read.text[last..from]);
            self.fill(&mut out, &with, &read, found, (from, to));
            last = to;
            all
        });
        out.push_str(&read.text[last..]);
        Value::str(out)
    }

    /// Adds `with`, with what stands for `$1`, `$&`, `` $` ``, `$'`, `$<name>` and `$$` in it.
    fn fill(&self, out: &mut String, with: &str, read: &Read, found: &Captures<'_>, (from, to): (usize, usize)) {
        let mut rest = with;
        while let Some(at) = rest.find('$') {
            out.push_str(&rest[..at]);
            rest = &rest[at..];
            let mut taken = 2;
            match rest.as_bytes().get(1) {
                Some(b'$') => out.push('$'),
                Some(b'&') => out.push_str(&read.text[from..to]),
                Some(b'`') => out.push_str(&read.text[..from]),
                Some(b'\'') => out.push_str(&read.text[to..]),
                Some(b'0'..=b'9' | b'<') => {
                    let (group, length) = self.group_in(rest);
                    taken = length;
                    match group {
                        Some(group) => out.push_str(&self.text_of(read, found, group)),
                        None => out.push_str(&rest[..length]),
                    }
                }
                _ => {
                    out.push('$');
                    taken = 1;
                }
            }
            rest = &rest[taken..];
        }
        out.push_str(rest);
    }

    /// The group that `$1`, `$12` or `$<name>` at the start of `text` stands for, and how long that is. Group 0 is one
    /// that no match has.
    fn group_in(&self, text: &str) -> (Option<usize>, usize) {
        if text.starts_with("$<") {
            let Some(end) = text.find('>').filter(|_| !self.names.is_empty()) else { return (None, 2) };
            let named = self.names.iter().find(|(name, _)| *name == &text[2..end]);
            return (Some(named.map_or(0, |(_, group)| *group)), end + 1);
        }
        let digits = text.bytes().skip(1).take(2).take_while(u8::is_ascii_digit).count();
        // `$12` is `$1` and a 2 where there are fewer groups.
        for length in (1..=digits).rev() {
            let group = text[1..=length].parse().unwrap_or(0);
            if group > 0 && group < self.made().captures_len() {
                return (Some(group), length + 1);
            }
        }
        (None, 2)
    }

    fn text_of(&self, read: &Read, found: &Captures<'_>, group: usize) -> Str {
        match read.part_of(found, group) {
            Value::String(text) if group > 0 => text,
            _ => "".into(),
        }
    }

    /// `text.replace(pattern, (found, first, at, text) => …)`. `takes`: how many parameters the function has.
    pub fn replacing(&self, text: &Value, all: bool, takes: usize) -> Replacing {
        let (read, mut count) = (Read::new(text, self.halves), Count::default());
        let groups = self.made().captures_len();
        let mut found = Vec::new();
        self.walk(&read, |captures, (start, end)| {
            let mut given: Vec<Value> = (0..groups.min(takes)).map(|group| read.part_of(captures, group)).collect();
            if takes > groups {
                given.extend([count.to(&read, start), Value::String(read.text.clone())]);
            }
            found.push((read.place(start), read.place(end), Value::array(given)));
            all
        });
        Replacing { out: String::with_capacity(read.text.len()), text: read.text, last: 0, found: found.into_iter() }
    }
}

/// A `replace` with a function: compiled code takes a turn for each that was found, and puts its own text there.
pub struct Replacing {
    text: Str,
    out: String,
    /// The end of the last one that was found.
    last: usize,
    found: std::vec::IntoIter<(usize, usize, Value)>,
}

impl Replacing {
    /// The arguments of the function for the next one.
    pub fn turn(&mut self) -> Option<Value> {
        let (from, to, given) = self.found.next()?;
        self.out.push_str(&self.text[self.last..from]);
        self.last = to;
        Some(given)
    }

    /// Adds what the function gave.
    pub fn put(&mut self, value: &Value) {
        match value {
            Value::String(text) => self.out.push_str(text),
            other => self.out.push_str(&other.to_js_string()),
        }
    }

    pub fn done(mut self) -> Value {
        self.out.push_str(&self.text[self.last..]);
        Value::str(self.out)
    }
}

/// `found.groups`, by the numbers of the names.
///
/// # Errors
/// A `TypeError` where nothing was found.
pub fn groups(found: &Value, names: &[(&'static str, usize)]) -> crate::Result<Value> {
    found.there("found.groups")?;
    let items = found.items();
    Ok(Value::object(names.iter().map(|(name, group)| (*name, items.get(*group).cloned().unwrap_or_default()))))
}

#[cfg(test)]
mod tests {
    use super::*;

    static GROUPS: Pattern = Pattern::new("(a)|(b)", &[("first", 1), ("second", 2)]);
    /// `/[^,]/` of one half.
    static ANY: Pattern = Pattern::new("[\\x{0}-\\x{2B}\\x{2D}-\\x{FFFF}\\x{100000}-\\x{1007FF}]", &[]);
    static HALF: Pattern = Pattern::of_halves("^[\\x{0}-\\x{2B}\\x{2D}-\\x{FFFF}\\x{100000}-\\x{1007FF}]{2}$", &[]);
    static NOTHING: Pattern = Pattern::new("", &[]);

    fn json(value: &Value) -> String {
        serde_json::to_string(value).unwrap()
    }

    #[test]
    fn a_group_that_took_no_part_is_not_there() {
        let mut at = Value::Undefined;
        let found = GROUPS.found_at(&Value::str("\u{1F600}b"), &mut at);
        assert!(matches!(found.items(), [Value::String(_), Value::Undefined, Value::String(_)]));
        assert_eq!(at.to_number(), 2.0);
        let named = groups(&found, GROUPS.names).unwrap();
        assert!(matches!(named.get("first"), Value::Undefined));
        assert_eq!(named.get("second").to_js_string(), "b");
        assert!(groups(&Value::Null, GROUPS.names).is_err());
        assert_eq!(json(&GROUPS.split(&Value::str("xay"), &Value::Undefined)), r#"["x","a",null,"y"]"#);
    }

    #[test]
    fn a_pattern_that_counts_sees_two_halves() {
        assert!(HALF.test(&Value::str("\u{1F600}")));
        assert!(!HALF.test(&Value::str("\u{1F600}a")));
        assert!(HALF.test(&Value::str("ab")));
        assert!(!ANY.test(&Value::str("\u{1F600}")));
    }

    #[test]
    fn a_replacement_reads_its_dollars() {
        let with = |with: &str| GROUPS.replace(&Value::str("xay"), &Value::str(with), true).to_js_string();
        assert_eq!(with("[$1$2$3$0$10$01$$$&$`$'$]"), "x[a$3$0a0a$axy$]y");
        assert_eq!(with("$<first>|$<none>|$<open"), "xa||$<openy");
        assert_eq!(
            NOTHING.replace(&Value::str("a\u{e9}"), &Value::str("$1-$<a>"), true).to_js_string(),
            "$1-$<a>a$1-$<a>\u{e9}$1-$<a>"
        );
    }

    #[test]
    fn a_function_gets_what_it_takes() {
        let mut work = GROUPS.replacing(&Value::str("\u{1F600}a-b"), true, 5);
        let mut given = Vec::new();
        while let Some(one) = work.turn() {
            given.push(json(&one));
            work.put(&Value::Number(1.0));
        }
        assert_eq!(given, [r#"["a","a",null,2,"😀a-b"]"#, r#"["b",null,"b",4,"😀a-b"]"#]);
        assert_eq!(work.done().to_js_string(), "\u{1F600}1-1");
    }

    #[test]
    fn an_empty_text_splits_as_in_javascript() {
        assert_eq!(json(&NOTHING.split(&Value::str(""), &Value::Undefined)), "[]");
        assert_eq!(json(&GROUPS.split(&Value::str(""), &Value::Undefined)), r#"[""]"#);
        assert_eq!(json(&NOTHING.split(&Value::str("abc"), &Value::Number(2.0))), r#"["a","b"]"#);
        assert_eq!(json(&NOTHING.split(&Value::str("abc"), &Value::Number(0.0))), "[]");
    }
}
