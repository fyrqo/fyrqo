---
"fyrqo": patch
---

`fyrqo build --runtime duoryn` stopped at an app with `ctx.defer()` whose work sets a value of the request, such as `ctx.locals.done = true`. That route now stays JavaScript, as the build says, and the others compile.
