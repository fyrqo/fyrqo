---
"fyrqo": minor
---

End all sessions of a person. `await ctx.session.regenerate({ owner: user.id })` at the sign-in says whose session it is. Then `ctx.session.destroy({ everywhere: true })` signs out on every device, `await ctx.session.regenerate({ others: 'end' })` keeps only this session after a new password, and `await endSessions(ctx, user.id)` works from an action, a webhook or a job. A request that is still running does not bring an ended session back. It works with sessions in the cookie, in `ctx.kv` and in a store of your own, on both runtimes, and needs a stored `data.kv`: with one in memory it is an error outside development. A session without an owner costs nothing more, and its cookie is the same.

Changes (Rust): `fyrqo::data::Named` can't be written as a literal any more.

**What to do:** in Rust, make it with `Named::default()` and set `kvs` and `dbs`. Nothing else changes for an app that names no owner.
