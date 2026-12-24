---
"fyrqo": patch
---

Changes (Rust): on the Rust server a text that `slice` or `trim` cuts from a longer one shares its memory. A function that calls itself with `text.slice(1)` kept a copy of the text for each call.

Changes (Rust): in `fyrqo::Value`, `String` and `Html` hold a `fyrqo::js::Str`, which reads as a `str`, in place of an `Arc<str>`.

**What to do:** nothing in most crates, as `Value::str(…)` and `value.as_str()` are the same. Where your own Rust code takes the `Arc<str>` out of a `Value`, write `Arc::from(&**text)`.
