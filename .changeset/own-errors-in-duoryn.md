---
"fyrqo": minor
---

Changes (Languages): in Duoryn, an app may throw errors of its own classes and tell them apart: `class NotFound extends AppError`, `throw new NotFound(id)`, `if (e instanceof AppError) return error(e.status, e.message)`, and `e instanceof HttpError` for what `error()` throws. `e.name` is that of the class, and `TimeoutError` or `TypeError` for a call that fails, as on Bun. An error may be kept in a variable, made by a function, and handed to one, as in `catch (e) { return answered(e) }`. A `loader` may `return` inside of `try`, `catch` and loops. `import * as prices from './prices'` works where the code reads its names, `prices.total(rows)`. An `enum` has a form as well, and so has `Promise.resolve()` without a value. Such routes no longer wait for the JavaScript.
