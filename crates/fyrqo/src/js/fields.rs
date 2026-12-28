//! The fields of an object, in the order they were added. Nearly all objects have a few: a list that is searched from its
//! start takes less time and memory there than a table by hash, which only an object with many fields gets. An object
//! that is written out in the code has its values alone, as long as no field is added: all that it makes share the names.

use super::{Str, Value};
use indexmap::IndexMap;
use smallvec::SmallVec;
use std::borrow::Borrow;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::ops::Deref;

/// From this number of fields on a table by hash finds one sooner. It also bounds what a posted object with very many
/// fields costs.
const MANY: usize = 16;

/// So many values of an object that is written out are kept in it, without memory of their own. It is then no larger
/// than one of another kind with its list.
const WITHIN: usize = 4;

/// The name of a field: one that is written in the code, or a short one, needs no memory.
#[derive(Clone)]
pub struct Key(Str);

impl Key {
    /// A name that is written in the code.
    #[must_use]
    pub const fn fixed(name: &'static str) -> Key {
        Key(Str::fixed(name))
    }
    #[inline]
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl Deref for Key {
    type Target = str;
    fn deref(&self) -> &str {
        self.as_str()
    }
}
impl Borrow<str> for Key {
    fn borrow(&self) -> &str {
        self.as_str()
    }
}
impl AsRef<str> for Key {
    fn as_ref(&self) -> &str {
        self.as_str()
    }
}
impl PartialEq for Key {
    fn eq(&self, other: &Key) -> bool {
        self.as_str() == other.as_str()
    }
}
impl Eq for Key {}
impl PartialEq<str> for Key {
    fn eq(&self, other: &str) -> bool {
        self.as_str() == other
    }
}
impl PartialEq<&str> for Key {
    fn eq(&self, other: &&str) -> bool {
        self.as_str() == *other
    }
}
impl PartialOrd for Key {
    fn partial_cmp(&self, other: &Key) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Key {
    fn cmp(&self, other: &Key) -> std::cmp::Ordering {
        self.as_str().cmp(other.as_str())
    }
}
/// As a `str` has it, which `Borrow` asks for.
impl Hash for Key {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.as_str().hash(state);
    }
}
impl fmt::Display for Key {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}
impl fmt::Debug for Key {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.as_str().fmt(f)
    }
}
impl<T: Into<Str>> From<T> for Key {
    #[inline]
    fn from(name: T) -> Key {
        Key(name.into())
    }
}
impl From<Key> for String {
    fn from(key: Key) -> String {
        key.0.to_string()
    }
}

/// The fields of an object, each name once.
#[derive(Clone)]
pub enum Fields {
    /// Of an object that is written out: a value for each of the names.
    Written(&'static [Key], SmallVec<[Value; WITHIN]>),
    Few(Vec<(Key, Value)>),
    Many(IndexMap<Key, Value>),
}

impl Default for Fields {
    fn default() -> Fields {
        Fields::Few(Vec::new())
    }
}

/// Goes over the fields of any kind.
#[derive(Clone)]
pub enum Iter<'a> {
    Written(std::iter::Zip<std::slice::Iter<'a, Key>, std::slice::Iter<'a, Value>>),
    Few(std::slice::Iter<'a, (Key, Value)>),
    Many(indexmap::map::Iter<'a, Key, Value>),
}

impl<'a> Iterator for Iter<'a> {
    type Item = (&'a Key, &'a Value);
    #[inline]
    fn next(&mut self) -> Option<Self::Item> {
        match self {
            Iter::Written(fields) => fields.next(),
            Iter::Few(fields) => fields.next().map(|(key, value)| (key, value)),
            Iter::Many(fields) => fields.next(),
        }
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        match self {
            Iter::Written(fields) => fields.size_hint(),
            Iter::Few(fields) => fields.size_hint(),
            Iter::Many(fields) => fields.size_hint(),
        }
    }
}
impl ExactSizeIterator for Iter<'_> {}
impl DoubleEndedIterator for Iter<'_> {
    fn next_back(&mut self) -> Option<Self::Item> {
        match self {
            Iter::Written(fields) => fields.next_back(),
            Iter::Few(fields) => fields.next_back().map(|(key, value)| (key, value)),
            Iter::Many(fields) => fields.next_back(),
        }
    }
}

impl Fields {
    /// The fields of an object that is written out. Each name is there once.
    #[inline]
    #[must_use]
    pub fn written<const N: usize>(names: &'static [Key; N], values: [Value; N]) -> Fields {
        Fields::Written(names, SmallVec::from_iter(values))
    }

    /// The same fields with room for others.
    fn open(&mut self) -> &mut Fields {
        if let Fields::Written(..) = self {
            *self = std::mem::take(self).into_iter().collect();
        }
        self
    }

