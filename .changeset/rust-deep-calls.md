---
"fyrqo": patch
---

A function that calls itself too deep is a `RangeError` in the Rust build, as in JavaScript: that request ends with a 500, or your `catch` gets the error, and the server goes on. The threads of the server have 8 MiB of stack, so a function goes about as deep as in JavaScript. A Worker has room for more than a thousand calls. Data may be nested as deep as you build it. A value you keep in the session, send to a job or pass to a `rust:` function may be nested 100 levels deep; a deeper one is a `RangeError`.

In Rust code, `Value::Array` and `Value::Object` hold a `fyrqo::js::List` and a `fyrqo::js::Object`. They read like the `Vec<Value>` and the `IndexMap<String, Value>` they were. Make them with `Value::array(…)`, `Value::object(…)` or `.into()`. `value.json_tree()` is `to_json_value()` with an error for a value nested too deep, where `to_json_value()` panics.
