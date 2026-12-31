//! JavaScript value semantics in Rust.
//!
//! Server-side TSX and `*.shared.ts` compile to Rust code over [`Value`], which follows the
//! ECMAScript rules for the operations the portable TS subset allows (truthiness, `+`, `==`,
//! comparisons, number formatting, `JSON.stringify`, string and array methods). The output is
//! therefore byte-identical to the TypeScript runtime's, with no JS engine involved.

use serde::Serialize;
use serde::de::DeserializeOwned;
use std::cmp::Ordering;
use std::sync::Arc;

pub mod bitwise;
pub mod changes;
mod checked;
mod crossing;
pub mod dates;
mod deep;
mod fields;
pub mod globals;
pub mod hashes;
mod items;
mod json;
mod keyed;
mod module;
mod number;
mod pairs;
mod part;
#[cfg(any(feature = "patterns", test))]
mod pattern;
mod quick;
pub mod radix;
mod reads;
mod signals;
mod text;
pub(crate) use checked::thrown;
pub use checked::{Fault, fields_of, kind, object};
pub(crate) use crossing::{arguments, assert_plain};
pub(crate) use deep::each_leaf;
pub use deep::{List, Object};
pub use fields::{Fields, Key};
pub use items::Items;
pub(crate) use json::{as_it_is, read_body, write_json_string};
pub use json::{from_json, from_json_with, json_parse, parse};
pub use keyed::Keyed;
pub use module::{Constant, Localized, Module};
pub use number::number_to_string;
pub(crate) use number::write_number;
pub use pairs::Pairs;
pub use part::Str;
#[cfg(any(feature = "patterns", test))]
pub use pattern::{Pattern, Replacing, groups};
pub use signals::{peek, read};
pub use text::Text;

/// How deep the lists and objects may be nested in what the runtime keeps as a tree of serde_json, which goes through
/// its values by calling itself: what it reads back, with room for what is around them.
const TREE_LEVELS: usize = 100;

/// A JavaScript value. Cheap to clone: strings, arrays and objects are shared.
#[derive(Clone, Debug, Default)]
pub enum Value {
    #[default]
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    String(Str),
    Array(Arc<List>),
    Object(Arc<Object>),
    /// Already-escaped HTML (a rendered JSX element). Rendered as is.
    Html(Arc<str>),
    /// A value still loading (`defer()` in a loader): `<Await>` renders it when it arrives.
    Promise(Promise),
    /// An uploaded file: what `form.get(name)` gives for a file part of `await ctx.request.formData()`.
    File(Arc<File>),
    /// What `await fetch(…)` gives: a response whose body is still to read.
    Response(Arc<crate::fetch::Response>),
    /// An error or an answer (`error()`, `redirect()`, `new Error()`), and what `catch (e)` binds.
    Error(Arc<crate::answers::ErrorValue>),
    /// A `URL` (`ctx.url`, the `url` prop): its plain fields, and its address where a string is wanted.
    Url(Arc<crate::Url>),
    /// A function for the browser that a component is given (`onSave={save}`): the server only sees that it is there.
    Function,
    /// A child of an island, as the island's code gets it ([`Render::island_props`](crate::Render::island_props)).
    Children(Arc<Children>),
}

/// A child of an island: it acts like the value it is, and is an object to `typeof`. Where it is rendered,
/// `<!--{-->` goes before the first child and `<!--}-->` after the last: the browser has no copy of them and finds
/// them by these marks.
#[derive(Debug)]
pub struct Children {
    pub(crate) value: Value,
    pub(crate) first: bool,
    pub(crate) last: bool,
}

/// A `File` of a posted form: its name, type and size, and its text (`await file.text()`).
#[derive(Debug)]
pub struct File {
    /// The file's name, as the browser sent it.
    pub name: String,
    /// `file.type`: the part's `Content-Type` in lower case, `text/plain` when it has none.
    pub content_type: String,
    /// `file.lastModified`: when the form was read (an upload carries no date of its own).
    pub last_modified: f64,
    /// The file's bytes: a slice of the request body, which the server's body limit bounds.
    pub bytes: bytes::Bytes,
}

/// A shared, awaitable value: `defer(async { ... })` in a loader. Its work is that of the request that made it,
/// whichever one waits for it.
#[derive(Clone)]
pub struct Promise(pub crate::platform::SharedRun<Result<Value, String>>);

impl std::fmt::Debug for Promise {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Promise")
    }
}

impl Promise {
    pub fn new<F>(future: F) -> Promise
    where
        F: std::future::Future<Output = Result<Value, String>> + crate::MaybeSend + 'static,
    {
        use futures_util::FutureExt;
        let boxed: crate::BoxFuture<'static, Result<Value, String>> = Box::pin(future);
        Promise(crate::platform::inherit(boxed).shared())
    }
    /// The settled value, if it has settled.
    pub fn peek(&self) -> Option<Result<Value, String>> {
        self.0.peek().cloned()
    }
}

pub use Value::Undefined;

impl Value {
    pub fn str(s: impl Into<Str>) -> Value {
        Value::String(s.into())
    }
    /// A text that is written in the code, which needs no copy.
    #[inline]
    #[must_use]
    pub const fn fixed(text: &'static str) -> Value {
        Value::String(Str::fixed(text))
    }
    pub fn html(s: impl Into<Arc<str>>) -> Value {
        Value::Html(s.into())
    }
    pub fn array(items: Vec<Value>) -> Value {
        Value::Array(Arc::new(items.into()))
    }
    pub fn object<I: IntoIterator<Item = (K, Value)>, K: Into<Key>>(entries: I) -> Value {
        Value::Object(Arc::new(entries.into_iter().collect()))
    }
    /// An object that is written out in compiled code. Each name is there once.
    #[inline]
    #[must_use]
    pub fn record<const N: usize>(names: &'static [Key; N], values: [Value; N]) -> Value {
        Value::Object(Arc::new(Fields::written(names, values).into()))
    }
    /// An object with these fields, as compiled code writes one.
    #[must_use]
    pub fn fields(fields: Vec<(Key, Value)>) -> Value {
        Value::Object(Arc::new(Fields::from(fields).into()))
    }
    /// Converts any serializable Rust value (structs, maps, vectors...) into a JS value.
    pub fn from_serde<T: Serialize + ?Sized>(value: &T) -> Value {
        serde_json::to_value(value).map(Value::from).unwrap_or(Value::Undefined)
    }
    /// Converts back into a Rust type.
    pub fn to_serde<T: DeserializeOwned>(&self) -> Result<T, serde_json::Error> {
        let json = self.json_tree().map_err(<serde_json::Error as serde::de::Error>::custom)?;
        serde_json::from_value(json)
    }

    #[inline]
    pub fn is_nullish(&self) -> bool {
        matches!(self, Value::Undefined | Value::Null)
    }

    /// Whether JSON has nothing for it: a field that holds it is left out, and an item is `null`.
    #[inline]
    pub(crate) fn is_left_out(&self) -> bool {
        matches!(self, Value::Undefined | Value::Function)
    }

    /// `typeof`.
    pub fn type_of(&self) -> &'static str {
        match self {
            Value::Undefined => "undefined",
            Value::Null
            | Value::Array(_)
            | Value::Object(_)
            | Value::Html(_)
            | Value::Promise(_)
            | Value::File(_)
            | Value::Response(_)
            | Value::Error(_)
            | Value::Url(_)
            | Value::Children(_) => "object",
            Value::Function => "function",
            Value::Bool(_) => "boolean",
            Value::Number(_) => "number",
            Value::String(_) => "string",
        }
    }

    /// ToBoolean.
    #[inline]
    pub fn truthy(&self) -> bool {
        match self {
            Value::Undefined | Value::Null => false,
            Value::Bool(b) => *b,
            Value::Number(n) => *n != 0.0 && !n.is_nan(),
            Value::String(s) => !s.is_empty(),
            _ => true,
        }
    }

    /// ToNumber.
    #[inline]
    pub fn to_number(&self) -> f64 {
        match self {
            Value::Undefined | Value::Function => f64::NAN,
            Value::Null => 0.0,
            Value::Bool(b) => f64::from(u8::from(*b)),
            Value::Number(n) => *n,
            Value::String(s) => string_to_number(s),
            Value::Array(_)
            | Value::Object(_)
            | Value::Html(_)
            | Value::Promise(_)
            | Value::File(_)
            | Value::Response(_)
            | Value::Error(_)
            | Value::Url(_) => string_to_number(&self.to_js_string()),
            Value::Children(c) => c.value.to_number(),
        }
    }

    /// ToString (`String(v)`).
    pub fn to_js_string(&self) -> String {
        match self {
            Value::Undefined => "undefined".into(),
            Value::Function => "function".into(),
            Value::Null => "null".into(),
            Value::Bool(b) => b.to_string(),
            Value::Number(n) => number_to_string(*n),
            Value::String(s) => s.to_string(),
            Value::Html(s) => s.to_string(),
            Value::Array(items) => {
                let mut out = String::new();
                deep::write_items(&mut out, items, ",", 0);
                out
            }
            Value::Object(_) => "[object Object]".into(),
            Value::Promise(_) => "[object Promise]".into(),
            Value::File(_) => "[object File]".into(),
            Value::Response(_) => "[object Response]".into(),
            Value::Error(e) => e.to_string(),
            Value::Url(u) => u.href(),
            Value::Children(c) => c.value.to_js_string(),
        }
    }

    /// ToString at the end of `out`, which most values need no text of their own for.
    #[inline]
    pub(crate) fn write_text(&self, out: &mut String) {
        match self {
            Value::Number(n) => write_number(out, *n),
            Value::String(s) => out.push_str(s),
            other => out.push_str(&other.to_js_string()),
        }
    }

    /// Property access: `v.key` / `v[key]`. Missing → `undefined`; on null/undefined → `undefined` (compiled code
    /// calls this on a value that is there, and [`Value::read`] on every other one).
    pub fn get(&self, key: &str) -> Value {
        match self {
            Value::Object(o) => o.get(key).cloned().unwrap_or_default(),
            Value::Array(a) => {
                if key == "length" {
                    Value::Number(a.len() as f64)
                } else {
                    index_of_key(key).and_then(|i| a.get(i).cloned()).unwrap_or_default()
                }
            }
            Value::String(s) => {
                if key == "length" {
                    Value::Number(s.encode_utf16().count() as f64)
                } else {
                    index_of_key(key)
                        .and_then(|i| s.encode_utf16().nth(i))
                        .map(|u| Value::str(String::from_utf16_lossy(&[u])))
                        .unwrap_or_default()
                }
            }
            Value::File(f) => match key {
                "name" => Value::str(f.name.as_str()),
                "type" => Value::str(f.content_type.as_str()),
                "size" => Value::from(f.bytes.len()),
                "lastModified" => Value::Number(f.last_modified),
                _ => Value::Undefined,
            },
            Value::Response(r) => r.get(key),
            Value::Error(e) => e.get(key),
            Value::Url(u) => u.get(key),
            Value::Children(c) => c.value.get(key),
            _ => Value::Undefined,
        }
    }

    /// `v[i]` with a computed key.
    #[inline]
    pub fn index(&self, key: &Value) -> Value {
        match (self, key) {
            // The common read, `items[i]`, without the text of the number.
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            (Value::Array(items), Value::Number(n)) if items::is_position(*n) => {
                items.get(*n as usize).cloned().unwrap_or_default()
            }
            _ => self.index_any(key),
        }
    }
    fn index_any(&self, key: &Value) -> Value {
        match key {
            Value::Number(n) if n.fract() == 0.0 && *n >= 0.0 => self.get(&number_to_string(*n)),
            other => self.get(&other.to_js_string()),
        }
    }

    #[inline]
    pub fn length(&self) -> Value {
        match self {
            Value::Array(items) => Value::Number(items.len() as f64),
            _ => self.get("length"),
        }
    }

    /// The array items (empty for anything else).
    pub fn items(&self) -> &[Value] {
        match self {
            Value::Array(a) => a,
            _ => &[],
        }
    }

    /// Object entries in the order JavaScript enumerates them (empty for anything else).
    pub fn entries(&self) -> Vec<(String, Value)> {
        match self {
            Value::Object(o) => own_properties(o).map(|(k, v)| (k.to_string(), v.clone())).collect(),
            Value::Error(e) => e.own().entries(),
            _ => Vec::new(),
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::String(s) => Some(s),
            _ => None,
        }
    }

    /// `JSON.stringify(v)`; `None` for `undefined` (as JS returns `undefined`).
    pub fn to_json(&self) -> Option<String> {
        if self.is_left_out() {
            return None;
        }
        let mut out = String::with_capacity(128);
        write_json(&mut out, self, 0);
        Some(out)
    }

    /// As a `serde_json::Value` (`undefined` becomes `null`, as in arrays).
    ///
    /// # Panics
    /// Where [`Value::json_tree`] is an error.
    pub fn to_json_value(&self) -> serde_json::Value {
        self.json_tree().unwrap_or_else(|e| panic!("{e}"))
    }

    /// As a `serde_json::Value`, for a value that may be nested deep.
    ///
    /// # Errors
    /// A `RangeError` when it is nested deeper than 100 levels.
    pub fn json_tree(&self) -> crate::Result<serde_json::Value> {
        if deep::over(self, TREE_LEVELS) {
            let message = format!("The value is nested deeper than {TREE_LEVELS} levels");
            return Err(thrown("RangeError", message));
        }
        Ok(self.tree())
    }

    fn tree(&self) -> serde_json::Value {
        match self {
            Value::Undefined | Value::Null | Value::Function => serde_json::Value::Null,
            Value::Bool(b) => serde_json::Value::Bool(*b),
            Value::Number(n) => serde_json::Number::from_f64(*n)
                .map(|n| {
                    // Keep integers as integers so `u32`/`i64` fields deserialize.
                    if n.as_f64().is_some_and(is_safe_integer) {
                        serde_json::Value::Number(serde_json::Number::from(n.as_f64().unwrap_or(0.0) as i64))
                    } else {
                        serde_json::Value::Number(n)
                    }
                })
                .unwrap_or(serde_json::Value::Null),
            Value::String(_) | Value::Html(_) => serde_json::Value::String(self.to_js_string()),
            Value::Array(a) => serde_json::Value::Array(a.iter().map(Value::tree).collect()),
            Value::Object(o) => {
                // At its full size from the start.
                let mut map = serde_json::Map::with_capacity(o.len());
                // A loop, not `extend`: the calls in between would take most of the stack of a deep value.
                for (k, v) in own_properties(o) {
                    if !v.is_left_out() {
                        map.insert(k.to_string(), v.tree());
                    }
                }
                serde_json::Value::Object(map)
            }
            // A File has no enumerable property of its own: `{}`, as `JSON.stringify(file)` gives.
            Value::Promise(_) | Value::File(_) | Value::Response(_) => {
                serde_json::Value::Object(serde_json::Map::new())
            }
            Value::Error(e) => e.own().tree(),
            Value::Url(u) => serde_json::Value::String(u.href()),
            Value::Children(c) => c.value.tree(),
        }
    }
}

