---
'fyrqo': minor
---

Stores on the Rust runtime (RFC 0016): a `defineStore` module in portable TS compiles to Rust, with its signals,
computeds, getters, plain values and synchronous actions, and `useStore` works in components, loaders, actions,
endpoints and hooks there. The scopes are the TS runtime's: `request` per request, `session` kept in the session as
`fyrqo:<id>` (a session written by one runtime reads on the other), `app` per process behind a lock, `browser` fresh
per use. A page that uses a store renders the same HTML and hands the browser the same `fyrqo-state` bytes on both
runtimes. Async actions, `$queue`, `history`, resources and the other setup helpers, an `app` store saved by a
driver, and `provideStore` are compile errors that name them, for now. See
[State management](https://www.fyrqo.com/docs/state-management#stores-on-the-rust-runtime).
