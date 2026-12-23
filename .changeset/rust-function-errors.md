---
"fyrqo": patch
---

On the Rust server an `Err` of a Rust function is an unexpected error, as it is on the TypeScript server. The visitor gets a 500 that says "Something went wrong", and the text goes to the log and to `handleError`. Until now the Rust server sent the text to the visitor, and told neither the log nor the hook. This is so for `#[fyrqo::api]` endpoints and for `#[fyrqo::export]` functions that a loader, an action, an endpoint or a channel calls.

Changes (Rust): on the Rust server `Err("No such item".into())` no longer reaches the visitor, and `e.status` of such an error is `undefined` in a `catch`, where it was 500.

**What to do:** for something the visitor should hear, return it as a value (`Ok(None)`) and answer with `throw error(404, 'No such item')` in the `+server.ts` or the loader. [Errors of a Rust function](https://www.fyrqo.com/docs/rust-backend#errors-of-a-rust-function) shows it.