    #[must_use]
    pub fn with_capacity(size: usize) -> Fields {
        if size > MANY { Fields::Many(IndexMap::with_capacity(size)) } else { Fields::Few(Vec::with_capacity(size)) }
    }

    #[must_use]
    pub fn len(&self) -> usize {
        match self {
            Fields::Written(names, _) => names.len(),
            Fields::Few(fields) => fields.len(),
            Fields::Many(fields) => fields.len(),
        }
    }
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    #[inline]
    #[must_use]
    pub fn get(&self, name: &str) -> Option<&Value> {
        match self {
            Fields::Written(names, values) => {
                names.iter().zip(values).find(|(key, _)| key.as_str() == name).map(|(_, value)| value)
            }
            Fields::Few(fields) => fields.iter().find(|(key, _)| key.as_str() == name).map(|(_, value)| value),
            Fields::Many(fields) => fields.get(name),
        }
    }
    pub fn get_mut(&mut self, name: &str) -> Option<&mut Value> {
        match self {
            Fields::Written(names, values) => {
                names.iter().zip(values).find(|(key, _)| key.as_str() == name).map(|(_, value)| value)
            }
            Fields::Few(fields) => fields.iter_mut().find(|(key, _)| key.as_str() == name).map(|(_, value)| value),
            Fields::Many(fields) => fields.get_mut(name),
        }
    }
    #[must_use]
    pub fn contains_key(&self, name: &str) -> bool {
        self.get(name).is_some()
    }
    /// The field at a place.
    #[must_use]
    pub fn get_index(&self, at: usize) -> Option<(&Key, &Value)> {
        match self {
            Fields::Written(names, values) => names.get(at).zip(values.get(at)),
            Fields::Few(fields) => fields.get(at).map(|(key, value)| (key, value)),
            Fields::Many(fields) => fields.get_index(at),
        }
    }

    /// Sets a field: a new one is the last, one that is there keeps its place. Gives the value it had.
    pub fn insert(&mut self, name: String, value: Value) -> Option<Value> {
        self.set(name.into(), value)
    }

    /// The same with a name that may be one of the code.
    pub fn set(&mut self, name: Key, value: Value) -> Option<Value> {
        match self {
            Fields::Written(..) => {
                if let Some(there) = self.get_mut(&name) {
                    return Some(std::mem::replace(there, value));
                }
                self.open().set(name, value)
            }
            Fields::Few(fields) => {
                if let Some((_, there)) = fields.iter_mut().find(|(key, _)| key.as_str() == name.as_str()) {
                    return Some(std::mem::replace(there, value));
                }
                if fields.len() < MANY {
                    fields.push((name, value));
                } else {
                    let mut many: IndexMap<Key, Value> = std::mem::take(fields).into_iter().collect();
                    many.insert(name, value);
                    *self = Fields::Many(many);
                }
                None
            }
            Fields::Many(fields) => fields.insert(name, value),
        }
    }

    /// Sets a field that is not there yet.
    pub fn set_new(&mut self, name: Key, value: Value) {
        if !self.contains_key(&name) {
            self.set(name, value);
        }
    }

    /// Room for so many fields more.
    pub fn reserve(&mut self, more: usize) {
        match self {
            Fields::Written(..) => {}
            Fields::Few(fields) if fields.is_empty() => *self = Fields::with_capacity(more),
            // It may become a table with the next ones.
            Fields::Few(fields) => fields.reserve(more.min(MANY)),
            Fields::Many(fields) => fields.reserve(more),
        }
    }

    /// Takes a field out. Those after it move up.
    pub fn shift_remove(&mut self, name: &str) -> Option<Value> {
        match self {
            Fields::Written(..) => self.contains_key(name).then(|| self.open().shift_remove(name)).flatten(),
            Fields::Few(fields) => {
                let at = fields.iter().position(|(key, _)| key.as_str() == name)?;
                Some(fields.remove(at).1)
            }
            Fields::Many(fields) => fields.shift_remove(name),
        }
    }