/// A key that is an array index: a canonical integer below 2^32 - 1.
fn array_index(key: &str) -> Option<u32> {
    let b = key.as_bytes();
    let canonical = b.first().is_some_and(u8::is_ascii_digit) && (b.len() == 1 || b[0] != b'0') && b.len() <= 10;
    if !canonical || !b.iter().all(u8::is_ascii_digit) {
        return None;
    }
    key.parse().ok().filter(|&index| index != u32::MAX)
}

/// An object's own properties in the order JavaScript enumerates them (OrdinaryOwnPropertyKeys): array
/// indices first, ascending, then the other keys in the order they were added. `Object.keys`, `values` and
/// `entries`, spread, rest and `JSON.stringify` all read an object in this order, so a table keyed by
/// numeric ids lists them the same on both runtimes.
pub fn own_properties(o: &Object) -> impl Iterator<Item = (&Key, &Value)> {
    // Most objects have no index among their keys: nothing is allocated, and they are read as stored.
    let mut indices: Vec<(u32, usize)> =
        o.keys().enumerate().filter_map(|(at, key)| array_index(key).map(|index| (index, at))).collect();
    indices.sort_unstable();
    let sorted = !indices.is_empty();
    indices
        .into_iter()
        .filter_map(|(_, at)| o.get_index(at))
        .chain(o.iter().filter(move |(key, _)| !sorted || array_index(key).is_none()))
}

fn index_of_key(key: &str) -> Option<usize> {
    array_index(key).map(|index| index as usize)
}

impl From<serde_json::Value> for Value {
    fn from(v: serde_json::Value) -> Value {
        match v {
            serde_json::Value::Null => Value::Null,
            serde_json::Value::Bool(b) => Value::Bool(b),
            serde_json::Value::Number(n) => Value::Number(n.as_f64().unwrap_or(f64::NAN)),
            serde_json::Value::String(s) => Value::str(s),
            serde_json::Value::Array(a) => Value::array(a.into_iter().map(Value::from).collect()),
            serde_json::Value::Object(o) => {
                Value::Object(Arc::new(o.into_iter().map(|(k, v)| (k, Value::from(v))).collect()))
            }
        }
    }
}

macro_rules! from_number {
    ($($t:ty),*) => {$(
        impl From<$t> for Value {
            #[allow(clippy::cast_lossless, clippy::cast_precision_loss)]
            fn from(n: $t) -> Value { Value::Number(n as f64) }
        }
    )*};
}
from_number!(i8, i16, i32, i64, isize, u8, u16, u32, u64, usize, f32, f64);

impl From<bool> for Value {
    fn from(b: bool) -> Value {
        Value::Bool(b)
    }
}
impl From<&str> for Value {
    fn from(s: &str) -> Value {
        Value::str(s)
    }
}
impl From<String> for Value {
    fn from(s: String) -> Value {
        Value::str(s)
    }
}
impl<T: Into<Value>> From<Option<T>> for Value {
    fn from(v: Option<T>) -> Value {
        v.map_or(Value::Undefined, Into::into)
    }
}
impl<T: Into<Value>> From<Vec<T>> for Value {
    fn from(v: Vec<T>) -> Value {
        Value::array(v.into_iter().map(Into::into).collect())
    }
}

/// `Number.isSafeInteger`: whole, and no other whole number has the same `f64`.
pub fn is_safe_integer(n: f64) -> bool {
    n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0
}

/// StringToNumber: trims whitespace; `''` → 0; hex/octal/binary prefixes; otherwise decimal.
pub fn string_to_number(s: &str) -> f64 {
    let t = trim_space(s);
    if t.is_empty() {
        return 0.0;
    }
    let radix = |p: &str, r: u32| -> Option<f64> {
        t.strip_prefix(p).or_else(|| t.strip_prefix(&p.to_uppercase())).map(|d| {
            if d.is_empty() {
                return f64::NAN;
            }
            d.chars()
                .try_fold(0f64, |acc, c| c.to_digit(r).map(|v| acc * f64::from(r) + f64::from(v)))
                .unwrap_or(f64::NAN)
        })
    };
    if let Some(v) = radix("0x", 16).or_else(|| radix("0o", 8)).or_else(|| radix("0b", 2)) {
        return v;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    let valid = t.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'));
    if !valid || t.contains("inf") {
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

fn write_json(out: &mut String, v: &Value, depth: usize) {
    match v {
        Value::Array(_) | Value::Object(_) if depth == deep::DEEP => deep::write_json_of(out, v),
        Value::Undefined | Value::Null | Value::Function => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            if n.is_finite() {
                write_number(out, *n);
            } else {
                out.push_str("null");
            }
        }
        Value::String(s) => write_json_string(out, s),
        Value::Html(s) => write_json_string(out, s),
        Value::Array(a) => {
            out.push('[');
            for (i, item) in a.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(out, item, depth + 1);
            }
            out.push(']');
        }
        Value::Promise(_) | Value::File(_) | Value::Response(_) => out.push_str("{}"),
        Value::Error(e) => write_json(out, &e.own(), 0),
        Value::Url(u) => write_json_string(out, &u.href()),
        Value::Children(c) => write_json(out, &c.value, depth),
        Value::Object(o) => {
            out.push('{');
            let mut first = true;
            for (k, item) in own_properties(o) {
                if item.is_left_out() {
                    continue;
                }
                if !first {
                    out.push(',');
                }
                first = false;
                write_json_string(out, k);
                out.push(':');
                write_json(out, item, depth + 1);
            }
            out.push('}');
        }
    }
}

/// `JSON.stringify` of anything serializable, with JS number formatting.
pub fn stringify<T: Serialize + ?Sized>(value: &T) -> String {
    Value::from_serde(value).to_json().unwrap_or_else(|| "null".into())
}

/* ---------------------------------------------------------------- operators */

fn primitive(v: &Value) -> Value {
    match v {
        Value::Array(_)
        | Value::Object(_)
        | Value::Html(_)
        | Value::Promise(_)
        | Value::File(_)
        | Value::Response(_)
        | Value::Error(_)
        | Value::Function
        | Value::Url(_) => Value::str(v.to_js_string()),
        Value::Children(c) => primitive(&c.value),
        other => other.clone(),
    }
}

/// `a + b`.
#[inline]
pub fn add(a: &Value, b: &Value) -> Value {
    if let (Value::Number(a), Value::Number(b)) = (a, b) {
        return Value::Number(a + b);
    }
    add_any(a, b)
}
fn add_any(a: &Value, b: &Value) -> Value {
    let (a, b) = (primitive(a), primitive(b));
    if matches!(a, Value::String(_)) || matches!(b, Value::String(_)) {
        let mut s = a.to_js_string();
        s.push_str(&b.to_js_string());
        Value::str(s)
    } else {
        Value::Number(a.to_number() + b.to_number())
    }
}
/// `a += b` of JavaScript, in the place that has `a`: a loop that adds numbers makes no new value for each.
impl std::ops::AddAssign<&Value> for Value {
    #[inline]
    fn add_assign(&mut self, b: &Value) {
        if let (Value::Number(a), Value::Number(b)) = (&mut *self, b) {
            *a += b;
        } else {
            *self = add_any(self, b);
        }
    }
}
/// `x++` where `x` may hold text: the number it reads as, and `by`.
#[inline]
pub fn increment(a: &Value, by: &Value) -> Value {
    Value::Number(a.to_number() + by.to_number())
}
#[inline]
pub fn sub(a: &Value, b: &Value) -> Value {
    Value::Number(a.to_number() - b.to_number())
}
#[inline]
pub fn mul(a: &Value, b: &Value) -> Value {
    Value::Number(a.to_number() * b.to_number())
}
#[inline]
pub fn div(a: &Value, b: &Value) -> Value {
    Value::Number(a.to_number() / b.to_number())
}
/// `a % b` (sign of the dividend, like JS).
#[inline]
pub fn rem(a: &Value, b: &Value) -> Value {
    Value::Number(remainder(a.to_number(), b.to_number()))
}
/// `a % b` of two numbers. What Rust does of its own for them takes several times as long as with whole ones.
#[inline]
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::float_cmp)]
pub fn remainder(a: f64, b: f64) -> f64 {
    let (x, y) = (a as i64, b as i64);
    // Past 2^53 an `i64` holds numbers that an `f64` does not. Below zero there is `-0` to give.
    if x > 0 && y > 0 && x < 1 << 53 && x as f64 == a && y as f64 == b { (x % y) as f64 } else { a % b }
}
/// The same of whole numbers that 64 bits hold, neither of them `-0`: the compiler knows of a variable that counts.
#[inline]
#[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss)]
pub fn whole_remainder(a: f64, b: f64) -> f64 {
    let (a, b) = (a as i64, b as i64);
    if b == 0 {
        return f64::NAN;
    }
    match a.wrapping_rem(b) {
        0 if a < 0 => -0.0,
        rest => rest as f64,
    }
}
pub fn neg(a: &Value) -> Value {
    Value::Number(-a.to_number())
}
pub fn not(a: &Value) -> Value {
    Value::Bool(!a.truthy())
}

/// ToBoolean of a number.
#[inline]
pub fn is_true(n: f64) -> bool {
    n != 0.0 && !n.is_nan()
}

/// `a === b`.
#[inline]
pub fn strict_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Undefined, Value::Undefined) | (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => x == y,
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Html(x), Value::Html(y)) => x == y,
        (Value::Array(x), Value::Array(y)) => Arc::ptr_eq(x, y),
        (Value::Object(x), Value::Object(y)) => Arc::ptr_eq(x, y),
        (Value::File(x), Value::File(y)) => Arc::ptr_eq(x, y),
        (Value::Response(x), Value::Response(y)) => Arc::ptr_eq(x, y),
        (Value::Error(x), Value::Error(y)) => Arc::ptr_eq(x, y) || x.is_same(y),
        (Value::Children(x), Value::Children(y)) => Arc::ptr_eq(x, y),
        (Value::Promise(x), Value::Promise(y)) => x.0.ptr_eq(&y.0),
        // Every read of `ctx.url` makes a value, and compiled code gets a URL from its request only: one address, one URL.
        (Value::Url(x), Value::Url(y)) => Arc::ptr_eq(x, y) || x.href() == y.href(),
        _ => false,
    }
}

/// The option `known` of a host's call, for options that are only known when the code runs. Another one that is set is
/// an error: the Rust Worker would drop it without a word, and with `onlyIf` overwrite what the call must keep.
pub fn passed_on(options: &Value, known: &str) -> crate::Result<Value> {
    if options.is_nullish() {
        return Ok(Value::Undefined);
    }
    match options.entries().into_iter().find(|(name, value)| name != known && !matches!(value, Value::Undefined)) {
        Some((name, _)) => Err(crate::Error::Thrown {
            name: "TypeError",
            message: format!(
                "the option `{name}` is not portable, only `{known}` is: call the binding from a `rust:` function"
            ),
            cause: None,
        }),
        None => Ok(options.get(known)),
    }
}

/// `a == b`. An array or an object next to text, a number or a boolean counts as its text: `[1] == 1`.
pub fn loose_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (x, y) if x.is_nullish() || y.is_nullish() => x.is_nullish() && y.is_nullish(),
        (Value::Number(_), Value::String(_))
        | (Value::String(_), Value::Number(_))
        | (Value::Bool(_), _)
        | (_, Value::Bool(_)) => a.to_number() == b.to_number(),
        (Value::String(_) | Value::Number(_), Value::String(_) | Value::Number(_)) => strict_eq(a, b),
        (Value::String(_) | Value::Number(_), _) => loose_eq(a, &primitive(b)),
        (_, Value::String(_) | Value::Number(_)) => loose_eq(&primitive(a), b),
        _ => strict_eq(a, b),
    }
}

