---
'fyrqo': minor
---

`before` and `after` hooks around routes: in `src/hooks.ts`, a layout, a page or endpoint, or one method's `route()`.
A `before` adds `locals`, answers, or throws; an `after` changes or replaces the response. `background(hook)` and
`ctx.defer(task)` run work after the response, bounded and reported to `handleError`. Both runtimes. See
[Middleware](https://www.fyrqo.com/docs/middleware#before-and-after-hooks).