    #[must_use]
    pub fn iter(&self) -> Iter<'_> {
        match self {
            Fields::Written(names, values) => Iter::Written(names.iter().zip(values)),
            Fields::Few(fields) => Iter::Few(fields.iter()),
            Fields::Many(fields) => Iter::Many(fields.iter()),
        }
    }
    pub fn keys(&self) -> impl DoubleEndedIterator<Item = &Key> + ExactSizeIterator + Clone {
        self.iter().map(|(key, _)| key)
    }
    pub fn values(&self) -> impl DoubleEndedIterator<Item = &Value> + ExactSizeIterator + Clone {
        self.iter().map(|(_, value)| value)
    }
    /// Each value, to change it.
    pub fn each_value(&mut self, mut each: impl FnMut(&mut Value)) {
        match self {
            Fields::Written(_, values) => values.iter_mut().for_each(each),
            Fields::Few(fields) => fields.iter_mut().for_each(|(_, value)| each(value)),
            Fields::Many(fields) => fields.values_mut().for_each(each),
        }
    }
    /// Keeps the fields that `keep` wants.
    pub fn retain(&mut self, mut keep: impl FnMut(&Key, &mut Value) -> bool) {
        match self.open() {
            Fields::Written(..) => {}
            Fields::Few(fields) => fields.retain_mut(|(key, value)| keep(key, value)),
            Fields::Many(fields) => fields.retain(keep),
        }
    }
    pub fn clear(&mut self) {
        *self = Fields::default();
    }
}

/// The last one of a name counts, at the place of the first.
impl From<Vec<(Key, Value)>> for Fields {
    fn from(fields: Vec<(Key, Value)>) -> Fields {
        let twice = |(at, (key, _)): (usize, &(Key, Value))| fields[..at].iter().any(|(before, _)| before == key);
        if fields.len() > MANY || fields.iter().enumerate().any(twice) {
            return fields.into_iter().collect();
        }
        Fields::Few(fields)
    }
}

impl<K: Into<Key>> Extend<(K, Value)> for Fields {
    fn extend<I: IntoIterator<Item = (K, Value)>>(&mut self, fields: I) {
        for (name, value) in fields {
            self.set(name.into(), value);
        }
    }
}

impl<K: Into<Key>> FromIterator<(K, Value)> for Fields {
    fn from_iter<I: IntoIterator<Item = (K, Value)>>(fields: I) -> Fields {
        let fields = fields.into_iter();
        let mut all = Fields::with_capacity(fields.size_hint().0);
        all.extend(fields);
        all
    }
}

impl<'a> IntoIterator for &'a Fields {
    type Item = (&'a Key, &'a Value);
    type IntoIter = Iter<'a>;
    fn into_iter(self) -> Iter<'a> {
        self.iter()
    }
}

/// Goes over the fields of any kind, and gives them away.
pub enum IntoIter {
    Written(std::iter::Zip<std::slice::Iter<'static, Key>, smallvec::IntoIter<[Value; WITHIN]>>),
    Few(std::vec::IntoIter<(Key, Value)>),
    Many(indexmap::map::IntoIter<Key, Value>),
}

impl Iterator for IntoIter {
    type Item = (Key, Value);
    fn next(&mut self) -> Option<(Key, Value)> {
        match self {
            IntoIter::Written(fields) => fields.next().map(|(key, value)| (key.clone(), value)),
            IntoIter::Few(fields) => fields.next(),
            IntoIter::Many(fields) => fields.next(),
        }
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        match self {
            IntoIter::Written(fields) => fields.size_hint(),
            IntoIter::Few(fields) => fields.size_hint(),
            IntoIter::Many(fields) => fields.size_hint(),
        }
    }
}

impl IntoIterator for Fields {
    type Item = (Key, Value);
    type IntoIter = IntoIter;
    fn into_iter(self) -> IntoIter {
        match self {
            Fields::Written(names, values) => IntoIter::Written(names.iter().zip(values)),
            Fields::Few(fields) => IntoIter::Few(fields.into_iter()),
            Fields::Many(fields) => IntoIter::Many(fields.into_iter()),
        }
    }
}

impl fmt::Debug for Fields {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_map().entries(self.iter()).finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(fields: &Fields) -> Vec<(String, f64)> {
        fields.iter().map(|(key, value)| (key.to_string(), value.to_number())).collect()
    }

    fn n(value: Option<&Value>) -> Option<f64> {
        value.map(Value::to_number)
    }

