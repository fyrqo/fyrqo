---
"fyrqo": minor
---

Rust builds: an endpoint's method, a loader or an action that can't be compiled stays JavaScript as a whole, in Bun beside the server. So a route may give `ctx.request` to a package (`auth.handler(ctx.request)`), answer with a package's `Response`, use `for await`, or keep a package's object. Before, the build stopped there. Hooks, guards, limits, error pages and the page's HTML are still Rust. `ctx.kv`, `ctx.db`, the session, jobs and channels are asked of the Rust server, so nothing is kept twice. The guide lists what still stops the build.

New in Rust: `Body::sized(size, stream)` is a stream whose length is known.

Changes (Rust): the build goes on for an endpoint's method, a loader or an action that it can't compile, where it stopped before: they stay JavaScript, and Bun runs beside the server. The build lists each one with its line and reason. With `backend: { javascript: 'refuse' }` the build stops as before.

Changes (Rust): the chunks in `Body::Stream` have a type of their own, `Chunks`, which knows the length of the body.

**What to do:** Rust code that makes one as `Body::Stream(Box::pin(stream))` writes `Body::stream(stream)`.
