//! What changes a list or an object where it is: `rows.push(row)`, `sums[kind] = 1`, `rows.sort(byPrice)`. The compiler
//! only writes these for one that nobody but its own variable has, so nobody else could see the change. Should something
//! else share it all the same, it gets a copy first.

use super::{Fault, List, Value, compare, index_of_key, kind, position, thrown};
use std::cmp::Ordering;
use std::sync::Arc;

/// What leads to a part: a name that is written in the code, or a value that is worked out.
#[derive(Clone, Copy)]
pub enum At<'a> {
    Name(&'static str),
    Key(&'a Value),
}

impl At<'_> {
    /// As a value, to read what is there.
    #[must_use]
    pub fn value(self) -> Value {
        match self {
            At::Name(name) => Value::str(name),
            At::Key(key) => key.clone(),
        }
    }

    fn name(self) -> String {
        match self {
            At::Name(name) => name.to_owned(),
            At::Key(key) => key.to_js_string(),
        }
    }
}

#[cold]
fn nothing_there(on: &Value, at: At<'_>) -> Fault {
    Fault::new("TypeError", format!("Cannot set properties of {} (setting '{}')", on.to_js_string(), at.name()))
}

#[cold]
fn fixed(on: &Value, name: &str) -> Fault {
    Fault::new("TypeError", format!("Cannot create property '{name}' on {} '{}'", on.type_of(), on.to_js_string()))
}

/// JavaScript tells a place without a value from one that holds `undefined`, and compiled code has no such places.
#[cold]
fn gaps() -> crate::Error {
    thrown("TypeError", "A list in compiled code has a value in every place: fill the places before this one first")
}

/// The items of the list `on`, for the method that the code names `call`.
///
/// # Errors
/// A `TypeError` for anything but a list.
fn items<'a>(on: &'a mut Value, call: &str) -> Result<&'a mut Vec<Value>, Fault> {
    if !matches!(on, Value::Array(_)) {
        on.on(kind::LIST, call)?;
    }
    match on {
        Value::Array(items) => Ok(&mut **Arc::make_mut(items)),
        _ => Err(Fault::new("TypeError", format!("{call} is not a function"))),
    }
}

/// The part of `on` at `at`, to change something in it.
///
/// # Errors
/// A `TypeError` where nothing is there.
pub fn part<'a>(on: &'a mut Value, at: At<'_>) -> Result<&'a mut Value, Fault> {
    if on.is_nullish() {
        return Err(nothing_there(on, at));
    }
    let name = at.name();
    let found = match on {
        Value::Array(items) => index_of_key(&name).and_then(|at| Arc::make_mut(items).get_mut(at)),
        Value::Object(fields) => Arc::make_mut(fields).get_mut(&name),
        _ => None,
    };
    found.ok_or_else(|| nothing_there(&Value::Undefined, At::Key(&Value::Undefined)))
}

/// `on[at] = value`, for a list also at its end.
///
/// # Errors
/// A `TypeError` for what has no parts and for a list that would get places without a value, a `RangeError` for a
/// length that no list has.
pub fn set(on: &mut Value, at: At<'_>, value: Value) -> crate::Result<()> {
    let name = at.name();
    match on {
        Value::Object(fields) => {
            // Another kind of object, not a field of this one.
            if name != "__proto__" {
                let fields = Arc::make_mut(fields);
                if let Some(there) = fields.get_mut(&name) {
                    *there = value;
                } else {
                    fields.set(name.into(), value);
                }
            }
        }
        Value::Array(items) => {
            let items = Arc::make_mut(items);
            if name == "length" {
                let length = value.to_number();
                #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
                if length < 0.0 || length.fract() != 0.0 || length > f64::from(u32::MAX) || length.is_nan() {
                    return Err(thrown("RangeError", "Invalid array length"));
                } else if length as usize > items.len() {
                    return Err(gaps());
                } else {
                    items.truncate(length as usize);
                }
            } else if let Some(at) = index_of_key(&name) {
                match at.cmp(&items.len()) {
                    Ordering::Less => items[at] = value,
                    Ordering::Equal => items.push(value),
                    Ordering::Greater => return Err(gaps()),
                }
            } else {
                return Err(thrown("TypeError", format!("A list has no field '{name}' in compiled code")));
            }
        }
        Value::Undefined | Value::Null => return Err(nothing_there(on, at).into()),
        _ => return Err(fixed(on, &name).into()),
    }
    Ok(())
}

