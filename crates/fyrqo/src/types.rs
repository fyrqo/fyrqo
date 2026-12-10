//! `fyrqo::Data`: the exact TypeScript type and JSON Schema of a Rust type's serde JSON form.
//!
//! `#[derive(fyrqo::Data)]` implements it from the item and its serde attributes (`rename`,
//! `rename_all`, `tag`, `content`, `untagged`, `skip`, `default`, `flatten`…), so a TS loader
//! that returns a `rust:` function's result gets the exact type. Field types must implement it
//! too: std types and containers do here, other types by deriving it. The CLI's fast scanner
//! (`fyrqo sync`) writes the same TS from the source; a shared fixture keeps the two equal.

use serde_json::{Value as Json, json};

/// A type whose JSON form has a TypeScript type and a JSON Schema (`#[derive(fyrqo::Data)]`).
pub trait Data {
    /// The type where it is used: a derived type's name (`Post`), else the type inline
    /// (`string`, `Tag[]`, `number | null`).
    fn ts_ref() -> String;
    /// The type's own definition: `{ slug: string; tags: Tag[] }` for a derived struct.
    fn ts() -> String {
        Self::ts_ref()
    }
    /// The JSON Schema of the JSON form (inline: derived types are expanded where used).
    fn schema() -> Json;
}

/// `A | B` inside `[]`: `(A | B)[]`.
#[doc(hidden)]
pub fn wrap(ts: String) -> String {
    if ts.contains(" | ") || ts.contains(" & ") { format!("({ts})") } else { ts }
}

/// An object key: bare when it is an identifier, else a JSON string.
#[doc(hidden)]
pub fn key(name: &str) -> String {
    let mut chars = name.chars();
    let ident = chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_' || c == '$')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$');
    if ident { name.to_string() } else { Json::String(name.to_string()).to_string() }
}

macro_rules! leaf {
    ($ts:literal, $schema:tt, $($t:ty),*) => {$(
        impl Data for $t {
            fn ts_ref() -> String {
                $ts.to_string()
            }
            fn schema() -> Json {
                json!($schema)
            }
        }
    )*};
}

leaf!("string", { "type": "string" }, String, str, char);
leaf!("boolean", { "type": "boolean" }, bool);
leaf!("number", { "type": "integer" }, i8, i16, i32, i64, i128, isize, u8, u16, u32, u64, u128, usize);
leaf!("number", { "type": "number" }, f32, f64);
leaf!("null", { "type": "null" }, ());
leaf!("unknown", {}, Json);

impl<T: Data + ?Sized> Data for &T {
    fn ts_ref() -> String {
        T::ts_ref()
    }
    fn schema() -> Json {
        T::schema()
    }
}

macro_rules! boxed {
    ($($p:ident)::+) => {
        impl<T: Data + ?Sized> Data for $($p)::+<T> {
            fn ts_ref() -> String {
                T::ts_ref()
            }
            fn schema() -> Json {
                T::schema()
            }
        }
    };
}
boxed!(Box);
boxed!(std::sync::Arc);
boxed!(std::rc::Rc);

impl<T: Data + ToOwned + ?Sized> Data for std::borrow::Cow<'_, T> {
    fn ts_ref() -> String {
        T::ts_ref()
    }
    fn schema() -> Json {
        T::schema()
    }
}

impl<T: Data> Data for Option<T> {
    fn ts_ref() -> String {
        format!("{} | null", T::ts_ref())
    }
    fn schema() -> Json {
        json!({ "anyOf": [T::schema(), { "type": "null" }] })
    }
}

macro_rules! list {
    ($($p:ident)::+ $(, $bound:path)?) => {
        impl<T: Data $(+ $bound)?> Data for $($p)::+<T> {
            fn ts_ref() -> String {
                format!("{}[]", wrap(T::ts_ref()))
            }
            fn schema() -> Json {
                json!({ "type": "array", "items": T::schema() })
            }
        }
    };
}
list!(Vec);
list!(std::collections::VecDeque);
list!(std::collections::HashSet);
list!(std::collections::BTreeSet);
list!(indexmap::IndexSet);

impl<T: Data> Data for [T] {
    fn ts_ref() -> String {
        format!("{}[]", wrap(T::ts_ref()))
    }
    fn schema() -> Json {
        json!({ "type": "array", "items": T::schema() })
    }
}

impl<T: Data, const N: usize> Data for [T; N] {
    fn ts_ref() -> String {
        format!("{}[]", wrap(T::ts_ref()))
    }
    fn schema() -> Json {
        json!({ "type": "array", "items": T::schema(), "minItems": N, "maxItems": N })
    }
}

macro_rules! map {
    ($($p:ident)::+) => {
        impl<K, V: Data, S> Data for $($p)::+<K, V, S> {
            fn ts_ref() -> String {
                format!("Record<string, {}>", V::ts_ref())
            }
            fn schema() -> Json {
                json!({ "type": "object", "additionalProperties": V::schema() })
            }
        }
    };
}
map!(std::collections::HashMap);
map!(indexmap::IndexMap);

impl<K, V: Data> Data for std::collections::BTreeMap<K, V> {
    fn ts_ref() -> String {
        format!("Record<string, {}>", V::ts_ref())
    }
    fn schema() -> Json {
        json!({ "type": "object", "additionalProperties": V::schema() })
    }
}

macro_rules! tuple {
    ($n:literal: $($t:ident),+) => {
        impl<$($t: Data),+> Data for ($($t,)+) {
            fn ts_ref() -> String {
                format!("[{}]", [$($t::ts_ref()),+].join(", "))
            }
            fn schema() -> Json {
                json!({ "type": "array", "prefixItems": [$($t::schema()),+], "minItems": $n, "maxItems": $n })
            }
        }
    };
}
tuple!(1: A);
tuple!(2: A, B);
tuple!(3: A, B, C);
tuple!(4: A, B, C, D);
tuple!(5: A, B, C, D, E);
tuple!(6: A, B, C, D, E, F);
