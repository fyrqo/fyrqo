---
'fyrqo': minor
---

A Rust server keeps an object with up to 16 fields as a plain list, and the names that an app's code writes are no longer copied for each object. Reading the JSON of a request takes a quarter to a third less time (0.19 → 0.14 ms for 1,000 small records, 0.58 → 0.37 µs for an order with two items).

Changes (Rust): `fyrqo::js::Object` holds `fyrqo::js::Fields` in place of an `IndexMap<String, Value>`. `get`, `get_mut`, `insert`, `shift_remove`, `iter`, `keys`, `values`, `retain`, `extend` and `collect` work as before; the names it gives are a `Key`, which is read as a `&str`. An object is still made from an `IndexMap`.

**What to do:** in your own Rust code, use `key.to_string()` where a `String` was cloned from a name, `set_new` in place of `entry(…).or_insert(…)`, and `into_iter()` in place of `drain(..)`.
