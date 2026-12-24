---
"fyrqo": patch
---

Changes (Rust): a Rust build stops at a call of an `async` function that nothing waits for, such as `notify()` on a line of its own, and names the line. JavaScript goes on without such a call. The Rust server waited for it before it answered, and an error in it became the visitor's 500. `return load()` in a `try` stops too, as its `catch` would not hear of the error. The guide lists [what counts as waiting](/docs/rust-backend#portable-ts).

Changes (Pages): `<Await value={load()} error={…}>` shows its `error` part on the Rust server when `load()` fails. The whole page was a 500.

**What to do:** if a Rust build names such a line, write `await notify()`, or `ctx.defer(notify())` for work that goes on after the answer.
