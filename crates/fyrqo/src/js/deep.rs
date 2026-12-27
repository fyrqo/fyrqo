//! Values that hold values that hold values, thousands of times over: a list built in a loop, `{ next: rest }`. A
//! function that calls itself for each level would use up the stack of the thread. So past [`DEEP`] levels these keep
//! their place in a list instead, and dropping does once the stack is short.

use super::{Fields, Key, Value, own_properties, write_json, write_json_string};
use crate::stack;
use indexmap::IndexMap;
use std::fmt;
use std::ops::{Deref, DerefMut};
use std::sync::Arc;

/// How many levels a function goes down by calling itself. The data of most apps has fewer.
pub(super) const DEEP: usize = 32;

/// Whether the lists and objects in `v` are nested more than `levels` deep.
pub(super) fn over(v: &Value, levels: usize) -> bool {
    match v {
        Value::Array(items) => levels == 0 || items.iter().any(|v| over(v, levels - 1)),
        Value::Object(o) => levels == 0 || o.values().any(|v| over(v, levels - 1)),
        Value::Children(c) => over(&c.value, levels),
        _ => false,
    }
}

/* ---------------------------------------------------------------- walks */

/// What a walk comes by, in the order JavaScript reads a value.
enum Step<'a> {
    Open(&'a Value),
    Key(&'a str),
    /// A value the walk does not go into.
    Leaf(&'a Value),
    Close(&'a Value),
}

type Inside<'a> = Box<dyn Iterator<Item = (Option<&'a str>, &'a Value)> + 'a>;

/// Walks through `v` and everything in it for which `inside` gives something.
fn walk<'a>(v: &'a Value, inside: fn(&'a Value) -> Option<Inside<'a>>, each: &mut dyn FnMut(Step<'a>)) {
    let mut open: Vec<(&'a Value, Inside<'a>)> = Vec::new();
    let mut next = Some(v);
    loop {
        if let Some(v) = next.take() {
            if let Some(items) = inside(v) {
                each(Step::Open(v));
                open.push((v, items));
            } else {
                each(Step::Leaf(v));
            }
        }
        let Some((of, items)) = open.last_mut() else { return };
        if let Some((key, item)) = items.next() {
            if let Some(key) = key {
                each(Step::Key(key));
            }
            next = Some(item);
        } else {
            each(Step::Close(of));
            open.pop();
        }
    }
}

fn items_of(v: &Value) -> Option<Inside<'_>> {
    match v {
        Value::Array(items) => Some(Box::new(items.iter().map(|item| (None, item)))),
        _ => None,
    }
}

fn fields_or_items_of(v: &Value) -> Option<Inside<'_>> {
    match v {
        Value::Object(o) => Some(Box::new(
            own_properties(o)
                .filter(|(_, item)| !matches!(item, Value::Undefined))
                .map(|(key, item)| (Some(key.as_str()), item)),
        )),
        _ => items_of(v),
    }
}

/// `JSON.stringify` of a value of any depth.
pub(super) fn write_json_of(out: &mut String, v: &Value) {
    let mut comma = false;
    walk(v, fields_or_items_of, &mut |step| {
        if comma && !matches!(step, Step::Close(_)) {
            out.push(',');
        }
        comma = !matches!(step, Step::Open(_) | Step::Key(_));
        match step {
            Step::Open(v) => out.push(if matches!(v, Value::Array(_)) { '[' } else { '{' }),
            Step::Close(v) => out.push(if matches!(v, Value::Array(_)) { ']' } else { '}' }),
            Step::Leaf(v) => write_json(out, v, 0),
            Step::Key(key) => {
                write_json_string(out, key);
                out.push(':');
            }
        }
    });
}

/// `items.join(by)`. A list among the items is its own text, joined by commas.
pub(super) fn write_items(out: &mut String, items: &[Value], by: &str, depth: usize) {
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            out.push_str(by);
        }
        match item {
            Value::Undefined | Value::Null => {}
            Value::String(s) => out.push_str(s),
            Value::Array(inner) if depth < DEEP => write_items(out, inner, ",", depth + 1),
            Value::Array(_) => {
                let mut comma = false;
                walk(item, items_of, &mut |step| {
                    if comma && !matches!(step, Step::Close(_)) {
                        out.push(',');
                    }
                    comma = !matches!(step, Step::Open(_));
                    if let Step::Leaf(v) = step {
                        write_items(out, std::slice::from_ref(v), "", 0);
                    }
                });
            }
            other => out.push_str(&other.to_js_string()),
        }
    }
}

