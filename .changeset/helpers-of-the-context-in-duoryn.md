---
"fyrqo": minor
---

Changes (Languages): in Duoryn, your functions may take a part of the context: `bearer(ctx.request)`, `basketOf(ctx.cookies)`, `userOf(ctx.session)`. `ctx.request.headers` and `ctx.params` may stand in a variable and go to a function, and `Object.fromEntries(headers.entries())`, `new Map(other.entries())` and `new Set(other.values())` have a form. Such routes no longer wait for the JavaScript.
