---
"fyrqo": minor
---

Signing in and out runs in the Duoryn program. `ctx.session.set()`, `delete()`, `regenerate()` and `destroy()` have a form in endpoints, page actions, loaders, `before` hooks and the functions that they call. The program also renews the cookie of a session that is in use, which the JavaScript did before. The cookies are the same on every runtime.
