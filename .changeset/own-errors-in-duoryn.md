---
"fyrqo": minor
---

Changes (Languages): in Duoryn, an app may throw errors of its own classes and tell them apart: `class NotFound extends AppError`, `throw new NotFound(id)`, `if (e instanceof AppError) return error(e.status, e.message)`, and `e instanceof HttpError` for what `error()` throws. `e.name` is that of the class, and `TimeoutError` or `TypeError` for a call that fails, as on Bun. A `loader` may `return` inside of `try`, `catch` and loops. Such routes no longer wait for the JavaScript.
