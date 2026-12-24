---
"fyrqo": patch
---

Changes (Data): `ctx.kv.set("started", undefined)` fails with an error that names the key, on both runtimes: `ctx.kv.set("started"): the value is not JSON-serializable`.
