---
"fyrqo": minor
---

Changes (Languages): in Duoryn, the headers of an answer may change after it is made: `const res = json(rows)`, then `res.headers.set('x-total', total)`, `append()` and `delete()`. A function may do that for its callers, as in `return withCors(json(rows))`. `res.status` and `res.ok` have a form, and so has `Response.json(rows, { headers })` with a `new Headers()`. Such routes no longer wait for the JavaScript.