/// Abstract relational comparison: strings by UTF-16 code units, otherwise numbers.
#[inline]
pub fn compare(a: &Value, b: &Value) -> Option<Ordering> {
    if let (Value::Number(a), Value::Number(b)) = (a, b) {
        return a.partial_cmp(b);
    }
    compare_any(a, b)
}
fn compare_any(a: &Value, b: &Value) -> Option<Ordering> {
    let (a, b) = (primitive(a), primitive(b));
    if let (Value::String(x), Value::String(y)) = (&a, &b) {
        return Some(x.encode_utf16().cmp(y.encode_utf16()));
    }
    a.to_number().partial_cmp(&b.to_number())
}
#[inline]
pub fn lt(a: &Value, b: &Value) -> bool {
    compare(a, b) == Some(Ordering::Less)
}
#[inline]
pub fn gt(a: &Value, b: &Value) -> bool {
    compare(a, b) == Some(Ordering::Greater)
}
#[inline]
pub fn le(a: &Value, b: &Value) -> bool {
    matches!(compare(a, b), Some(Ordering::Less | Ordering::Equal))
}
#[inline]
pub fn ge(a: &Value, b: &Value) -> bool {
    matches!(compare(a, b), Some(Ordering::Greater | Ordering::Equal))
}

/// `a ?? b`.
pub fn nullish(a: Value, b: impl FnOnce() -> Value) -> Value {
    if a.is_nullish() { b() } else { a }
}

/// Template literal: `` `a${x}b` ``.
pub fn template(parts: &[&str], values: &[Value]) -> Value {
    text::drafted(|s| {
        s.push_str(parts.first().copied().unwrap_or(""));
        for (i, v) in values.iter().enumerate() {
            v.write_text(s);
            s.push_str(parts.get(i + 1).copied().unwrap_or(""));
        }
    })
}

/* ---------------------------------------------------------------- methods */

/// Where the UTF-16 position `at` is in the bytes of `s`; `None` inside a character.
fn byte_at(s: &str, at: usize) -> Option<usize> {
    let mut units = 0;
    for (byte, c) in s.char_indices() {
        if units >= at {
            return (units == at).then_some(byte);
        }
        units += c.len_utf16();
    }
    (units == at).then_some(s.len())
}

fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// A string position, as `includes`/`startsWith`/`indexOf` use: ToIntegerOrInfinity, clamped to
/// `0..=len`; `undefined` is `default`.
fn position(v: &Value, len: usize, default: usize) -> usize {
    if matches!(v, Value::Undefined) {
        return default;
    }
    let n = v.to_number();
    let n = if n.is_nan() { 0.0 } else { n.trunc() };
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    {
        n.clamp(0.0, len as f64) as usize
    }
}

/// The first UTF-16 index at or after `from` where `needle` occurs.
fn find16(hay: &[u16], needle: &[u16], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from);
    }
    hay.get(from..)?.windows(needle.len()).position(|w| w == needle).map(|i| i + from)
}

/// ECMAScript ToUint32.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
fn to_uint32(n: f64) -> u32 {
    if !n.is_finite() {
        return 0;
    }
    n.trunc().rem_euclid(4_294_967_296.0) as u32
}

/// ECMAScript ToInt32.
#[allow(clippy::cast_possible_wrap)]
fn to_int32(n: f64) -> i32 {
    to_uint32(n) as i32
}

/// Whitespace as ECMAScript trims it (WhiteSpace and LineTerminator). Not Rust's `char::is_whitespace`:
/// U+FEFF, the byte-order mark a spreadsheet export starts with, is white space here and U+0085 is not.
fn is_js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'
    )
}