    /// Both kinds do what the map does that has always been under an object, before and after the change from one to the
    /// other.
    #[test]
    fn fields_are_kept_as_in_a_map_that_keeps_the_order() {
        let mut seed = 7_u32;
        let mut random = move |most: u32| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) % most
        };
        for names in [3, 15, 16, 17, 40] {
            let (mut fields, mut map) = (Fields::default(), IndexMap::<String, Value>::new());
            for step in 0..600 {
                let name = format!("n{}", random(names));
                let value = Value::from(step);
                match random(7) {
                    0..4 => {
                        let before = (fields.insert(name.clone(), value.clone()), map.insert(name, value));
                        assert_eq!(n(before.0.as_ref()), n(before.1.as_ref()));
                    }
                    4 => {
                        let gone = (fields.shift_remove(&name), map.shift_remove(&name));
                        assert_eq!(n(gone.0.as_ref()), n(gone.1.as_ref()));
                    }
                    5 => {
                        fields.set_new(name.as_str().into(), value.clone());
                        map.entry(name).or_insert(value);
                    }
                    _ => {
                        fields.extend([(name.clone(), value.clone()), (name.clone(), Value::from(-1))]);
                        map.extend([(name.clone(), value), (name, Value::from(-1))]);
                    }
                }
                let name = format!("n{}", random(names));
                assert_eq!(n(fields.get(&name)), n(map.get(&name)));
                assert_eq!(fields.contains_key(&name), map.contains_key(&name));
                assert_eq!((fields.len(), fields.is_empty()), (map.len(), map.is_empty()));
                let there: Vec<_> = map.iter().map(|(key, value)| (key.clone(), value.to_number())).collect();
                assert_eq!(of(&fields), there);
                let at = random(names) as usize;
                assert_eq!(
                    fields.get_index(at).map(|(key, _)| key.as_str()),
                    map.get_index(at).map(|(key, _)| key.as_str())
                );
                assert_eq!(fields.keys().next_back().map(Key::as_str), map.keys().next_back().map(String::as_str));
            }
            assert_eq!(
                fields.clone().into_iter().map(|(key, _)| String::from(key)).collect::<Vec<_>>(),
                map.keys().cloned().collect::<Vec<_>>()
            );
            fields.retain(|key, _| key.ends_with('1'));
            map.retain(|key, _| key.ends_with('1'));
            assert_eq!(fields.len(), map.len());
        }
    }

    #[test]
    fn an_object_that_is_written_out_is_changed_as_any_other() {
        static NAMES: [Key; 5] =
            [Key::fixed("a"), Key::fixed("b"), Key::fixed("c"), Key::fixed("d"), Key::fixed("e")];
        let made = || Fields::written(&NAMES, [1, 2, 3, 4, 5].map(Value::from));
        let other = || (1..6).zip(&NAMES).map(|(n, key)| (key.clone(), Value::from(n))).collect::<Fields>();
        let changes: [fn(&mut Fields) -> Option<f64>; 9] = [
            |_| None,
            |f| n(f.set(Key::fixed("b"), 9.into()).as_ref()),
            |f| n(f.insert("z".into(), 9.into()).as_ref()),
            |f| n(f.shift_remove("b").as_ref()),
            |f| n(f.shift_remove("z").as_ref()),
            |f| {
                f.retain(|key, _| key.as_str() > "b");
                n(f.get("c"))
            },
            |f| {
                f.each_value(|v| *v = Value::from(v.to_number() + 1.0));
                n(f.get_mut("e").as_deref())
            },
            |f| {
                f.reserve(3);
                f.set_new("a".into(), 7.into());
                f.extend([("y", Value::from(8))]);
                n(f.get_index(4).map(|(_, value)| value))
            },
            |f| {
                f.clear();
                None
            },
        ];
        for change in changes {
            let (mut one, mut two) = (made(), other());
            assert_eq!(change(&mut one), change(&mut two));
            assert_eq!((of(&one), one.len()), (of(&two), two.len()));
            let given = |fields: Fields| fields.into_iter().map(|(key, v)| (key, v.to_number())).collect::<Vec<_>>();
            assert_eq!(given(one.clone()), given(two));
            assert_eq!(one.iter().next_back().map(|(key, _)| key.clone()), one.keys().last().cloned());
        }
        assert!(matches!(made(), Fields::Written(..)));
    }

    #[test]
    fn the_last_field_of_a_name_counts_at_the_place_of_the_first() {
        let twice = [("a", 1), ("b", 2), ("a", 3)];
        let fields = Fields::from(twice.iter().map(|(key, n)| (Key::fixed(key), Value::from(*n))).collect::<Vec<_>>());
        assert_eq!(of(&fields), [("a".to_string(), 3.0), ("b".to_string(), 2.0)]);
        let many: Vec<_> = (0..40).map(|n| (Key::from(format!("n{}", n % 30)), Value::from(n))).collect();
        let fields = Fields::from(many);
        assert_eq!((fields.len(), n(fields.get("n0")), n(fields.get("n29"))), (30, Some(30.0), Some(29.0)));
        assert!(matches!(fields, Fields::Many(_)));
    }

    #[test]
    fn an_object_with_few_values_takes_one_piece_of_memory() {
        assert!(size_of::<Fields>() <= 128, "{}", size_of::<Fields>());
    }

    #[test]
    fn a_name_of_the_code_is_the_same_as_one_that_was_read() {
        let mut all: IndexMap<Key, u8> = IndexMap::new();
        all.insert(Key::fixed("a"), 1);
        all.insert(Key::from("a".to_string()), 2);
        assert_eq!((all.len(), all.get("a")), (1, Some(&2)));
        let read = Key::from("b");
        assert!(Key::fixed("a") < read);
    }
}