/// Every item of a list that is no list itself, and those of the lists in it.
pub(crate) fn each_leaf(items: &[Value], each: &mut dyn FnMut(&Value)) {
    leaves(items, each, 0);
}

fn leaves(items: &[Value], each: &mut dyn FnMut(&Value), depth: usize) {
    for item in items {
        match item {
            Value::Array(inner) if depth < DEEP => leaves(inner, each, depth + 1),
            Value::Array(_) => walk(item, items_of, &mut |step| {
                if let Step::Leaf(v) = step {
                    each(v);
                }
            }),
            leaf => each(leaf),
        }
    }
}

/* ---------------------------------------------------------------- lists and objects */

/// Whether what `values` hold is dropped in a loop, and not by a call for each level. In wasm it always is: the calls
/// are on a stack of the engine there, which dropping fills long before the one [`stack::room`] sees.
#[inline]
fn in_a_loop<'a>(mut values: impl Iterator<Item = &'a Value>) -> bool {
    !stack::room() || (cfg!(target_arch = "wasm32") && values.any(|v| matches!(v, Value::Array(_) | Value::Object(_))))
}

/// Drops values with everything in them, in a loop.
#[cold]
fn drop_flat(mut values: Vec<Value>) {
    while let Some(value) = values.pop() {
        match value {
            Value::Array(items) => {
                if let Some(mut items) = Arc::into_inner(items) {
                    values.append(&mut items);
                }
            }
            Value::Object(fields) => {
                if let Some(mut fields) = Arc::into_inner(fields) {
                    values.extend(std::mem::take(&mut fields.0).into_iter().map(|(_, value)| value));
                }
            }
            _ => {}
        }
    }
}

/// The items of an array.
#[derive(Clone, Default)]
pub struct List(Vec<Value>);

impl Drop for List {
    #[inline]
    fn drop(&mut self) {
        if in_a_loop(self.0.iter()) {
            drop_flat(std::mem::take(&mut self.0));
        }
    }
}

impl From<Vec<Value>> for List {
    fn from(items: Vec<Value>) -> List {
        List(items)
    }
}

impl Deref for List {
    type Target = Vec<Value>;
    fn deref(&self) -> &Vec<Value> {
        &self.0
    }
}

impl DerefMut for List {
    fn deref_mut(&mut self) -> &mut Vec<Value> {
        &mut self.0
    }
}

impl fmt::Debug for List {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

/// The fields of an object, in the order they were added.
#[derive(Clone, Default)]
pub struct Object(Fields);

impl Drop for Object {
    #[inline]
    fn drop(&mut self) {
        if in_a_loop(self.0.values()) {
            drop_flat(std::mem::take(&mut self.0).into_iter().map(|(_, value)| value).collect());
        }
    }
}

impl Object {
    pub fn new() -> Object {
        Object::default()
    }
}

impl From<Fields> for Object {
    fn from(fields: Fields) -> Object {
        Object(fields)
    }
}

impl From<IndexMap<String, Value>> for Object {
    fn from(fields: IndexMap<String, Value>) -> Object {
        fields.into_iter().collect()
    }
}

impl<K: Into<Key>> FromIterator<(K, Value)> for Object {
    fn from_iter<I: IntoIterator<Item = (K, Value)>>(fields: I) -> Object {
        Object(fields.into_iter().collect())
    }
}

impl Deref for Object {
    type Target = Fields;
    fn deref(&self) -> &Fields {
        &self.0
    }
}

impl DerefMut for Object {
    fn deref_mut(&mut self) -> &mut Fields {
        &mut self.0
    }
}

impl fmt::Debug for Object {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `levels` lists or objects, one inside the other, around `inner`.
    fn nest(levels: usize, inner: Value, wrap: fn(Value) -> Value) -> Value {
        (0..levels).fold(inner, |v, _| wrap(v))
    }