/// `delete on[at]`
///
/// # Errors
/// A `TypeError` for `null` and `undefined`, and for an item of a list.
pub fn remove(on: &mut Value, at: At<'_>) -> crate::Result<()> {
    if on.is_nullish() {
        return Err(nothing_there(on, at).into());
    }
    let name = at.name();
    match on {
        Value::Object(fields) if fields.contains_key(&name) => {
            Arc::make_mut(fields).shift_remove(&name);
        }
        Value::Array(items) if index_of_key(&name).is_some_and(|at| at < items.len()) => return Err(gaps()),
        _ => {}
    }
    Ok(())
}

/// `list.push(item)`
///
/// # Errors
/// A `TypeError` for anything but a list.
pub fn push(on: &mut Value, item: Value) -> Result<(), Fault> {
    items(on, "push")?.push(item);
    Ok(())
}

/// `list.push(...more)`
///
/// # Errors
/// A `TypeError` for anything but a list.
pub fn push_all(on: &mut Value, more: &Value) -> Result<(), Fault> {
    items(on, "push")?.extend_from_slice(more.items());
    Ok(())
}

/// `list.unshift(...more)`
///
/// # Errors
/// A `TypeError` for anything but a list.
pub fn unshift(on: &mut Value, more: &Value) -> Result<(), Fault> {
    items(on, "unshift")?.splice(0..0, more.items().iter().cloned());
    Ok(())
}

/// `list.pop()`, whose item nobody takes.
///
/// # Errors
/// A `TypeError` for anything but a list.
pub fn pop(on: &mut Value) -> Result<(), Fault> {
    items(on, "pop")?.pop();
    Ok(())
}

/// `list.shift()`, whose item nobody takes.
///
/// # Errors
/// A `TypeError` for anything but a list.
pub fn shift(on: &mut Value) -> Result<(), Fault> {
    let items = items(on, "shift")?;
    if !items.is_empty() {
        items.remove(0);
    }
    Ok(())
}

/// `list.splice(from, skip, ...more)`, whose items nobody takes. Without `skip` all from there on go.
///
/// # Errors
/// A `TypeError` for anything but a list.
pub fn splice(on: &mut Value, from: &Value, skip: Option<&Value>, more: &Value) -> Result<(), Fault> {
    let items = items(on, "splice")?;
    let len = items.len();
    let at = from.to_number();
    #[allow(clippy::cast_precision_loss)]
    let from =
        if at < 0.0 { position(&Value::Number(len as f64 + at.trunc()), len, 0) } else { position(from, len, 0) };
    // `undefined` is 0 here, where leaving it out takes all.
    let skip = skip.map_or(len, |skip| position(skip, len, 0)).min(len - from);
    items.splice(from..from + skip, more.items().iter().cloned());
    Ok(())
}

/// How one key of a `sort` orders: see `targets/sort-way.ts`.
#[derive(Clone, Copy)]
pub struct Way {
    /// From high to low.
    pub descending: bool,
    /// By `<` and `>`, so that it may be a text, and not by the difference of two numbers.
    pub compared: bool,
}

/// The items of `list` that a `sort` compares, and how many are `undefined`: these stand at the end.
///
/// # Errors
/// A `TypeError` for anything but a list.
pub fn to_sort(list: &Value) -> Result<(Vec<Value>, usize), Fault> {
    let all = list.on(kind::LIST, "sort")?.items();
    let there: Vec<Value> = all.iter().filter(|item| !matches!(item, Value::Undefined)).cloned().collect();
    let missing = all.len() - there.len();
    Ok((there, missing))
}

/// The items with their keys in order, and `missing` places behind them. `turned`: those with the same keys come out the
/// other way round.
#[must_use]
pub fn sorted<const N: usize>(
    mut all: Vec<([Value; N], Value)>,
    ways: [Way; N],
    turned: bool,
    missing: usize,
) -> Value {
    if turned {
        all.reverse();
    }
    let order = |a: &([Value; N], Value), b: &([Value; N], Value)| {
        for ((way, a), b) in ways.iter().zip(&a.0).zip(&b.0) {
            let by = if way.compared { compare(a, b) } else { a.to_number().partial_cmp(&b.to_number()) };
            match by {
                None | Some(Ordering::Equal) => {}
                Some(by) => return if way.descending { by.reverse() } else { by },
            }
        }
        Ordering::Equal
    };
    let mut items: Vec<Value> = merged(all, &order).into_iter().map(|(_, item)| item).collect();
    items.resize(items.len() + missing, Value::Undefined);
    Value::Array(Arc::new(List::from(items)))
}

