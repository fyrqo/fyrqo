---
"fyrqo": patch
---

Changes (Data): `ctx.kv.set("started", undefined)` fails with an error that names the key, on both runtimes: `ctx.kv.set("started"): the value is not JSON-serializable`.

**What to do:** if a key-value driver of yours in Rust calls `fyrqo::data::encode(value)`, give it the key too: `fyrqo::data::encode(key, value)`.