    fn in_list(v: Value) -> Value {
        Value::array(vec![v, Value::from(1)])
    }

    fn in_object(v: Value) -> Value {
        Value::object([("next", v), ("n", Value::from(1)), ("none", Value::Undefined)])
    }

    /// On a stack that has no room for a frame for each level.
    fn on_a_small_stack(run: fn()) {
        std::thread::Builder::new().stack_size(256 * 1024).spawn(run).unwrap().join().unwrap();
    }

    const LEVELS: usize = 100_000;

    #[test]
    fn deep_values_are_written_and_dropped() {
        on_a_small_stack(|| {
            let list = nest(LEVELS, Value::Null, in_list);
            assert_eq!(list.to_json().unwrap(), format!("{}null{}", "[".repeat(LEVELS), ",1]".repeat(LEVELS)));
            assert_eq!(list.to_js_string(), ",1".repeat(LEVELS));
            assert_eq!(crate::html::esc(&list), "1".repeat(LEVELS));
            let object = nest(LEVELS, Value::array(Vec::new()), in_object);
            let json = format!("{}[]{}", "{\"next\":".repeat(LEVELS), ",\"n\":1}".repeat(LEVELS));
            assert_eq!(object.to_json().unwrap(), json);
            drop((list, object));
        });
    }

    #[test]
    fn a_deep_value_that_has_to_be_a_tree_of_another_kind_is_an_error() {
        on_a_small_stack(|| {
            let deep = nest(LEVELS, Value::Null, in_object);
            let error = "RangeError: The value is nested deeper than 100 levels";
            assert_eq!(deep.json_tree().unwrap_err().to_string(), error);
            assert!(serde_json::to_string(&deep).unwrap_err().to_string().contains("Maximum call stack size exceeded"));
            assert!(
                crate::serial::stringify(&deep).unwrap_err().to_string().contains("Maximum call stack size exceeded")
            );
            let fits = nest(100, Value::Null, in_object);
            assert_eq!(Value::from(fits.json_tree().unwrap()).to_json(), fits.to_json());
            assert!(nest(101, Value::Null, in_list).json_tree().is_err());
        });
    }

    #[test]
    fn a_tree_that_fits_the_stack_can_also_be_read_and_dropped() {
        on_a_small_stack(|| {
            for levels in (50..4000).step_by(50) {
                let v = nest(levels, Value::Null, in_object);
                let copy = Value::from_serde(&v);
                assert!(matches!(copy, Value::Undefined) || copy.to_json() == v.to_json(), "{levels}");
            }
        });
    }

    #[test]
    fn the_two_ways_of_writing_give_the_same() {
        let leaf = || {
            Value::array(vec![
                Value::Undefined,
                Value::Null,
                Value::array(Vec::new()),
                Value::object([("a \"b\"", Value::str("x\n")), ("2", Value::from(1.5)), ("1", Value::Undefined)]),
                Value::array(vec![Value::array(vec![Value::Null, Value::Null]), Value::from(true)]),
            ])
        };
        // Around the level where the way changes, so that each shape is written by both.
        for levels in [0, DEEP - 3, DEEP - 2, DEEP - 1, DEEP, DEEP + 1] {
            let v = nest(levels, leaf(), in_list);
            let mut json = String::new();
            write_json_of(&mut json, &v);
            assert_eq!(v.to_json().unwrap(), json, "{levels}");
            let inner = r#"[null,null,[],{"2":1.5,"a \"b\"":"x\n"},[[null,null],true]]"#;
            assert_eq!(json, format!("{}{inner}{}", "[".repeat(levels), ",1]".repeat(levels)));
            assert_eq!(v.to_js_string(), format!(",,,[object Object],,,true{}", ",1".repeat(levels)));
            assert_eq!(crate::html::esc(&v), format!("[object Object]{}", "1".repeat(levels)));
        }
    }

    #[test]
    fn a_value_that_something_else_holds_stays() {
        let shared = nest(DEEP * 3, Value::str("kept"), in_list);
        drop(nest(DEEP * 3, shared.clone(), in_object));
        assert_eq!(crate::html::esc(&shared), format!("kept{}", "1".repeat(DEEP * 3)));
    }
}
