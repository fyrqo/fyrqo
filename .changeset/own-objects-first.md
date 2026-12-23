---
"fyrqo": patch
---

Your own Durable Object in a Rust Worker reaches the Worker's bindings through `fyrqo::Ctx::detached()`, and in the `#[fyrqo::export]` functions it calls, also when it is the first to run in its isolate. Until a request had come, there were no bindings and no variables.
