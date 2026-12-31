//! `Map` and `Set` of a function that keeps them to itself: `const seen = new Set(ids)`.

use super::{Value, iterable, strict_eq, thrown};
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::sync::Arc;

/// A `Map`, or a `Set`, which has keys alone. Its keys stay in the order they were added, as in JavaScript.
#[derive(Clone, Debug, Default)]
pub struct Keyed {
    /// What was taken out leaves a gap, so that the others keep their places.
    entries: Vec<Option<(Value, Value)>>,
    places: HashMap<Key, usize>,
}

/// A value as a key: equal as `===` has it, and `NaN` is itself. An object, a list and the like is only equal to itself.
#[derive(Clone, Debug)]
struct Key(Value);

impl PartialEq for Key {
    fn eq(&self, other: &Key) -> bool {
        match (&self.0, &other.0) {
            (Value::Number(a), Value::Number(b)) if a.is_nan() => b.is_nan(),
            (a, b) => strict_eq(a, b),
        }
    }
}
impl Eq for Key {}

impl Hash for Key {
    fn hash<H: Hasher>(&self, to: &mut H) {
        std::mem::discriminant(&self.0).hash(to);
        let address: *const () = match &self.0 {
            Value::Undefined | Value::Null => return,
            Value::Bool(b) => return b.hash(to),
            // Every `NaN` is one key, and `-0` is `0`.
            Value::Number(n) if n.is_nan() => return f64::NAN.to_bits().hash(to),
            Value::Number(n) => return (n + 0.0).to_bits().hash(to),
            Value::String(text) => return text.hash(to),
            Value::Html(text) => return text.hash(to),
            Value::Url(url) => return url.href().hash(to),
            // Told apart by `===` alone.
            Value::Promise(_) | Value::Function => return,
            Value::Array(of) => Arc::as_ptr(of).cast(),
            Value::Object(of) => Arc::as_ptr(of).cast(),
            Value::File(of) => Arc::as_ptr(of).cast(),
            Value::Response(of) => Arc::as_ptr(of).cast(),
            Value::Error(of) => Arc::as_ptr(of).cast(),
            Value::Children(of) => Arc::as_ptr(of).cast(),
        };
        address.hash(to);
    }
}

impl Keyed {
    /// `new Map(pairs)`.
    ///
    /// # Errors
    /// A `TypeError` when `pairs` can't be iterated, or gives something else than objects.
    pub fn map(pairs: &Value) -> crate::Result<Keyed> {
        let mut made = Keyed::default();
        if pairs.is_nullish() {
            return Ok(made);
        }
        for pair in iterable(pairs)?.items() {
            if pair.type_of() != "object" || matches!(pair, Value::Null) {
                return Err(thrown(
                    "TypeError",
                    format!("Iterator value {} is not an entry object", pair.to_js_string()),
                ));
            }
            made.set(pair.index(&Value::Number(0.0)), pair.index(&Value::Number(1.0)));
        }
        Ok(made)
    }

    /// `new Set(values)`.
    ///
    /// # Errors
    /// A `TypeError` when `values` can't be iterated.
    pub fn set_of(values: &Value) -> crate::Result<Keyed> {
        let mut made = Keyed::default();
        if !values.is_nullish() {
            for value in iterable(values)?.items() {
                made.add(value.clone());
            }
        }
        Ok(made)
    }

    fn place(&self, key: Value) -> Option<usize> {
        self.places.get(&Key(key)).copied()
    }

    /// `map.get(key)`.
    #[must_use]
    pub fn get(&self, key: Value) -> Value {
        let entry = self.place(key).and_then(|at| self.entries[at].as_ref());
        entry.map(|(_, value)| value.clone()).unwrap_or_default()
    }

    /// `map.has(key)`.
    #[must_use]
    pub fn has(&self, key: Value) -> Value {
        Value::Bool(self.place(key).is_some())
    }

    /// `map.set(key, value)`. A key that is there keeps its place.
    pub fn set(&mut self, key: Value, value: Value) {
        if let Some(entry) = self.place(key.clone()).and_then(|at| self.entries[at].as_mut()) {
            entry.1 = value;
            return;
        }
        let key = if let Value::Number(n) = key { Value::Number(n + 0.0) } else { key };
        self.places.insert(Key(key.clone()), self.entries.len());
        self.entries.push(Some((key, value)));
    }

    /// `map.get(key).push(item)`, for a `Map` whose lists nobody else has. `maybe`: `map.get(key)?.push(item)`.
    ///
    /// # Errors
    /// A `TypeError` for anything but a list, and without `maybe` for a key that is not there.
    pub fn grow(&mut self, key: Value, item: Value, maybe: bool) -> crate::Result<()> {
        let there = self.place(key).and_then(|at| self.entries[at].as_mut()).map(|(_, value)| value);
        match there {
            Some(list) if !maybe || !list.is_nullish() => super::changes::push(list, item)?,
            _ if maybe => {}
            _ => drop(Value::Undefined.read("push")?),
        }
        Ok(())
    }

    /// `set.add(value)`.
    pub fn add(&mut self, value: Value) {
        self.set(value, Value::Undefined);
    }

    /// `map.delete(key)`: whether it was there.
    pub fn delete(&mut self, key: Value) -> Value {
        let Some(at) = self.places.remove(&Key(key)) else { return Value::Bool(false) };
        self.entries[at] = None;
        // More gaps than entries: each removal has paid for one that moves now.
        if self.entries.len() > 2 * self.places.len() {
            self.entries.retain(Option::is_some);
            for (at, entry) in self.entries.iter().enumerate() {
                if let Some((key, _)) = entry {
                    self.places.insert(Key(key.clone()), at);
                }
            }
        }
        Value::Bool(true)
    }

