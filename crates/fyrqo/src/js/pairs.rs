//! `URLSearchParams`: that of the request's address, and those that a function makes and keeps to itself.

use super::{Value, thrown};
use crate::url::{Url, query_pairs, search_params};

/// Names with values in the order of the address. A name can be there more than once.
#[derive(Clone, Debug, Default)]
pub struct Pairs(Vec<(String, String)>);

impl From<&Url> for Pairs {
    /// `ctx.url.searchParams`.
    fn from(url: &Url) -> Pairs {
        Pairs(url.pairs())
    }
}

impl Pairs {
    /// `url.searchParams` of a value.
    ///
    /// # Errors
    /// A `TypeError` when `url` is none.
    pub fn of(url: &Value) -> crate::Result<Pairs> {
        match url {
            Value::Url(url) => Ok(Pairs::from(&**url)),
            _ => Err(thrown("TypeError", "`searchParams` is read from a URL, and this value is none")),
        }
    }

    /// `new URLSearchParams(from)`: of a text, of pairs, or of the fields of an object.
    ///
    /// # Errors
    /// A `TypeError` when an item of a list is no pair.
    pub fn made(from: &Value) -> crate::Result<Pairs> {
        let text = |value: &Value| value.to_js_string();
        Ok(Pairs(match from {
            Value::Undefined => Vec::new(),
            Value::Array(list) => {
                let mut made = Vec::with_capacity(list.len());
                for pair in list.iter() {
                    match pair {
                        Value::Array(pair) if pair.len() == 2 => made.push((text(&pair[0]), text(&pair[1]))),
                        _ => return Err(thrown("TypeError", "Expected name-value pair to be an array of length 2")),
                    }
                }
                made
            }
            Value::Object(_) => from.entries().into_iter().map(|(name, value)| (name, text(&value))).collect(),
            _ => {
                let query = text(from);
                query_pairs(query.strip_prefix('?').unwrap_or(&query))
            }
        }))
    }

    /// `params.get(name)`: the first value, or `null`.
    #[must_use]
    pub fn get(&self, name: Value) -> Value {
        let name = name.to_js_string();
        self.0.iter().find(|(own, _)| *own == name).map_or(Value::Null, |(_, value)| Value::str(value.as_str()))
    }

    /// `params.getAll(name)`.
    #[must_use]
    pub fn get_all(&self, name: Value) -> Value {
        let name = name.to_js_string();
        let all = self.0.iter().filter(|(own, _)| *own == name);
        Value::array(all.map(|(_, value)| Value::str(value.as_str())).collect())
    }

    /// `params.has(name)`.
    #[must_use]
    pub fn has(&self, name: Value) -> Value {
        let name = name.to_js_string();
        Value::Bool(self.0.iter().any(|(own, _)| *own == name))
    }

    /// `params.set(name, value)`: in the place of the first one, and the only one of that name.
    pub fn set(&mut self, name: Value, value: Value) {
        let (name, value) = (name.to_js_string(), value.to_js_string());
        let Some(at) = self.0.iter().position(|(own, _)| *own == name) else {
            return self.0.push((name, value));
        };
        let mut place = 0;
        self.0.retain(|(own, _)| {
            place += 1;
            place <= at + 1 || *own != name
        });
        self.0[at].1 = value;
    }

    /// `params.append(name, value)`.
    pub fn append(&mut self, name: Value, value: Value) {
        self.0.push((name.to_js_string(), value.to_js_string()));
    }

    /// `params.delete(name)`.
    pub fn delete(&mut self, name: Value) {
        let name = name.to_js_string();
        self.0.retain(|(own, _)| *own != name);
    }

    /// `params.size`.
    #[must_use]
    pub fn size(&self) -> Value {
        Value::from(self.0.len())
    }

    /// `params.toString()`.
    #[must_use]
    pub fn text(&self) -> Value {
        Value::str(search_params(&self.0))
    }

    /// `[...params.keys()]`.
    #[must_use]
    pub fn keys(&self) -> Value {
        Value::array(self.0.iter().map(|(name, _)| Value::str(name.as_str())).collect())
    }

    /// `[...params.values()]`.
    #[must_use]
    pub fn values(&self) -> Value {
        Value::array(self.0.iter().map(|(_, value)| Value::str(value.as_str())).collect())
    }

    /// `[...params]`: a list of `[name, value]`.
    #[must_use]
    pub fn entries(&self) -> Value {
        let pair = |(name, value): &(String, String)| {
            Value::array(vec![Value::str(name.as_str()), Value::str(value.as_str())])
        };
        Value::array(self.0.iter().map(pair).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(query: &str) -> Pairs {
        Pairs::made(&Value::str(query)).unwrap()
    }

    #[test]
    fn a_name_can_be_there_more_than_once() {
        let mut all = pairs("?a=1&b=2&a=3&%C3%A9=x+y");
        assert_eq!(all.get_all(Value::str("a")).to_json().unwrap(), r#"["1","3"]"#);
        assert_eq!(all.get(Value::str("é")).to_js_string(), "x y");
        assert!(matches!(all.get(Value::str("none")), Value::Null));
        all.set(Value::str("a"), Value::from(4));
        assert_eq!(all.text().to_js_string(), "a=4&b=2&%C3%A9=x+y");
        all.set(Value::str("c"), Value::str("5"));
        all.append(Value::str("b"), Value::Null);
        assert_eq!(all.entries().to_json().unwrap(), r#"[["a","4"],["b","2"],["é","x y"],["c","5"],["b","null"]]"#);
        all.delete(Value::str("b"));
        assert_eq!(all.keys().to_json().unwrap(), r#"["a","é","c"]"#);
        assert_eq!(all.values().to_json().unwrap(), r#"["4","x y","5"]"#);
        assert_eq!(all.size().to_number(), 3.0);
        assert!(all.has(Value::str("c")).truthy() && !all.has(Value::str("b")).truthy());
    }

    #[test]
    fn what_one_is_made_of() {
        assert_eq!(pairs("").size().to_number(), 0.0);
        assert_eq!(Pairs::made(&Value::Undefined).unwrap().size().to_number(), 0.0);
        let list = Value::array(vec![
            Value::array(vec![Value::str("a"), Value::from(1)]),
            Value::array(vec![Value::Null, Value::str("c")]),
        ]);
        assert_eq!(Pairs::made(&list).unwrap().text().to_js_string(), "a=1&null=c");
        for wrong in [Value::from(1), Value::str("ab"), Value::array(vec![])] {
            let wrong = Value::array(vec![wrong]);
            assert!(Pairs::made(&wrong).is_err(), "{wrong:?}");
        }
        assert!(Pairs::of(&Value::str("/?a=1")).is_err());
    }
}
