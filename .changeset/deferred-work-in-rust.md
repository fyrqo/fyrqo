---
"fyrqo": patch
---

Changes (Requests): on the Rust server, work given to `ctx.defer` counts towards `app.deferMaxTasks` only while it runs. Work that panicked was counted for good, and so was work over the limit whose visitor left. After a busy hour every answer could wait for its deferred work until the server was started again. Work over the limit also runs to its end now when the visitor leaves, as on the TypeScript runtime.
