---
"fyrqo": patch
---

A handler of `route()` without `async` may return answers of several shapes, such as `ok ? json({ id }) : json('none', { status: 404 })`. TypeScript accepted that only from an `async` handler.
