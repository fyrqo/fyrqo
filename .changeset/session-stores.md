---
'fyrqo': minor
---

Sessions can live in a store of the app's own (RFC 0018). `SessionStore` (`get`, `set` with a TTL, `delete`, by the
session's id) is exported from `fyrqo/server` with `kvSessionStore(kv, prefix)` and `memorySessionStore()`, and a
handler made in code takes one as `app.session.store`; in Rust, `fyrqo::session::SessionStore` and
`KvSessionStore`, given to `App::builder().session_store(…)`. The cookie then carries only the encrypted id, and
`regenerate()` and `destroy()` delete the old id from the store. A store that fails now fails the request with a 500
on both runtimes: the Rust runtime used to log a failed write or delete and send the answer anyway, so a sign-out
could leave the session alive in `ctx.kv`. A store object in `fyrqo.config.ts` is refused, as it would reach the
built server as JSON and quietly put sessions in the cookie.