/// `list.sort()`: by the texts of the items, in units of UTF-16.
///
/// # Errors
/// A `TypeError` for anything but a list.
pub fn sorted_by_text(list: &Value) -> Result<Value, Fault> {
    let (items, missing) = to_sort(list)?;
    let all = items.into_iter().map(|item| ([Value::str(item.to_js_string())], item)).collect();
    Ok(sorted(all, [Way { descending: false, compared: true }], false, missing))
}

/// Puts `all` in order, those that are the same as they were. Values that JavaScript can't compare (`NaN`) make an order
/// that is none, for which the standard library may panic.
fn merged<T>(mut all: Vec<T>, order: &impl Fn(&T, &T) -> Ordering) -> Vec<T> {
    if all.len() < 2 || all.is_sorted_by(|a, b| order(a, b) != Ordering::Greater) {
        return all;
    }
    let right = merged(all.split_off(all.len() / 2), order);
    let left = merged(all, order);
    let mut out = Vec::with_capacity(left.len() + right.len());
    let (mut left, mut right) = (left.into_iter().peekable(), right.into_iter().peekable());
    while let (Some(a), Some(b)) = (left.peek(), right.peek()) {
        let next = if order(a, b) == Ordering::Greater { right.next() } else { left.next() };
        out.extend(next);
    }
    out.extend(left);
    out.extend(right);
    out
}

/// `list.reverse()`
///
/// # Errors
/// A `TypeError` for anything but a list.
pub fn reverse(on: &mut Value) -> Result<(), Fault> {
    items(on, "reverse")?.reverse();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(items: &[i32]) -> Value {
        Value::array(items.iter().map(|n| Value::from(*n)).collect())
    }

    fn json(v: &Value) -> String {
        v.to_json().unwrap_or_default()
    }

    #[test]
    fn a_change_is_only_seen_by_the_variable_that_has_the_list() {
        let mut a = list(&[1, 2]);
        let b = a.clone();
        push(&mut a, Value::from(3)).unwrap();
        set(&mut a, At::Key(&Value::from(3)), Value::from(6)).unwrap();
        assert_eq!((json(&a), json(&b)), ("[1,2,3,6]".into(), "[1,2]".into()));
    }

    #[test]
    fn items_are_taken_out_as_javascript_does() {
        for (from, skip, want) in
            [(1, Some(1), "[1,9,3]"), (-1, None, "[1,2,9]"), (7, Some(2), "[1,2,3,9]"), (-9, Some(0), "[9,1,2,3]")]
        {
            let mut a = list(&[1, 2, 3]);
            let skip = skip.map(Value::from);
            splice(&mut a, &Value::from(from), skip.as_ref(), &list(&[9])).unwrap();
            assert_eq!(json(&a), want);
        }
    }

    #[test]
    fn a_length_that_no_list_has_and_places_without_a_value_are_errors() {
        let mut a = list(&[1]);
        let long = Value::Number(4e9);
        assert!(set(&mut a, At::Key(&long), Value::Null).is_err());
        assert!(set(&mut a, At::Name("length"), long).is_err());
        assert!(set(&mut a, At::Name("length"), Value::Number(1.5)).is_err());
        assert!(set(&mut a, At::Name("length"), Value::from(2)).is_err());
        assert!(set(&mut a, At::Key(&Value::from(2)), Value::Null).is_err());
        assert!(remove(&mut a, At::Key(&Value::from(0))).is_err());
        assert_eq!(json(&a), "[1]");
        set(&mut a, At::Name("length"), Value::from(0)).unwrap();
        assert_eq!(json(&a), "[]");
    }

    #[test]
    fn what_has_no_parts_takes_none() {
        for mut on in [Value::Undefined, Value::Null, Value::str("a"), Value::from(1)] {
            assert!(set(&mut on, At::Name("a"), Value::Null).is_err());
            assert!(push(&mut on, Value::Null).is_err());
        }
        let mut o = Value::object([("a", Value::from(1))]);
        assert!(part(&mut o, At::Name("b")).is_err());
        set(&mut o, At::Name("__proto__"), list(&[1])).unwrap();
        remove(&mut o, At::Name("a")).unwrap();
        assert_eq!(json(&o), "{}");
    }

    #[test]
    fn an_order_that_is_none_still_gives_all_items() {
        let numbers: Vec<f64> =
            (0..500).map(|i| if i % 7 == 0 { f64::NAN } else { f64::from((i * 37) % 101) }).collect();
        let all = numbers.iter().map(|n| ([Value::Number(*n)], Value::Number(*n))).collect();
        let by = [Way { descending: false, compared: false }];
        assert_eq!(sorted(all, by, false, 2).items().len(), 502);
    }
}