/// `s.trim()` as JavaScript trims: what every helper that mirrors a JS trim uses.
pub(crate) fn trim_space(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// Relative index, as `slice`/`at` use: negative counts from the end, clamped to `0..=len`; `undefined` is `default`,
/// and `null` is 0.
fn relative(v: &Value, len: usize, default: usize) -> usize {
    if matches!(v, Value::Undefined) {
        return default;
    }
    let n = v.to_number();
    let n = if n.is_nan() { 0.0 } else { n.trunc() };
    #[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    if n < 0.0 { (len as f64 + n).max(0.0) as usize } else { n.min(len as f64) as usize }
}

impl Value {
    pub fn map(&self, f: impl Fn(&Value, usize) -> Value) -> Value {
        Value::array(self.items().iter().enumerate().map(|(i, v)| f(v, i)).collect())
    }
    pub fn filter(&self, f: impl Fn(&Value, usize) -> bool) -> Value {
        Value::array(self.items().iter().enumerate().filter(|(i, v)| f(v, *i)).map(|(_, v)| v.clone()).collect())
    }
    pub fn find(&self, f: impl Fn(&Value, usize) -> bool) -> Value {
        self.items().iter().enumerate().find(|(i, v)| f(v, *i)).map(|(_, v)| v.clone()).unwrap_or_default()
    }
    pub fn some(&self, f: impl Fn(&Value, usize) -> bool) -> bool {
        self.items().iter().enumerate().any(|(i, v)| f(v, i))
    }
    pub fn every(&self, f: impl Fn(&Value, usize) -> bool) -> bool {
        self.items().iter().enumerate().all(|(i, v)| f(v, i))
    }
    pub fn reduce(&self, init: Value, f: impl Fn(Value, &Value, usize) -> Value) -> Value {
        self.items().iter().enumerate().fold(init, |acc, (i, v)| f(acc, v, i))
    }
    /// `arr.join(sep)` (default `,`); `null`/`undefined` items are empty.
    pub fn join(&self, sep: &Value) -> Value {
        let sep = if matches!(sep, Value::Undefined) { ",".to_string() } else { sep.to_js_string() };
        let mut out = String::new();
        deep::write_items(&mut out, self.items(), &sep, 0);
        Value::str(out)
    }
    /// `slice(start, end)` on arrays and strings.
    pub fn slice(&self, start: &Value, end: &Value) -> Value {
        match self {
            Value::Array(a) => {
                let (s, e) = (relative(start, a.len(), 0), relative(end, a.len(), a.len()));
                Value::array(if s < e { a[s..e].to_vec() } else { Vec::new() })
            }
            Value::String(s) => {
                let len = s.encode_utf16().count();
                let (a, b) = (relative(start, len, 0), relative(end, len, len));
                if a >= b {
                    return Value::str("");
                }
                match (byte_at(s, a), byte_at(s, b)) {
                    (Some(from), Some(to)) => Value::String(s.part(from, to)),
                    // Half of a character.
                    _ => Value::str(String::from_utf16_lossy(&utf16(s)[a..b])),
                }
            }
            Value::Children(c) => c.value.slice(start, end),
            _ => Value::Undefined,
        }
    }
    /// `includes` on arrays (SameValueZero) and strings.
    pub fn includes(&self, needle: &Value) -> bool {
        self.includes_from(needle, &Value::Undefined)
    }
    /// `includes(needle, from)`: arrays start at `from` (negative counts from the end), strings
    /// at the UTF-16 position `from`.
    pub fn includes_from(&self, needle: &Value, from: &Value) -> bool {
        match self {
            Value::Array(a) => a[relative(from, a.len(), 0)..].iter().any(|v| match (v, needle) {
                (Value::Number(x), Value::Number(y)) => x == y || (x.is_nan() && y.is_nan()),
                _ => strict_eq(v, needle),
            }),
            Value::String(s) => {
                let u = utf16(s);
                find16(&u, &utf16(&needle.to_js_string()), position(from, u.len(), 0)).is_some()
            }
            Value::Children(c) => c.value.includes_from(needle, from),
            _ => false,
        }
    }
    /// `indexOf` on arrays (strict equality) and strings (UTF-16 index).
    pub fn index_of(&self, needle: &Value) -> Value {
        self.index_of_from(needle, &Value::Undefined)
    }
    /// `indexOf(needle, from)`: arrays start at `from` (negative counts from the end), strings
    /// at the UTF-16 position `from`.
    #[allow(clippy::cast_precision_loss)]
    pub fn index_of_from(&self, needle: &Value, from: &Value) -> Value {
        let found = match self {
            Value::Array(a) => {
                let start = relative(from, a.len(), 0);
                a[start..].iter().position(|v| strict_eq(v, needle)).map(|i| i + start)
            }
            Value::String(s) => {
                let u = utf16(s);
                find16(&u, &utf16(&needle.to_js_string()), position(from, u.len(), 0))
            }
            Value::Children(c) => return c.value.index_of_from(needle, from),
            _ => None,
        };
        Value::Number(found.map_or(-1.0, |i| i as f64))
    }
    /// `concat`: arrays append the items of array arguments; strings append the text.
    pub fn concat(&self, other: &Value) -> Value {
        if let Value::Children(c) = self {
            return c.value.concat(other);
        }
        if let Value::String(s) = self {
            return Value::str(format!("{s}{}", other.to_js_string()));
        }
        let mut v = self.items().to_vec();
        match other {
            Value::Array(b) => v.extend(b.iter().cloned()),
            x => v.push(x.clone()),
        }
        Value::array(v)
    }
    pub fn reverse(&self) -> Value {
        let mut v = self.items().to_vec();
        v.reverse();
        Value::array(v)
    }
    pub fn to_upper_case(&self) -> Value {
        Value::str(self.to_js_string().to_uppercase())
    }
    pub fn to_lower_case(&self) -> Value {
        Value::str(self.to_js_string().to_lowercase())
    }
    pub fn trim(&self) -> Value {
        if let Value::String(s) = self {
            let text = trim_space(s);
            let from = text.as_ptr() as usize - s.as_ptr() as usize;
            return Value::String(s.part(from, from + text.len()));
        }
        Value::str(trim_space(&self.to_js_string()))
    }
    pub fn starts_with(&self, p: &Value) -> bool {
        self.to_js_string().starts_with(&*p.to_js_string())
    }
    /// `startsWith(p, position)`: whether `p` is at the UTF-16 position.
    pub fn starts_with_at(&self, p: &Value, pos: &Value) -> bool {
        let (u, p) = (utf16(&self.to_js_string()), utf16(&p.to_js_string()));
        u[position(pos, u.len(), 0)..].starts_with(&p)
    }
    pub fn ends_with(&self, p: &Value) -> bool {
        self.to_js_string().ends_with(&*p.to_js_string())
    }
    /// `endsWith(p, endPosition)`: whether `p` ends at the UTF-16 position.
    pub fn ends_with_at(&self, p: &Value, end: &Value) -> bool {
        let (u, p) = (utf16(&self.to_js_string()), utf16(&p.to_js_string()));
        u[..position(end, u.len(), u.len())].ends_with(&p)
    }
    pub fn split(&self, sep: &Value) -> Value {
        self.split_limit(sep, &Value::Undefined)
    }
    /// `split(sep, limit)`: at most `limit` pieces (ToUint32; `undefined` is no limit). An empty separator gives
    /// the UTF-16 units, and half of a surrogate pair is no string Rust holds (it becomes U+FFFD): compiled code
    /// calls [`split`], which throws there instead.
    pub fn split_limit(&self, sep: &Value, limit: &Value) -> Value {
        let limit = if matches!(limit, Value::Undefined) { usize::MAX } else { to_uint32(limit.to_number()) as usize };
        let s = self.to_js_string();
        if limit == 0 {
            return Value::array(Vec::new());
        }
        if matches!(sep, Value::Undefined) {
            return Value::array(vec![Value::str(s)]);
        }
        let sep = sep.to_js_string();
        if sep.is_empty() {
            return Value::array(
                s.encode_utf16().take(limit).map(|u| Value::str(String::from_utf16_lossy(&[u]))).collect(),
            );
        }
        Value::array(s.split(&*sep).take(limit).map(Value::from).collect())
    }
    /// `replaceAll(pattern, replacement)` with a string pattern: every occurrence, found by UTF-16 position
    /// as in JS (an empty pattern matches between every two code units), with the replacement patterns
    /// `$$`, `$&`, `` $` `` and `$'` filled in.
    pub fn replace_all(&self, from: &Value, to: &Value) -> Value {
        self.replaced(from, to, true)
    }
    /// `replace(pattern, replacement)` with a string pattern: the first occurrence only.
    pub fn replace_first(&self, from: &Value, to: &Value) -> Value {
        self.replaced(from, to, false)
    }
    fn replaced(&self, from: &Value, to: &Value, all: bool) -> Value {
        let (s, from, to) = (utf16(&self.to_js_string()), utf16(&from.to_js_string()), utf16(&to.to_js_string()));
        let step = from.len().max(1);
        let mut out = Vec::with_capacity(s.len());
        let mut copied = 0;
        let mut found = find16(&s, &from, 0);
        while let Some(at) = found {
            let end = at + from.len();
            out.extend_from_slice(&s[copied..at]);
            substitute(&mut out, &to, &s, at, end);
            copied = end;
            found = if !all || at + step > s.len() { None } else { find16(&s, &from, at + step) };
        }
        out.extend_from_slice(&s[copied..]);
        Value::str(String::from_utf16_lossy(&out))
    }
    pub fn pad_start(&self, len: &Value, fill: &Value) -> Value {
        self.try_pad_start(len, fill).unwrap_or_default()
    }
    pub fn pad_end(&self, len: &Value, fill: &Value) -> Value {
        self.try_pad_end(len, fill).unwrap_or_default()
    }
    pub fn try_pad_start(&self, len: &Value, fill: &Value) -> crate::Result<Value> {
        pad(self, len, fill, true)
    }
    pub fn try_pad_end(&self, len: &Value, fill: &Value) -> crate::Result<Value> {
        pad(self, len, fill, false)
    }
    pub fn repeat(&self, n: &Value) -> Value {
        self.try_repeat(n).unwrap_or_default()
    }
    pub fn try_repeat(&self, n: &Value) -> crate::Result<Value> {
        let number = n.to_number().trunc();
        if number < 0.0 || number.is_infinite() {
            return Err(thrown("RangeError", format!("Invalid count value: {}", n.to_js_string())));
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let count = number as usize;
        let text = self.to_js_string();
        if text.len().saturating_mul(count) > STRING_LIMIT {
            return Err(thrown("RangeError", "Invalid string length"));
        }
        Ok(Value::str(text.repeat(count)))
    }
    /// `list.with(at, value)`: a copy with another item at `at`, from the end for a negative one.
    ///
    /// # Errors
    /// A `RangeError` where the list has no such place.
    #[allow(clippy::cast_possible_truncation, clippy::cast_precision_loss, clippy::cast_sign_loss)]
    pub fn with_item(&self, at: &Value, value: Value) -> crate::Result<Value> {
        let number = at.to_number().trunc();
        let mut items = self.items().to_vec();
        let place = if number.is_nan() { 0.0 } else { number + if number < 0.0 { items.len() as f64 } else { 0.0 } };
        let Some(item) = (place >= 0.0).then(|| items.get_mut(place as usize)).flatten() else {
            return Err(thrown("RangeError", "Array index out of range"));
        };
        *item = value;
        Ok(Value::array(items))
    }
    /// `Number.prototype.toFixed(digits)`.
    pub fn to_fixed(&self, digits: &Value) -> Value {
        self.try_to_fixed(digits).unwrap_or_default()
    }
    pub fn try_to_fixed(&self, digits: &Value) -> crate::Result<Value> {
        let n = self.to_number();
        let places = digits.to_number().trunc();
        if !places.is_nan() && !(0.0..=100.0).contains(&places) {
            return Err(thrown("RangeError", "toFixed() digits argument must be between 0 and 100"));
        }
        #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
        let d = places as usize;
        if !n.is_finite() || n.abs() >= 1e21 {
            return Ok(Value::str(number_to_string(n)));
        }
        Ok(Value::str(to_fixed(n, d)))
    }
    /// `Object.keys(v)`: an object's keys; the indices of an array or a string, as strings.
    pub fn keys(&self) -> Value {
        let indices = |len: usize| Value::array((0..len).map(|i| Value::str(i.to_string())).collect());
        match self {
            Value::Array(a) => indices(a.len()),
            Value::String(s) => indices(s.encode_utf16().count()),
            _ => Value::array(self.entries().into_iter().map(|(k, _)| Value::str(k)).collect()),
        }
    }
    /// `Object.values(v)`: an object's values; the items of an array, the UTF-16 units of a string.
    pub fn values(&self) -> Value {
        match self {
            Value::Array(a) => Value::array(a.to_vec()),
            Value::String(s) => Value::array(units(s)),
            _ => Value::array(self.entries().into_iter().map(|(_, v)| v).collect()),
        }
    }
}

/// A string's UTF-16 code units, each as a string: what indexing it gives (`s[0]`, `Object.values(s)`).
fn units(s: &str) -> Vec<Value> {
    s.encode_utf16().map(|unit| Value::str(String::from_utf16_lossy(&[unit]))).collect()
}

/// GetSubstitution for a string pattern: appends `template` with `$$` as `$`, `$&` as the match
/// (`s[start..end]`), `` $` `` as what precedes it and `$'` as what follows. A string pattern captures
/// nothing, so `$1`…`$99` and `$<name>` stay as they are written, as in JS.
fn substitute(out: &mut Vec<u16>, template: &[u16], s: &[u16], start: usize, end: usize) {
    let mut i = 0;
    while let Some(&unit) = template.get(i) {
        let filled: Option<&[u16]> = match (unit, template.get(i + 1)) {
            (0x24, Some(0x24)) => Some(&[0x24]),
            (0x24, Some(0x26)) => Some(&s[start..end]),
            (0x24, Some(0x60)) => Some(&s[..start]),
            (0x24, Some(0x27)) => Some(&s[end..]),
            _ => None,
        };
        match filled {
            Some(text) => {
                out.extend_from_slice(text);
                i += 2;
            }
            None => {
                out.push(unit);
                i += 1;
            }
        }
    }
}

#[allow(clippy::cast_possible_truncation)]
const STRING_LIMIT: usize = crate::defaults::PORTABLE_STRING_LIMIT as usize;

fn pad(v: &Value, len: &Value, fill: &Value, start: bool) -> crate::Result<Value> {
    let s = v.to_js_string();
    let have = s.encode_utf16().count();
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let want = len.to_number().max(0.0) as usize;
    let fill = if matches!(fill, Value::Undefined) { " ".to_string() } else { fill.to_js_string() };
    if want <= have || fill.is_empty() {
        return Ok(Value::str(s));
    }
    if want > STRING_LIMIT {
        return Err(thrown("RangeError", "Invalid string length"));
    }
    let fill16 = utf16(&fill);
    let padding: Vec<u16> = fill16.iter().copied().cycle().take(want - have).collect();
    let padding = String::from_utf16_lossy(&padding);
    Ok(Value::str(if start { padding + &s } else { s + &padding }))
}

/// Exact `toFixed`: rounds half away from zero on the exact binary value, like ECMAScript.
fn to_fixed(n: f64, digits: usize) -> String {
    // Rust's formatting rounds the exact decimal expansion of the binary value half-to-even,
    // which only differs from JS at exact ties; detect ties with more precision.
    let wide = format!("{:.*}", digits + 30, n.abs());
    let (int_part, frac) = wide.split_once('.').unwrap_or((&wide, ""));
    let keep = &frac[..digits];
    let rest = &frac[digits..];
    let round_up = rest.as_bytes().first().is_some_and(|&b| b >= b'5');
    let mut digits_vec: Vec<u8> = int_part.bytes().chain(keep.bytes()).map(|b| b - b'0').collect();
    if round_up {
        let mut i = digits_vec.len();
        loop {
            if i == 0 {
                digits_vec.insert(0, 1);
                break;
            }
            i -= 1;
            if digits_vec[i] == 9 {
                digits_vec[i] = 0;
            } else {
                digits_vec[i] += 1;
                break;
            }
        }
    }
    let s: String = digits_vec.iter().map(|d| char::from(b'0' + d)).collect();
    let split = s.len() - digits;
    let mut out = String::new();
    // The sign is the value's (`(-0.001).toFixed(2)` is "-0.00"); `-0` itself is not below zero.
    if n < 0.0 {
        out.push('-');
    }
    out.push_str(&s[..split]);
    if digits > 0 {
        out.push('.');
        out.push_str(&s[split..]);
    }
    out
}

/* ---------------------------------------------------------------- globals */

/// `text.split(sep, limit)` in compiled code: [`Value::split_limit`], except where JavaScript's answer holds half
/// of a character outside the Basic Multilingual Plane (an empty separator next to an emoji), which no Rust string
/// can hold. That throws: the build stops at `split('')` written in the source, so only a separator known when the
/// code runs gets here.
pub fn split(text: &Value, sep: &Value, limit: &Value) -> crate::Result<Value> {
    let pieces = text.split_limit(sep, limit);
    if !matches!(sep, Value::Undefined) && sep.to_js_string().is_empty() {
        let units = pieces.items().len();
        if text.to_js_string().encode_utf16().take(units).any(|u| (0xD800..=0xDFFF).contains(&u)) {
            return Err(crate::other(
                "split('') would cut a character outside the Basic Multilingual Plane (an emoji, for one) into two \
                 halves, which a Rust string can't hold: split into characters with [...text]",
            ));
        }
    }
    Ok(pieces)
}

/// `Math.*` for the portable subset.
pub mod math {
    use super::{Value, to_int32, to_uint32};
    use std::cmp::Ordering;

    /// `Math.round`: halves go towards +Infinity, and a result of zero keeps the sign of the value.
    pub fn round(v: &Value) -> Value {
        let n = v.to_number();
        // `floor(n + 0.5)` is wrong where the sum is not exact: the value just under one half becomes 1,
        // and an odd integer past 2^52 becomes the next even one. The fraction itself is exact.
        let floor = n.floor();
        let rounded = if n - floor >= 0.5 { floor + 1.0 } else { floor };
        Value::Number(if rounded == 0.0 { 0f64.copysign(n) } else { rounded })
    }
    pub fn floor(v: &Value) -> Value {
        Value::Number(v.to_number().floor())
    }
    pub fn ceil(v: &Value) -> Value {
        Value::Number(v.to_number().ceil())
    }
    pub fn trunc(v: &Value) -> Value {
        Value::Number(v.to_number().trunc())
    }
    pub fn abs(v: &Value) -> Value {
        Value::Number(v.to_number().abs())
    }
    pub fn sign(v: &Value) -> Value {
        let n = v.to_number();
        Value::Number(if n.is_nan() || n == 0.0 { n } else { n.signum() })
    }
    pub fn sqrt(v: &Value) -> Value {
        Value::Number(v.to_number().sqrt())
    }
    /// Functions of one number.
    macro_rules! of_one {
        ($($name:ident: $with:expr),* $(,)?) => {$(
            #[doc = concat!("`Math.", stringify!($name), "`.")]
            pub fn $name(v: &Value) -> Value {
                Value::Number($with(v.to_number()))
            }
        )*};
    }
    // Exact but for the last digits, in which JavaScript engines differ from each other too.
    of_one! {
        acos: f64::acos,
        acosh: f64::acosh,
        asin: f64::asin,
        asinh: f64::asinh,
        atan: f64::atan,
        atanh: f64::atanh,
        cbrt: f64::cbrt,
        clz32: |n| f64::from(to_uint32(n).leading_zeros()),
        cos: f64::cos,
        cosh: f64::cosh,
        exp: f64::exp,
        expm1: f64::exp_m1,
        fround: |n| f64::from(n as f32),
        log: f64::ln,
        log10: f64::log10,
        log1p: f64::ln_1p,
        log2: f64::log2,
        sin: f64::sin,
        sinh: f64::sinh,
        tan: f64::tan,
        tanh: f64::tanh,
    }
    pub fn atan2(y: &Value, x: &Value) -> Value {
        Value::Number(y.to_number().atan2(x.to_number()))
    }
    pub fn imul(a: &Value, b: &Value) -> Value {
        let [a, b] = [a, b].map(|v| to_int32(v.to_number()));
        Value::Number(f64::from(a.wrapping_mul(b)))
    }
    /// The root of the sum of all squares. One endless value counts more than a `NaN`.
    pub fn hypot(values: &[Value]) -> Value {
        Value::Number(values.iter().map(Value::to_number).fold(0.0, f64::hypot))
    }
    /// `a ** b`. Where the C function `pow` says 1, JavaScript says `NaN`: `1 ** NaN`, `1 ** Infinity`.
    pub fn pow(a: &Value, b: &Value) -> Value {
        Value::Number(power(a.to_number(), b.to_number()))
    }
    pub fn power(a: f64, b: f64) -> f64 {
        let none = b.is_nan() || (a.abs() == 1.0 && b.is_infinite());
        if none { f64::NAN } else { a.powf(b) }
    }
    pub fn min(values: &[Value]) -> Value {
        outermost(values, f64::INFINITY, Ordering::Less)
    }
    pub fn max(values: &[Value]) -> Value {
        outermost(values, f64::NEG_INFINITY, Ordering::Greater)
    }
    /// The value furthest to one side, `NaN` when one is. `-0` is less than `0` here.
    fn outermost(values: &[Value], none: f64, side: Ordering) -> Value {
        Value::Number(values.iter().map(Value::to_number).fold(none, |a, b| {
            if a.is_nan() || b.is_nan() {
                f64::NAN
            } else if b.total_cmp(&a) == side {
                b
            } else {
                a
            }
        }))
    }
}

/// `Number(v)`.
pub fn number(v: &Value) -> Value {
    Value::Number(v.to_number())
}
/// `String(v)`.
pub fn string(v: &Value) -> Value {
    Value::str(v.to_js_string())
}
/// `Boolean(v)`.
pub fn boolean(v: &Value) -> Value {
    Value::Bool(v.truthy())
}
/// `Array.isArray(v)`.
pub fn is_array(v: &Value) -> bool {
    matches!(v, Value::Array(_))
}
/// `Number.isFinite(v)`.
pub fn is_finite(v: &Value) -> bool {
    matches!(v, Value::Number(n) if n.is_finite())
}
/// `Number.isNaN(v)`.
pub fn is_nan(v: &Value) -> bool {
    matches!(v, Value::Number(n) if n.is_nan())
}
/// `Number.isSafeInteger(v)`.
pub fn holds_safe_integer(v: &Value) -> bool {
    matches!(v, Value::Number(n) if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0)
}
/// `Number.isInteger(v)`.
pub fn is_integer(v: &Value) -> bool {
    matches!(v, Value::Number(n) if n.is_finite() && n.fract() == 0.0)
}
/// `parseInt(v)`: decimal, or hexadecimal after `0x`.
pub fn parse_int(v: &Value) -> Value {
    parse_int_radix(v, &Value::Undefined)
}
/// `parseInt(v, radix)`: radix 2–36; `0` or `undefined` means 10, or 16 after a `0x` prefix.
pub fn parse_int_radix(v: &Value, radix: &Value) -> Value {
    let s = v.to_js_string();
    let t = s.trim_start_matches(is_js_space);
    let (sign, t) = match t.as_bytes().first() {
        Some(b'-') => (-1.0, &t[1..]),
        Some(b'+') => (1.0, &t[1..]),
        _ => (1.0, t),
    };
    let mut r = if matches!(radix, Value::Undefined) { 0 } else { to_int32(radix.to_number()) };
    let strip_prefix = r == 0 || r == 16;
    if r == 0 {
        r = 10;
    } else if !(2..=36).contains(&r) {
        return Value::Number(f64::NAN);
    }
    let t = match t.get(..2) {
        Some("0x" | "0X") if strip_prefix => {
            r = 16;
            &t[2..]
        }
        _ => t,
    };
    #[allow(clippy::cast_sign_loss)]
    let r = r as u32;
    let end = t.chars().take_while(|c| c.is_digit(r)).count();
    if end == 0 {
        return Value::Number(f64::NAN);
    }
    // The digits are ASCII, so `end` is a byte offset too.
    let digits = &t[..end];
    let n = if r == 10 {
        digits.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        digits.chars().filter_map(|c| c.to_digit(r)).fold(0.0, |acc, d| acc * f64::from(r) + f64::from(d))
    };
    Value::Number(sign * n)
}
/// `parseFloat(v)`.
pub fn parse_float(v: &Value) -> Value {
    let s = v.to_js_string();
    let t = s.trim_start_matches(is_js_space);
    let mut end = 0;
    let b = t.as_bytes();
    if matches!(b.first(), Some(b'+' | b'-')) {
        end = 1;
    }
    if t[end..].starts_with("Infinity") {
        return Value::Number(if b.first() == Some(&b'-') { f64::NEG_INFINITY } else { f64::INFINITY });
    }
    let mut seen_dot = false;
    let mut seen_e = false;
    let mut last_ok = 0;
    while end < b.len() {
        let c = b[end];
        if c.is_ascii_digit() {
            last_ok = end + 1;
        } else if c == b'.' && !seen_dot && !seen_e {
            seen_dot = true;
        } else if (c == b'e' || c == b'E') && !seen_e && last_ok > 0 {
            seen_e = true;
            if matches!(b.get(end + 1), Some(b'+' | b'-')) {
                end += 1;
            }
        } else {
            break;
        }
        end += 1;
    }
    if last_ok == 0 {
        return Value::Number(f64::NAN);
    }
    Value::Number(t[..last_ok].parse::<f64>().unwrap_or(f64::NAN))
}

impl Serialize for Value {
    /// Like `JSON.stringify`, except that a deferred value serializes as itself when it has
    /// settled (so loader data with `defer()` passes through `from_serde` unchanged).
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::{Error as _, SerializeMap, SerializeSeq};
        match self {
            Value::Undefined | Value::Null | Value::Function => s.serialize_unit(),
            Value::Bool(b) => s.serialize_bool(*b),
            Value::Number(n) => {
                if is_safe_integer(*n) {
                    #[allow(clippy::cast_possible_truncation)]
                    s.serialize_i64(*n as i64)
                } else if n.is_finite() {
                    s.serialize_f64(*n)
                } else {
                    s.serialize_unit()
                }
            }
            Value::String(v) => s.serialize_str(v),
            Value::Html(v) => s.serialize_str(v),
            Value::Array(a) => {
                crate::stack::check().map_err(S::Error::custom)?;
                let mut seq = s.serialize_seq(Some(a.len()))?;
                for v in a.iter() {
                    seq.serialize_element(v)?;
                }
                seq.end()
            }
            Value::Object(o) => {
                crate::stack::check().map_err(S::Error::custom)?;
                let mut map = s.serialize_map(None)?;
                for (k, v) in own_properties(o).filter(|(_, v)| !v.is_left_out()) {
                    map.serialize_entry(k.as_str(), v)?;
                }
                map.end()
            }
            Value::Promise(_) | Value::File(_) | Value::Response(_) => s.serialize_map(Some(0))?.end(),
            Value::Error(e) => e.own().serialize(s),
            Value::Url(u) => s.serialize_str(&u.href()),
            Value::Children(c) => c.value.serialize(s),
        }
    }
}

/* ---------------------------------------------------------------- compiled TS runtime */

/// An array literal element: `x` or `...xs`.
pub enum Item {
    One(Value),
    Many(Value),
}

/// What `for…of`, array spread and array destructuring read from `v`, as an array: the items of an array,
/// or the code points of a string. Nothing else in a `Value` is iterable: as in JavaScript it is a
/// TypeError, never a loop that runs zero times.
pub fn iterable(v: &Value) -> crate::Result<Value> {
    match v {
        Value::Array(_) => Ok(v.clone()),
        Value::String(s) => Ok(Value::array(s.chars().map(text::of_char).collect())),
        Value::Children(c) => iterable(&c.value),
        Value::Undefined | Value::Null | Value::Bool(_) | Value::Number(_) | Value::Function => {
            Err(thrown("TypeError", format!("{} is not iterable", v.to_js_string())))
        }
        Value::Object(_)
        | Value::Html(_)
        | Value::Promise(_)
        | Value::File(_)
        | Value::Response(_)
        | Value::Error(_)
        | Value::Url(_) => {
            Err(thrown("TypeError", "an object is not iterable (loop over Object.keys, values or entries)"))
        }
    }
}

/// `[a, ...b, c]`.
pub fn spread_array(items: Vec<Item>) -> Value {
    let mut out = Vec::new();
    for item in items {
        match item {
            Item::One(v) => out.push(v),
            Item::Many(Value::String(s)) => out.extend(s.chars().map(text::of_char)),
            Item::Many(Value::Array(list)) => match Arc::try_unwrap(list) {
                // Made for this spread, as the letters of a text are: nobody else has it.
                Ok(mut list) if out.is_empty() => out = std::mem::take(&mut *list),
                Ok(mut list) => out.append(&mut list),
                Err(list) => out.extend(list.iter().cloned()),
            },
            Item::Many(_) => {}
        }
    }
    Value::array(out)
}

/// The entries `Object.entries(v)` lists: an object's own, or the items of an array and the UTF-16 units of a string
/// by their index.
fn own_entries(v: &Value) -> Vec<(String, Value)> {
    match v {
        Value::Array(_) | Value::String(_) => {
            v.values().items().iter().enumerate().map(|(i, item)| (i.to_string(), item.clone())).collect()
        }
        Value::Children(c) => own_entries(&c.value),
        _ => v.entries(),
    }
}

/// `{ ...a, b: 1, ...c }`: later keys win, the first position of each key is kept.
pub fn merge(parts: Vec<Value>) -> Value {
    let mut out = Object::new();
    for part in parts {
        match &part {
            Value::Object(o) => out.extend(o.iter().map(|(k, v)| (k.clone(), v.clone()))),
            _ => out.extend(own_entries(&part)),
        }
    }
    Value::Object(Arc::new(out))
}

/// The props of `<Card {...v} />`: `v` when it is an object, which nothing changes, or what spreading it gives.
pub fn props(v: Value) -> Value {
    if matches!(v, Value::Object(_)) { v } else { merge(vec![v]) }
}

/// `const { a, ...rest } = v`: `rest`.
pub fn omit(v: &Value, keys: &[&str]) -> Value {
    Value::object(own_entries(v).into_iter().filter(|(k, _)| !keys.contains(&k.as_str())))
}

/// `Object.entries(v)`: `[key, value]` pairs; the keys of an array or a string are its indices, as strings.
pub fn object_entries(v: &Value) -> Value {
    Value::array(own_entries(v).into_iter().map(|(k, x)| Value::array(vec![Value::str(k), x])).collect())
}

/// `Object.hasOwn(v, key)`.
pub fn has_own(v: &Value, key: &Value) -> crate::Result<bool> {
    let name = key.to_js_string();
    Ok(match object(v)? {
        Value::Array(items) => name == "length" || index_of_key(&name).is_some_and(|at| at < items.len()),
        Value::Object(fields) => fields.contains_key(&name),
        other => own_entries(other).iter().any(|(key, _)| *key == name),
    })
}

/// `Object.fromEntries(v)`: an object of pairs, which each have a name and a value.
pub fn object_from_entries(v: &Value) -> crate::Result<Value> {
    let Value::Array(pairs) = iterable(v)? else { return Ok(Value::Undefined) };
    let mut out = Object::default();
    for pair in pairs.iter() {
        if !matches!(pair, Value::Array(_) | Value::Object(_)) {
            let shown = pair.to_js_string();
            return Err(thrown("TypeError", format!("{shown} is not an object: an entry is `[name, value]`")));
        }
        out.insert(pair.index(&Value::from(0)).to_js_string(), pair.index(&Value::from(1)));
    }
    Ok(Value::Object(Arc::new(out)))
}

/// What `<For each={v}>` renders a row for: the items of an array, or the characters of a string by their index.
pub fn rows(v: Value) -> Value {
    let v = read(v);
    if matches!(v, Value::String(_)) { v.values() } else { v }
}

/// `v.entries()`: an array's `[index, item]` pairs, the index a number; the fields of what stands in for a
/// FormData or Headers (an object).
pub fn entries(v: &Value) -> Value {
    match v {
        Value::Array(a) => {
            Value::array(a.iter().enumerate().map(|(i, x)| Value::array(vec![Value::from(i), x.clone()])).collect())
        }
        _ => object_entries(v),
    }
}

/// `v.keys()`: an array's indices, as numbers; an object's keys otherwise.
pub fn keys(v: &Value) -> Value {
    match v {
        Value::Array(a) => Value::array((0..a.len()).map(Value::from).collect()),
        _ => v.keys(),
    }
}

/// `v.values()`: an array's items; an object's values otherwise.
pub fn values(v: &Value) -> Value {
    v.values()
}

/// `await v`: a deferred value's result, or `v` itself.
pub async fn settle(v: Value) -> crate::Result<Value> {
    settle_result(v).await.map_err(crate::Error::Other)
}

/// Like [`settle`], keeping a rejection's message (for `<Await error={...}>`).
pub async fn settle_result(v: Value) -> Result<Value, String> {
    match v {
        Value::Promise(p) => p.0.await,
        v => Ok(v),
    }
}

/// A deferred value from any future: `defer(load())` in compiled TS. An answer it gives fails it, as a thrown one.
pub fn defer_value<F>(future: F) -> Value
where
    F: std::future::Future<Output = crate::Result<Value>> + crate::MaybeSend + 'static,
{
    Value::Promise(Promise::new(
        async move { future.await.and_then(crate::answers::data_of).map_err(|e| e.to_string()) },
    ))
}

/// `map.get(key)` on a plain object (FormData, Headers): the value or `null`.
pub fn get_or_null(v: &Value, key: &Value) -> Value {
    match v.get(&key.to_js_string()) {
        Value::Undefined => Value::Null,
        x => x,
    }
}

/// `error(status, text)`. Whether an answer can have the status is asked when there is one to make. Of a number that a
/// `u16` does not hold (`error(-5)`) it is the error that says so at once, with the number.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub fn error(status: &Value, text: impl Into<String>) -> crate::Error {
    let n = status.to_number();
    let held = n as u16;
    if (200.0..600.0).contains(&n) || f64::from(held) == n {
        return crate::error(held, text);
    }
    crate::error::no_status(&status.to_js_string())
}

