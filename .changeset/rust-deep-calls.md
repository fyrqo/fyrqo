---
"fyrqo": patch
---

Changes (Rust): on the Rust runtime, a function that calls itself too deep is a `RangeError`, as in JavaScript: that request ends with a 500, or your `catch` gets the error, and the server goes on. There is room for about as many calls as in JavaScript, and in a Rust Worker for more than a thousand.

Changes (Rust): on the Rust runtime, a value you keep in the session, send to a job or pass to a `rust:` function may be nested 100 levels deep. A deeper one is a `RangeError`.

**What to do:** keep deeper data as text, `JSON.stringify(tree)`, or as a flat list whose items name their parent.

Changes (Rust): in Rust code, `Value::Array` and `Value::Object` hold a `fyrqo::js::List` and a `fyrqo::js::Object`. They read like the `Vec<Value>` and the `IndexMap<String, Value>` they were.

**What to do:** make them with `Value::array(…)`, `Value::object(…)` or `.into()`. A `match` that names every variant of `Value` needs arms for the new `Value::Error`, `Value::Url` and `Value::Children`. Where a value may be nested very deep, call `value.json_tree()`, which gives an error, instead of `to_json_value()`, which panics.

An `async` function that awaits itself and a component that renders itself compile to Rust now.
