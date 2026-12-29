---
"fyrqo": minor
---

Changes (State): a server in Duoryn reads sessions itself: `ctx.session.get()`, `has()`, `isNew`, `id` and `authAge()` in guards, hooks, loaders and endpoints. An app with `sessions()` had all of its routes answered by the JavaScript. What changes a session still is, and so is an app whose sessions have a `store`.