/// The status of an argument that may be left out: `redirect('/new', moved ? 308 : undefined)`. 500 for no status.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
pub fn status_or(v: &Value, or: u16) -> u16 {
    match v.to_number() as u16 {
        _ if matches!(v, Value::Undefined) => or,
        known @ 100..1000 => known,
        _ => 500,
    }
}

/// The text of an argument that may be left out: `error(404, text)`, `new Error(text)`.
pub fn text_or(v: &Value, or: &str) -> String {
    if matches!(v, Value::Undefined) { or.to_string() } else { v.to_js_string() }
}

/// A form body as an object of fields (the first value of each name, like `FormData.get`).
pub fn form_value(pairs: Vec<(String, String)>) -> Value {
    form_fields(pairs.into_iter().map(|(k, v)| (k, Value::str(v))))
}

/// What stands in for a `FormData`: an object of its fields, the first value of each name
/// (`form.get(name)`). A value is a string, or a [`Value::File`].
pub fn form_fields(fields: impl IntoIterator<Item = (String, Value)>) -> Value {
    let mut out = Object::new();
    for (k, v) in fields {
        out.set_new(k.into(), v);
    }
    Value::Object(Arc::new(out))
}

/// `await file.text()`: an uploaded file's bytes as text, decoded as `Blob.text()` decodes them (without a
/// leading byte-order mark). On anything else it throws, as calling a method a value does not have does.
pub fn file_text(v: &Value) -> crate::Result<Value> {
    match v {
        Value::File(f) => Ok(Value::str(crate::body::utf8(&f.bytes))),
        other => Err(thrown(
            "TypeError",
            format!(
                "text() is read from an uploaded file (a file field of request.formData()), not from {}",
                match other {
                    Value::String(_) => "a string: the field was sent as text",
                    Value::Null | Value::Undefined => "null: the form has no such field",
                    _ => "this value",
                }
            ),
        )),
    }
}