    /// `map.clear()`.
    pub fn clear(&mut self) {
        *self = Keyed::default();
    }

    /// `map.size`.
    #[must_use]
    pub fn size(&self) -> Value {
        Value::from(self.places.len())
    }

    fn list(&self, of: impl Fn(&(Value, Value)) -> Value) -> Value {
        Value::array(self.entries.iter().flatten().map(of).collect())
    }

    /// `[...map.keys()]`, and `[...set]`.
    #[must_use]
    pub fn keys(&self) -> Value {
        self.list(|(key, _)| key.clone())
    }

    /// `[...map.values()]`.
    #[must_use]
    pub fn values(&self) -> Value {
        self.list(|(_, value)| value.clone())
    }

    /// `[...map]`: a list of `[key, value]`.
    #[must_use]
    pub fn entries(&self) -> Value {
        self.list(|(key, value)| Value::array(vec![key.clone(), value.clone()]))
    }

    /// `[...set.entries()]`: a list of `[value, value]`.
    #[must_use]
    pub fn doubles(&self) -> Value {
        self.list(|(key, _)| Value::array(vec![key.clone(), key.clone()]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(value: &Value) -> String {
        value.to_json().unwrap()
    }

    #[test]
    fn keys_are_equal_as_in_javascript() {
        let (list, other) = (Value::array(vec![]), Value::array(vec![]));
        let keys = [
            Value::Undefined,
            Value::Null,
            Value::Bool(false),
            Value::Number(0.0),
            Value::Number(f64::NAN),
            Value::str(""),
            Value::str("0"),
            Value::html("0"),
            list.clone(),
            other,
        ];
        let mut map = Keyed::default();
        for (i, key) in keys.iter().enumerate() {
            map.set(key.clone(), Value::from(i));
        }
        assert_eq!(map.size().to_number(), 10.0);
        for (i, key) in keys.iter().enumerate() {
            assert_eq!(map.get(key.clone()).to_number(), i as f64, "{key:?}");
        }
        assert!(map.has(Value::Number(-0.0)).truthy() && map.has(Value::Number(-f64::NAN)).truthy());
        assert!(!map.has(Value::array(vec![])).truthy() && !map.has(Value::Bool(true)).truthy());
        // `-0` is kept as `0`.
        let mut set = Keyed::default();
        set.add(Value::Number(-0.0));
        assert!(set.keys().items()[0].to_number().is_sign_positive());
    }

    #[test]
    fn a_key_keeps_its_place_until_it_is_taken_out() {
        let mut map = Keyed::default();
        for i in 0..6 {
            map.set(Value::from(i), Value::from(i * 10));
        }
        map.set(Value::from(1), Value::str("new"));
        assert!(map.delete(Value::from(0)).truthy() && !map.delete(Value::from(0)).truthy());
        map.set(Value::from(0), Value::Null);
        assert_eq!(text(&map.keys()), "[1,2,3,4,5,0]");
        assert_eq!(text(&map.values()), r#"["new",20,30,40,50,null]"#);
        for i in 1..5 {
            assert!(map.delete(Value::from(i)).truthy());
        }
        assert_eq!(text(&map.entries()), "[[5,50],[0,null]]");
        assert_eq!(map.get(Value::from(5)).to_number(), 50.0);
        map.clear();
        assert_eq!(text(&map.doubles()), "[]");
    }

    #[test]
    fn the_list_of_a_group_grows_where_it_is() {
        let mut map = Keyed::default();
        map.set(Value::str("a"), Value::array(vec![Value::from(1)]));
        map.set(Value::str("none"), Value::Null);
        let copy = map.get(Value::str("a"));
        for maybe in [false, true] {
            map.grow(Value::str("a"), Value::from(2), maybe).unwrap();
        }
        assert_eq!(text(&map.entries()), r#"[["a",[1,2,2]],["none",null]]"#);
        assert_eq!(text(&copy), "[1]");
        for key in ["b", "none"] {
            map.grow(Value::str(key), Value::from(2), true).unwrap();
            let wrong = map.grow(Value::str(key), Value::from(2), false).unwrap_err().to_string();
            assert!(wrong.contains("(reading 'push')"), "{wrong}");
        }
        assert_eq!(map.size().to_number(), 2.0);
    }

    #[test]
    fn what_one_is_made_of() {
        let set = Keyed::set_of(&Value::str("abca")).unwrap();
        assert_eq!(text(&set.keys()), r#"["a","b","c"]"#);
        assert_eq!(text(&set.doubles()), r#"[["a","a"],["b","b"],["c","c"]]"#);
        assert_eq!(Keyed::map(&Value::Null).unwrap().size().to_number(), 0.0);
        let pairs = Value::array(vec![Value::array(vec![Value::from(1)]), Value::array(vec![])]);
        assert_eq!(text(&Keyed::map(&pairs).unwrap().keys()), "[1,null]");
        for wrong in [Value::from(1), Value::str("ab"), Value::array(vec![Value::Null])] {
            assert!(Keyed::map(&wrong).unwrap_err().to_string().contains("not"), "{wrong:?}");
        }
        assert!(Keyed::set_of(&Value::from(1)).is_err());
    }

    #[test]
    fn a_queue_takes_as_long_as_what_goes_through_it() {
        let (mut queue, started) = (Keyed::default(), std::time::Instant::now());
        for i in 0..200_000 {
            queue.add(Value::from(i));
            if i >= 1000 {
                assert!(queue.delete(Value::from(i - 1000)).truthy());
            }
        }
        assert_eq!(queue.size().to_number(), 1000.0);
        assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    }
}
