---
"fyrqo": minor
---

Changes (Requests): `handle` in `src/hooks.ts` compiles to Duoryn. An app with it had all of its routes answered by the JavaScript. It may keep values from before `await resolve(ctx)` for the lines after it, answer itself, and change the headers of the answer.

Changes (Languages): hooks in a server in Duoryn may write `ctx.locals.name = value`, and its endpoints, pages and hooks may use `Date.now()` and `performance.now()`.

Changes (API): schemas with `pattern` and `format`, such as `s.string().email()`, are checked by a server in Duoryn itself. A build for Duoryn stopped at them, and at a schema for a file. A route whose pattern looks ahead or behind, or whose schema has a file, stays JavaScript.