fn now_ms() -> f64 {
    crate::platform::current().map_or_else(crate::platform::system_ms, |p| p.now_ms())
}

/// `Date.now()`.
pub fn date_now() -> Value {
    Value::Number(now_ms().floor())
}

/// `performance.now()` (milliseconds; only differences are meaningful).
pub fn performance_now() -> Value {
    Value::Number(now_ms())
}

/// `new Date().toISOString()`.
pub fn iso_now() -> Value {
    Value::str(iso_string(now_ms().floor()))
}

/// UTC calendar fields of a time in ms since the epoch: (year, month 1-12, day, hour, minute,
/// second, millisecond, weekday 0 = Sunday).
#[allow(clippy::cast_possible_truncation)]
pub fn civil(ms: f64) -> (i64, i64, i64, i64, i64, i64, i64, i64) {
    let ms = ms as i64;
    let days = ms.div_euclid(86_400_000);
    let rem = ms.rem_euclid(86_400_000);
    // Civil date from days since 1970-01-01 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d, rem / 3_600_000, rem / 60_000 % 60, rem / 1000 % 60, rem % 1000, (days + 4).rem_euclid(7))
}

/// `Date.UTC(year, month - 1, day, h, mi, s, ms)`: out-of-range fields roll over like JS.
#[allow(clippy::cast_precision_loss)]
pub fn utc(year: i64, month: i64, day: i64, h: i64, mi: i64, s: i64, ms: i64) -> f64 {
    let y = year + (month - 1).div_euclid(12);
    let m = (month - 1).rem_euclid(12) + 1;
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468 + day - 1;
    (days * 86_400_000 + h * 3_600_000 + mi * 60_000 + s * 1000 + ms) as f64
}

/// The largest distance from the epoch a JavaScript Date holds (TimeClip): 100,000,000 days.
const MAX_TIME: f64 = 8.64e15;

/// How compiled `new Date(text)` reads a string.
#[derive(Debug, PartialEq)]
enum DateText {
    /// A time in UTC milliseconds; NaN for a field out of range or a time past a Date's range.
    Time(f64),
    /// A date-time without an offset: JavaScript reads it in the local time zone, which this runtime does not know.
    Local,
    /// Not in the ECMAScript date-time string format.
    Format,
}

/// Exactly `n` ASCII digits at `*at`, moving past them.
fn digits_at(b: &[u8], at: &mut usize, n: usize) -> Option<i64> {
    let s = b.get(*at..*at + n)?;
    if !s.iter().all(u8::is_ascii_digit) {
        return None;
    }
    *at += n;
    Some(s.iter().fold(0, |acc, d| acc * 10 + i64::from(d - b'0')))
}

/// The fields of the ECMAScript date-time string format (ECMA-262, Date Time String Format): `YYYY` or `±YYYYYY`,
/// `-MM`, `-DD`, `THH:mm`, `:ss`, `.sss` (any number of digits, the first three count), `Z` or `±HH:mm`. The TS
/// compiler reads literals with the same grammar (`compiler/rust/date.ts`); `tests/fixtures/dates.json` holds both
/// to the JavaScript engine.
#[allow(clippy::type_complexity)]
fn date_fields(b: &[u8]) -> Option<(bool, i64, i64, i64, Option<(i64, i64, i64, i64)>, Option<(i64, i64, i64)>)> {
    let mut at = 0;
    let (minus_zero, year) = match b.first() {
        Some(&sign @ (b'+' | b'-')) => {
            at = 1;
            let y = digits_at(b, &mut at, 6)?;
            (sign == b'-' && y == 0, if sign == b'-' { -y } else { y })
        }
        _ => (false, digits_at(b, &mut at, 4)?),
    };
    let (mut month, mut day) = (1, 1);
    if b.get(at) == Some(&b'-') {
        at += 1;
        month = digits_at(b, &mut at, 2)?;
        if b.get(at) == Some(&b'-') {
            at += 1;
            day = digits_at(b, &mut at, 2)?;
        }
    }
    let (mut time, mut zone) = (None, None);
    if b.get(at) == Some(&b'T') {
        at += 1;
        let h = digits_at(b, &mut at, 2)?;
        if b.get(at) != Some(&b':') {
            return None;
        }
        at += 1;
        let mi = digits_at(b, &mut at, 2)?;
        let (mut sec, mut ms) = (0, 0);
        if b.get(at) == Some(&b':') {
            at += 1;
            sec = digits_at(b, &mut at, 2)?;
            if b.get(at) == Some(&b'.') {
                at += 1;
                let start = at;
                while b.get(at).is_some_and(u8::is_ascii_digit) {
                    at += 1;
                }
                if at == start {
                    return None;
                }
                ms = b[start..at].iter().chain(b"00").take(3).fold(0, |acc, d| acc * 10 + i64::from(d - b'0'));
            }
        }
        time = Some((h, mi, sec, ms));
        match b.get(at) {
            Some(b'Z') => {
                at += 1;
                zone = Some((1, 0, 0));
            }
            Some(&sign @ (b'+' | b'-')) => {
                at += 1;
                let zh = digits_at(b, &mut at, 2)?;
                if b.get(at) != Some(&b':') {
                    return None;
                }
                at += 1;
                zone = Some((if sign == b'-' { -1 } else { 1 }, zh, digits_at(b, &mut at, 2)?));
            }
            _ => {}
        }
    }
    (at == b.len()).then_some((minus_zero, year, month, day, time, zone))
}

fn date_text(s: &str) -> DateText {
    let Some((minus_zero, year, month, day, time, zone)) = date_fields(s.as_bytes()) else {
        return DateText::Format;
    };
    let (h, mi, sec, ms) = time.unwrap_or((0, 0, 0, 0));
    let (sign, zh, zm) = zone.unwrap_or((1, 0, 0));
    let valid = !minus_zero
        && (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && mi <= 59
        && sec <= 59
        && (h < 24 || (h == 24 && mi == 0 && sec == 0 && ms == 0))
        && zh <= 23
        && zm <= 59;
    if !valid {
        return DateText::Time(f64::NAN);
    }
    if time.is_some() && zone.is_none() {
        return DateText::Local;
    }
    #[allow(clippy::cast_precision_loss)]
    let t = utc(year, month, day, h, mi, sec, ms) - (sign * (zh * 60 + zm) * 60_000) as f64;
    DateText::Time(if t.abs() > MAX_TIME { f64::NAN } else { t })
}

/// `new Date(value).toISOString()` in compiled code: a number (or `null`, a boolean) is a time, cut to whole
/// milliseconds; a string, or what reads as one, is parsed by [`date_text`]. An Invalid Date throws as
/// `toISOString` does, and so does text JavaScript would read in a way this runtime can't repeat: a date-time
/// without an offset (local time), or text outside the format (engines read it each their own way).
pub fn date_iso(value: &Value) -> crate::Result<Value> {
    let t = match value {
        Value::Undefined | Value::Null | Value::Bool(_) | Value::Number(_) => value.to_number(),
        other => match date_text(&other.to_js_string()) {
            DateText::Time(t) => t,
            DateText::Local => {
                return Err(thrown(
                    "RangeError",
                    "Invalid time value: a date-time without an offset is read in the server's local time zone, \
                     which the Rust runtime does not know: add Z for UTC or an offset such as +05:30",
                ));
            }
            DateText::Format => {
                return Err(thrown(
                    "RangeError",
                    "Invalid time value: not in the ECMAScript date-time string format (2026-12-12, \
                     2026-12-12T09:45:30.000Z, 2026-12-12T15:15:30+05:30) both runtimes read the same way",
                ));
            }
        },
    };
    if !t.is_finite() || t.abs() > MAX_TIME {
        return Err(thrown("RangeError", "Invalid time value"));
    }
    // TimeClip: towards zero, and never -0.
    Ok(Value::str(iso_string(t.trunc() + 0.0)))
}

/// `Date.prototype.toISOString()` for a time in ms since the epoch (UTC).
pub fn iso_string(ms: f64) -> String {
    let (y, m, d, h, mi, s, milli, _) = civil(ms.floor());
    let year = if (0..=9999).contains(&y) {
        format!("{y:04}")
    } else {
        format!("{}{:06}", if y < 0 { '-' } else { '+' }, y.abs())
    };
    format!("{year}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milli:03}Z")
}

/// `await Promise.all([…])`: the calls run at once, and the first to fail fails the whole, as in JavaScript.
pub async fn all<E>(calls: Vec<crate::BoxFuture<'_, crate::Result<Value, E>>>) -> crate::Result<Value, E> {
    futures_util::future::try_join_all(calls).await.map(Value::array)
}

/// `await sleep(ms, value)` from `fyrqo/server`.
pub async fn sleep(ms: &Value, value: Value) -> crate::Result<Value> {
    let n = ms.to_number();
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let ms = if n.is_finite() && n > 0.0 { n as u64 } else { 0 };
    if let Some(p) = crate::platform::current() {
        p.sleep(ms).await;
    }
    Ok(value)
}

/// A module-level `let`: one value per process (like a JS module), behind a lock.
pub struct State(std::sync::OnceLock<std::sync::Mutex<Value>>);

// Wasm is single-threaded: the lock is never contended.
#[cfg(target_arch = "wasm32")]
unsafe impl Sync for State {}

impl State {
    pub const fn new() -> State {
        State(std::sync::OnceLock::new())
    }
    /// The value, also after a change of it has panicked: it is the one from before, as when the change throws.
    fn lock(&self, init: fn() -> Value) -> std::sync::MutexGuard<'_, Value> {
        let cell = self.0.get_or_init(|| std::sync::Mutex::new(init()));
        cell.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }
    /// `let name = value`, when the module's top level runs ([`Module`]).
    pub fn start(&self, value: Value) {
        self.set(Value::default, value);
    }
    pub fn get(&self, init: fn() -> Value) -> Value {
        self.lock(init).clone()
    }
    /// The operand is computed outside the lock. Only a pure arithmetic operation runs inside it.
    pub fn update(&self, init: fn() -> Value, op: fn(&Value, &Value) -> Value, rhs: &Value) {
        let mut v = self.lock(init);
        *v = op(&v, rhs);
    }
    /// Generated value transforms only. The compiler snapshots all external inputs beforehand,
    /// so no user callback, await or nested state read can occur while holding the lock.
    #[doc(hidden)]
    pub fn transform(
        &self,
        init: fn() -> Value,
        apply: impl FnOnce(&Value) -> crate::Result<Value>,
    ) -> crate::Result<()> {
        let mut value = self.lock(init);
        *value = apply(&value)?;
        Ok(())
    }
    pub fn set(&self, init: fn() -> Value, value: Value) {
        *self.lock(init) = value;
    }
}

impl Default for State {
    fn default() -> State {
        State::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_module_variable_keeps_its_value_when_a_change_of_it_panics() {
        static CLOSED: State = State::new();
        let init = || Value::from(true);
        let change = || CLOSED.transform(init, |_| panic!("a change that fails"));
        assert!(std::panic::catch_unwind(change).is_err());
        assert!(CLOSED.get(init).truthy());
        CLOSED.set(init, Value::from(false));
        assert!(!CLOSED.get(init).truthy());
    }

    #[test]
    fn invalid_expansions_fail_before_allocating() {
        let text = Value::str("ab");
        let length = Value::Number(1e14);
        assert!(text.try_pad_start(&length, &Value::Undefined).is_err());
        assert!(text.try_pad_end(&length, &Value::Undefined).is_err());
        assert!(text.try_repeat(&length).is_err());
        assert!(text.try_repeat(&(-1).into()).is_err());
        assert!(length.try_to_fixed(&101.into()).is_err());
    }

    #[test]
    fn an_object_of_pairs_has_the_names_in_the_order_of_javascript() {
        let of = |json: &str| object_from_entries(&json_parse(json).unwrap());
        let shown = of(r#"[["b", 1], ["2", "x"], ["a", null], [1, true], ["b", 3], ["c"]]"#).unwrap();
        assert_eq!(shown.to_json().unwrap(), r#"{"1":true,"2":"x","b":3,"a":null}"#);
        let has = |json: &str, key: &str| has_own(&json_parse(json).unwrap(), &Value::str(key)).unwrap();
        assert!(has(r#"{"a":null}"#, "a") && !has(r#"{"a":1}"#, "toString") && has("[1]", "0") && has("[]", "length"));
        assert!(
            !has("[1]", "1")
                && !has("[1]", "01")
                && !has("3", "length")
                && has_own(&Value::Null, &Value::str("a")).is_err()
        );
        for wrong in ["[1]", "[null]", r#"["ab"]"#, "{}", "null"] {
            assert!(of(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn json_parse_reads_numbers_as_javascript_does() {
        // serde_json's default parse can be one unit off in the last place; `JSON.parse` never is.
        for text in ["123456789012345680000", "0.30000000000000004", "1.7976931348623157e308", "5e-324"] {
            let parsed = parse(text).unwrap();
            let Value::Number(n) = parsed else { panic!("{text} is not a number") };
            assert_eq!(n, text.parse::<f64>().unwrap(), "{text}");
        }
        assert_eq!(number_to_string(parse("123456789012345680000").unwrap().to_number()), "123456789012345680000");
    }

    #[test]
    fn an_argument_left_out_has_its_default() {
        assert_eq!((status_or(&Value::Undefined, 303), status_or(&308.into(), 303)), (303, 308));
        assert_eq!(status_or(&Value::Null, 303), 500);
        assert_eq!([text_or(&Value::Undefined, "Error"), text_or(&"".into(), "Error")], ["Error", ""]);
        assert_eq!(text_or(&Value::Null, "Error"), "null");
    }

    #[test]
    fn a_child_of_an_island_and_a_promise_are_equal_to_themselves_only() {
        let child = || Value::Children(Arc::new(Children { value: "a".into(), first: true, last: true }));
        let promise = || Value::Promise(Promise::new(async { Ok(Value::Null) }));
        for make in [child as fn() -> Value, promise] {
            let one = make();
            assert!(strict_eq(&one, &one.clone()) && loose_eq(&one, &one.clone()));
            assert!(!strict_eq(&one, &make()));
        }
    }

    #[test]
    fn operators_follow_js() {
        assert_eq!(add(&"a".into(), &1.into()).to_js_string(), "a1");
        assert_eq!(add(&1.into(), &2.into()).to_js_string(), "3");
        assert_eq!(add(&Value::array(vec![1.into(), 2.into()]), &"x".into()).to_js_string(), "1,2x");
        assert_eq!(add(&Value::Null, &1.into()).to_js_string(), "1");
        assert_eq!(add(&Value::Undefined, &1.into()).to_js_string(), "NaN");
        assert!(lt(&"B".into(), &"a".into()));
        assert!(lt(&"10".into(), &"9".into()));
        assert!(gt(&10.into(), &"9".into()));
        assert!(loose_eq(&Value::Null, &Value::Undefined));
        assert!(!strict_eq(&Value::Null, &Value::Undefined));
        assert!(!Value::str("").truthy() && Value::str("0").truthy() && !Value::Number(f64::NAN).truthy());
        assert_eq!(rem(&(-5).into(), &3.into()).to_js_string(), "-2");
        assert_eq!(math::round(&(-2.5).into()).to_js_string(), "-2");
        assert_eq!(math::sin(&"x".into()).to_js_string(), "NaN");
        assert_eq!(math::log(&(-0.0).into()).to_js_string(), "-Infinity");
        assert_eq!(math::log10(&1000.into()).to_js_string(), "3");
        assert_eq!(math::clz32(&(-1).into()).to_js_string(), "0");
        assert_eq!(math::fround(&5.5.into()).to_js_string(), "5.5");
        assert_eq!(math::fround(&5.05.into()).to_js_string(), "5.050000190734863");
        assert_eq!(math::imul(&4294967295i64.into(), &5.into()).to_js_string(), "-5");
        assert_eq!(math::atan2(&0.0.into(), &(-0.0).into()).to_js_string(), "3.141592653589793");
        let [none, endless] = [f64::NAN, f64::NEG_INFINITY].map(Value::from);
        assert_eq!(math::hypot(&[none.clone(), endless]).to_js_string(), "Infinity");
        assert_eq!(math::hypot(&[3.into(), 4.into()]).to_js_string(), "5");
        assert_eq!(math::hypot(&[]).to_js_string(), "0");
        assert_eq!(math::hypot(&[none, 1.into()]).to_js_string(), "NaN");
        assert_eq!(math::round(&2.5.into()).to_js_string(), "3");
        let zeros = [Value::from(0), Value::Number(-0.0)];
        for values in [&zeros, &[zeros[1].clone(), zeros[0].clone()]] {
            assert!(
                math::min(values).to_number().is_sign_negative() && math::max(values).to_number().is_sign_positive()
            );
        }
        let of = |f: fn(&[Value]) -> Value, values: &[f64]| {
            f(&values.iter().map(|n| Value::Number(*n)).collect::<Vec<_>>()).to_js_string()
        };
        assert_eq!([of(math::min, &[2.0, -1.0, 3.0]), of(math::max, &[2.0, -1.0, 3.0])], ["-1", "3"]);
        assert_eq!([of(math::min, &[f64::NAN, 1.0]), of(math::max, &[1.0, f64::NAN])], ["NaN", "NaN"]);
        assert_eq!([of(math::min, &[]), of(math::max, &[])], ["Infinity", "-Infinity"]);
        let pow = |a: f64, b: f64| math::pow(&a.into(), &b.into()).to_js_string();
        for (a, b) in [(1.0, f64::NAN), (1.0, f64::INFINITY), (-1.0, f64::NEG_INFINITY), (f64::NAN, 1.0)] {
            assert_eq!(pow(a, b), "NaN", "{a} ** {b}");
        }
        assert_eq!([pow(f64::NAN, 0.0), pow(2.0, 10.0), pow(4.0, 0.5), pow(2.0, -1.0)], ["1", "1024", "2", "0.5"]);
    }

    #[test]
    fn methods_follow_js() {
        let a = Value::from(vec![1, 2, 3, 4]);
        assert_eq!(a.slice(&1.into(), &(-1).into()).to_json().unwrap(), "[2,3]");
        assert_eq!(a.map(|v, _| mul(v, &2.into())).join(&"-".into()).to_js_string(), "2-4-6-8");
        assert_eq!(a.filter(|v, _| gt(v, &2.into())).to_json().unwrap(), "[3,4]");
        assert_eq!(Value::from(vec![Value::Null, 1.into()]).join(&Value::Undefined).to_js_string(), ",1");
        assert_eq!(Value::str("héllo").slice(&1.into(), &3.into()).to_js_string(), "él");
        // `undefined` is no argument, `null` is 0.
        assert_eq!(a.slice(&Value::Null, &Value::Null).items().len(), 0);
        assert_eq!(a.slice(&Value::Undefined, &Value::Undefined).to_json(), a.to_json());
        assert_eq!(Value::str("😀a").get("length").to_js_string(), "3");
        assert_eq!(Value::from(1.005).to_fixed(&2.into()).to_js_string(), "1.00");
        assert_eq!(Value::from(1.5).to_fixed(&0.into()).to_js_string(), "2");
        assert_eq!(Value::from(2.5).to_fixed(&0.into()).to_js_string(), "3");
        assert_eq!(Value::from(-1.5).to_fixed(&0.into()).to_js_string(), "-2");
        assert_eq!(Value::from(0.000_001).to_fixed(&2.into()).to_js_string(), "0.00");
        assert_eq!(Value::from(-0.001).to_fixed(&2.into()).to_js_string(), "-0.00");
        assert_eq!(Value::from(1234.5678).to_fixed(&2.into()).to_js_string(), "1234.57");
        assert_eq!(Value::str("5").pad_start(&3.into(), &"0".into()).to_js_string(), "005");
        assert_eq!(parse_int(&"42px".into()).to_js_string(), "42");
        assert_eq!(parse_int(&" 0x1F".into()).to_js_string(), "31");
        assert_eq!(parse_int(&"\u{feff}-7".into()).to_js_string(), "-7");
        assert_eq!(parse_float(&"3.5e2x".into()).to_js_string(), "350");
        assert_eq!(string_to_number(" 0x1F "), 31.0);
        assert!(string_to_number("12px").is_nan());
        assert_eq!(string_to_number(""), 0.0);
    }

    #[test]
    fn objects_enumerate_in_js_order() {
        // Array indices first, ascending; then the other keys as they were added. An index is a
        // canonical integer below 2^32 - 1: "01", "-1", "1.5" and "4294967295" are ordinary keys.
        let o = Value::object(
            [
                ("10", "ten"),
                ("2", "two"),
                ("title", "T"),
                ("1", "one"),
                ("01", "padded"),
                ("-1", "negative"),
                ("4294967295", "past"),
                ("4294967294", "last"),
                ("1.5", "fraction"),
            ]
            .map(|(k, v)| (k, Value::str(v))),
        );
        let keys = r#"["1","2","10","4294967294","title","01","-1","4294967295","1.5"]"#;
        let json = concat!(
            r#"{"1":"one","2":"two","10":"ten","4294967294":"last","title":"T","#,
            r#""01":"padded","-1":"negative","4294967295":"past","1.5":"fraction"}"#
        );
        assert_eq!(o.keys().to_json().unwrap(), keys);
        assert_eq!(
            o.values().to_json().unwrap(),
            r#"["one","two","ten","last","T","padded","negative","past","fraction"]"#
        );
        assert_eq!(entries(&o).slice(&0.into(), &2.into()).to_json().unwrap(), r#"[["1","one"],["2","two"]]"#);
        assert_eq!(o.to_json().unwrap(), json);
        assert_eq!(stringify(&o), json);
        assert_eq!(serde_json::to_string(&o).unwrap(), json);
        assert_eq!(serde_json::to_string(&o.to_json_value()).unwrap(), json);
        // Spread and rest copy in that order, and are read in it.
        let spread =
            merge(vec![Value::object([("z", Value::from(0))]), o.clone(), Value::object([("0", Value::Null)])]);
        assert_eq!(
            spread.keys().to_json().unwrap(),
            r#"["0","1","2","10","4294967294","z","title","01","-1","4294967295","1.5"]"#
        );
        assert_eq!(
            omit(&o, &["title", "2"]).keys().to_json().unwrap(),
            r#"["1","10","4294967294","01","-1","4294967295","1.5"]"#
        );
        assert_eq!(parse(r#"{"b":1,"7":2,"3":3}"#).unwrap().to_json().unwrap(), r#"{"3":3,"7":2,"b":1}"#);
        // Without an index among the keys, the order is the insertion order.
        let plain = Value::object([("b", Value::from(1)), ("a", Value::from(2))]);
        assert_eq!(plain.keys().to_json().unwrap(), r#"["b","a"]"#);
    }

    #[test]
    fn every_safe_integer_is_a_whole_number_to_serde() {
        for n in [0_i64, -5, 9_007_199_254_740_991, -9_007_199_254_740_991] {
            let value = Value::from(n);
            assert_eq!(value.to_serde::<i64>().unwrap(), n);
            assert_eq!(serde_json::to_string(&value).unwrap(), n.to_string());
        }
        for n in [9_007_199_254_740_992.0, 0.5, f64::NAN, f64::INFINITY] {
            assert!(!is_safe_integer(n), "{n}");
        }
    }

    #[test]
    fn replace_first_changes_one_occurrence() {
        let first =
            |s: &str, from: &str, to: &str| Value::str(s).replace_first(&from.into(), &to.into()).to_js_string();
        assert_eq!(first("ada", "a", "X"), "Xda");
        assert_eq!(first("ada", "d", "<$`|$'|$&>"), "a<a|a|d>a");
        assert_eq!(first("ada", "", "-"), "-ada");
        assert_eq!(first("ada", "z", "$&"), "ada");
    }
    #[test]
    fn replace_all_substitutes_like_js() {
        let all = |s: &str, from: &str, to: &str| Value::str(s).replace_all(&from.into(), &to.into()).to_js_string();
        assert_eq!(all("ada", "a", "X"), "XdX");
        assert_eq!(all("ada", "a", "[$&]"), "[a]d[a]");
        assert_eq!(all("ada", "a", "$$"), "$d$");
        assert_eq!(all("ada", "a", "$$$&$"), "$a$d$a$");
        assert_eq!(all("ada", "d", "<$`|$'>"), "a<a|a>a");
        assert_eq!(all("ada", "a", "$'"), "dad");
        assert_eq!(all("aaa", "aa", "$`|"), "|a");
        // A string pattern has no capture groups: `$1`, `$0` and `$<name>` are text.
        assert_eq!(all("ada", "a", "$1"), "$1d$1");
        assert_eq!(all("ada", "a", "$0$<n>$"), "$0$<n>$d$0$<n>$");
        assert_eq!(all("x.y.z", ".", "$&$&"), "x..y..z");
        assert_eq!(all("ada", "z", "$&"), "ada");
        // An empty pattern matches between every two UTF-16 code units, and at both ends.
        assert_eq!(all("ada", "", "-"), "-a-d-a-");
        assert_eq!(all("", "", "[$&]"), "[]");
        assert_eq!(all("a😀", "", "-").encode_utf16().count(), 7);
        assert_eq!(all("😀a😀", "😀", "$&$&"), "😀😀a😀😀");
    }

    #[test]
    fn whitespace_is_ecmascripts() {
        // U+FEFF (a byte-order mark) is white space in ECMAScript and not in Unicode's White_Space;
        // U+0085 is the other way round, and U+180E is white space in neither.
        assert_eq!(Value::str("\u{feff}amount ").trim().to_js_string(), "amount");
        assert_eq!(Value::str("\u{a0}\u{2028}x y\u{3000}\u{feff}\t").trim().to_js_string(), "x y");
        assert_eq!(Value::str("\u{85}x\u{85}").trim().to_js_string(), "\u{85}x\u{85}");
        assert_eq!(Value::str("\u{180e}x").trim().to_js_string(), "\u{180e}x");
        assert_eq!(parse_float(&"\u{feff}19.95".into()).to_js_string(), "19.95");
        assert_eq!(parse_float(&"\u{2003}\n-1.5e1x".into()).to_js_string(), "-15");
        assert!(parse_float(&"\u{85}1".into()).to_number().is_nan());
        assert_eq!(parse_int(&"\u{feff}42px".into()).to_js_string(), "42");
        assert!(parse_int(&"\u{85}42".into()).to_number().is_nan());
        assert_eq!(string_to_number("\u{feff}7\u{2029}"), 7.0);
        assert!(string_to_number("\u{85}7").is_nan());
    }

    #[test]
    fn rounding_follows_js() {
        let round = |n: f64| math::round(&n.into()).to_number();
        // The neighbours of the halves: the doubles just under, at and just over each one.
        for (n, want) in [
            (0.499_999_999_999_999_94, 0.0),
            (0.5, 1.0),
            (0.500_000_000_000_000_1, 1.0),
            (1.499_999_999_999_999_8, 1.0),
            (1.5, 2.0),
            (2.5, 3.0),
            (-0.500_000_000_000_000_1, -1.0),
            (-1.5, -1.0),
            (-1.500_000_000_000_000_2, -2.0),
            (-2.5, -2.0),
            (4_503_599_627_370_495.5, 4_503_599_627_370_496.0),
            // Past 2^52 every double is an integer: adding one half would round an odd one to even.
            (4_503_599_627_370_497.0, 4_503_599_627_370_497.0),
            (-4_503_599_627_370_497.0, -4_503_599_627_370_497.0),
            (9_007_199_254_740_991.0, 9_007_199_254_740_991.0),
            (f64::INFINITY, f64::INFINITY),
            (f64::NEG_INFINITY, f64::NEG_INFINITY),
        ] {
            assert_eq!(round(n), want, "Math.round({n})");
        }
        assert!(round(f64::NAN).is_nan());
        // A zero keeps the sign of what was rounded: `1 / Math.round(-0.2)` is -Infinity.
        for n in [-0.0, -0.2, -0.499_999_999_999_999_94, -0.5] {
            assert!(round(n) == 0.0 && round(n).is_sign_negative(), "Math.round({n})");
        }
        for n in [0.0, 0.2, 0.499_999_999_999_999_94] {
            assert!(round(n) == 0.0 && round(n).is_sign_positive(), "Math.round({n})");
        }

        let fixed = |n: f64, d: i32| Value::from(n).to_fixed(&d.into()).to_js_string();
        // A negative value keeps its sign when every digit rounds to zero; `-0` has none.
        assert_eq!(fixed(-0.001, 2), "-0.00");
        assert_eq!(fixed(-0.0001, 0), "-0");
        assert_eq!(fixed(-1e-7, 3), "-0.000");
        assert_eq!(fixed(-0.0, 2), "0.00");
        assert_eq!(fixed(0.001, 2), "0.00");
        assert_eq!(fixed(-0.005, 2), "-0.01");
        assert_eq!(fixed(-1.005, 2), "-1.00");
        assert_eq!(fixed(-2.5, 0), "-3");
    }

    #[test]
    fn optional_arguments_follow_js() {
        let radix = |s: &str, r: Value| parse_int_radix(&s.into(), &r).to_js_string();
        assert_eq!(radix("101", 2.into()), "5");
        assert_eq!(radix("ff", 16.into()), "255");
        assert_eq!(radix("0xff", 16.into()), "255");
        assert_eq!(radix("0xff", 10.into()), "0");
        assert_eq!(radix("z", 36.into()), "35");
        assert_eq!(radix("12", 0.into()), "12");
        assert_eq!(radix("12", 1.into()), "NaN");
        assert_eq!(radix("12", 37.into()), "NaN");
        assert_eq!(radix("-10", 8.into()), "-8");
        assert_eq!(radix("19", 8.into()), "1");
        assert_eq!(radix("10", Value::Number(f64::NAN)), "10");

        let s = Value::str("red,green,blue");
        assert_eq!(s.split_limit(&",".into(), &2.into()).to_json().unwrap(), r#"["red","green"]"#);
        assert_eq!(s.split_limit(&",".into(), &0.into()).to_json().unwrap(), "[]");
        assert_eq!(s.split_limit(&",".into(), &(-1).into()).to_json().unwrap(), r#"["red","green","blue"]"#);
        assert_eq!(Value::str("abc").split_limit(&"".into(), &2.into()).to_json().unwrap(), r#"["a","b"]"#);
        assert_eq!(split(&"abc".into(), &"".into(), &2.into()).unwrap().to_json().unwrap(), r#"["a","b"]"#);
        assert!(!s.includes_from(&"red".into(), &1.into()));
        assert!(s.includes_from(&"blue".into(), &(-5).into()));
        assert!(s.starts_with_at(&"green".into(), &4.into()));
        assert!(!s.starts_with_at(&"red".into(), &99.into()));
        assert!(s.ends_with_at(&"red".into(), &3.into()));
        assert!(!s.ends_with_at(&"blue".into(), &3.into()));
        assert_eq!(s.index_of_from(&"e".into(), &2.into()).to_js_string(), "6");
        assert_eq!(s.index_of_from(&"".into(), &99.into()).to_js_string(), "14");
        assert_eq!(Value::str("😀ab").index_of_from(&"b".into(), &1.into()).to_js_string(), "3");

        let a = Value::from(vec![1, 2, 3]);
        assert!(!a.includes_from(&1.into(), &1.into()));
        assert!(a.includes_from(&3.into(), &(-1).into()));
        assert_eq!(a.index_of_from(&3.into(), &(-1).into()).to_js_string(), "2");
        assert_eq!(a.index_of_from(&1.into(), &(-1).into()).to_js_string(), "-1");
        assert_eq!(Value::str("a").concat(&"b".into()).to_js_string(), "ab");
    }

    #[test]
    fn split_keeps_supplementary_characters_whole_or_throws() {
        let json = |v: crate::Result<Value>| v.unwrap().to_json().unwrap();
        let none = Value::Undefined;
        // A separator next to an emoji, around one, as the separator, and at a limit: the emoji stays whole.
        let row = Value::str("a📦,b,📦c");
        assert_eq!(json(split(&row, &",".into(), &none)), r#"["a📦","b","📦c"]"#);
        assert_eq!(json(split(&row, &",".into(), &2.into())), r#"["a📦","b"]"#);
        assert_eq!(json(split(&row, &",".into(), &0.into())), "[]");
        assert_eq!(json(split(&"x📦y📦z".into(), &"📦".into(), &none)), r#"["x","y","z"]"#);
        assert_eq!(json(split(&"x📦y📦z".into(), &"📦".into(), &1.into())), r#"["x"]"#);
        assert_eq!(json(split(&"📦".into(), &"📦".into(), &none)), r#"["",""]"#);
        assert_eq!(json(split(&row, &none, &none)), r#"["a📦,b,📦c"]"#);
        // An empty separator gives UTF-16 units: whole characters in the Basic Multilingual Plane...
        assert_eq!(json(split(&"Ordé".into(), &"".into(), &none)), r#"["O","r","d","é"]"#);
        // ...and units the limit stops before an emoji.
        assert_eq!(json(split(&"ab📦".into(), &"".into(), &2.into())), r#"["a","b"]"#);
        // Half an emoji is no Rust string: `split_limit` made it U+FFFD, and joining gave `Order �� paid`.
        let label = Value::str("Order 📦 paid");
        let lossy = label.split_limit(&"".into(), &none).join(&"".into());
        assert_ne!(lossy.to_js_string(), label.to_js_string());
        for limit in [none.clone(), Value::from(7), Value::from(8)] {
            let e = split(&label, &"".into(), &limit).unwrap_err().to_string();
            assert!(e.contains("[...text]"), "{e}");
        }
        assert!(split(&"📦".into(), &"".into(), &1.into()).is_err());
    }

    #[test]
    fn json_like_js() {
        #[derive(serde::Serialize)]
        struct Post {
            title: String,
            views: u32,
            score: f64,
            tags: Vec<String>,
            draft: Option<bool>,
        }
        let p = Post { title: "a\"b</".into(), views: 3, score: 1.0, tags: vec!["x".into()], draft: None };
        assert_eq!(stringify(&p), r#"{"title":"a\"b</","views":3,"score":1,"tags":["x"],"draft":null}"#);
        let there = Value::Function;
        assert!(there.truthy() && !there.is_nullish() && !strict_eq(&there, &Value::Undefined));
        assert_eq!((there.type_of(), there.to_json()), ("function", None));
        let given = Value::object([("a", there.clone()), ("b", Value::array(vec![there.clone()]))]);
        assert_eq!(given.to_json().as_deref(), Some(r#"{"b":[null]}"#));
        assert_eq!(serde_json::to_string(&given).unwrap(), r#"{"b":[null]}"#);
        assert_eq!(given.to_json_value(), serde_json::json!({ "b": [null] }));
        let v = Value::object([("a", Value::Undefined), ("b", Value::array(vec![Value::Undefined]))]);
        assert_eq!(v.to_json().unwrap(), r#"{"b":[null]}"#);
        assert_eq!(Value::str("\u{1}\n").to_json().unwrap(), r#""\u0001\n""#);
        assert_eq!(parse(r#"{"z":1,"a":[true,null]}"#).unwrap().to_json().unwrap(), r#"{"z":1,"a":[true,null]}"#);
    }

    #[test]
    fn iso_strings_match_to_iso_string() {
        assert_eq!(iso_string(0.0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_string(1_733_659_200_123.0), "2024-12-08T12:00:00.123Z");
        assert_eq!(iso_string(951_782_400_000.0), "2000-02-29T00:00:00.000Z");
        assert_eq!(iso_string(-1.0), "1969-12-31T23:59:59.999Z");
    }

    #[test]
    fn spreads_follow_js_order() {
        let a = Value::object([("x", Value::from(1)), ("y", Value::from(2))]);
        let b = Value::object([("x", Value::from(3)), ("z", Value::from(4))]);
        assert_eq!(merge(vec![a.clone(), b]).to_json().unwrap(), r#"{"x":3,"y":2,"z":4}"#);
        assert_eq!(omit(&a, &["x"]).to_json().unwrap(), r#"{"y":2}"#);
        let arr = spread_array(vec![
            Item::One(Value::from(0)),
            Item::Many(Value::array(vec![Value::from(1), Value::from(2)])),
        ]);
        assert_eq!(arr.to_json().unwrap(), "[0,1,2]");
        // A list that something else has keeps its items.
        let copy = spread_array(vec![Item::Many(arr.clone())]);
        assert_eq!((copy.to_json(), arr.items().len()), (arr.to_json(), 3));
        assert_eq!(entries(&a).to_json().unwrap(), r#"[["x",1],["y",2]]"#);
    }

    #[test]
    fn iteration_follows_js() {
        let json = |v: Value| v.to_json().unwrap();
        // A string is iterated by code point (`s[1]` and `split('')` go by UTF-16 unit).
        assert_eq!(json(iterable(&"A😀B".into()).unwrap()), r#"["A","😀","B"]"#);
        assert_eq!(json(iterable(&"".into()).unwrap()), "[]");
        let xs = Value::from(vec!["x", "y"]);
        assert_eq!(json(iterable(&xs).unwrap()), r#"["x","y"]"#);
        // Not iterable: an error, as in JavaScript, where it was a loop that ran zero times.
        let object = Value::object([("a", Value::from(1))]);
        for v in [Value::Undefined, Value::Null, Value::from(5), Value::from(true), object.clone()] {
            let e = iterable(&v).unwrap_err().to_string();
            assert!(e.contains("is not iterable"), "{e}");
        }
        // `Object.keys(xs)` gives indices as strings, `xs.keys()` as numbers.
        assert_eq!(json(xs.keys()), r#"["0","1"]"#);
        assert_eq!(json(keys(&xs)), "[0,1]");
        assert_eq!(json(xs.values()), r#"["x","y"]"#);
        assert_eq!(json(values(&xs)), r#"["x","y"]"#);
        assert_eq!(json(object_entries(&xs)), r#"[["0","x"],["1","y"]]"#);
        assert_eq!(json(entries(&xs)), r#"[[0,"x"],[1,"y"]]"#);
        assert_eq!(json(Value::str("ab").keys()), r#"["0","1"]"#);
        assert_eq!(json(Value::str("ab").values()), r#"["a","b"]"#);
        assert_eq!(json(object_entries(&"ab".into())), r#"[["0","a"],["1","b"]]"#);
        assert_eq!(json(keys(&object)), r#"["a"]"#);
        assert_eq!(json(values(&object)), "[1]");
        assert_eq!(json(entries(&object)), r#"[["a",1]]"#);
        assert_eq!(json(Value::from(1).keys()), "[]");
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn module_transforms_keep_concurrent_appends_and_roll_back_errors() {
        static S: State = State::new();
        fn init() -> Value {
            Value::array(Vec::new())
        }
        std::thread::scope(|scope| {
            for i in 0..4 {
                scope.spawn(move || {
                    for n in 0..32 {
                        let item = Value::from(i * 32 + n);
                        S.transform(init, |current| {
                            Ok(spread_array(vec![Item::Many(iterable(current)?), Item::One(item)]))
                        })
                        .unwrap();
                    }
                });
            }
        });
        assert_eq!(S.get(init).items().len(), 128);
        assert!(S.transform(init, |_| Err(crate::other("bad"))).is_err());
        assert_eq!(S.get(init).items().len(), 128);
        S.transform(init, |current| Ok(current.slice(&Value::from(-50), &Value::Undefined))).unwrap();
        assert_eq!(S.get(init).items().len(), 50);
    }

    #[test]
    fn module_state_starts_from_its_initializer() {
        static S: State = State::new();
        fn init() -> Value {
            Value::from(5)
        }
        assert_eq!(S.get(init).to_number(), 5.0);
        S.set(init, Value::from(6));
        assert_eq!(S.get(init).to_number(), 6.0);
    }
}
