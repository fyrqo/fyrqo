---
"fyrqo": patch
---

Small answers of the Rust build are now those of JavaScript:

- `error(status, text)`, `notFound(text)`, `redirect(to, status)` and `new Error(text)` use their default when the argument is `undefined`. `redirect('/new', moved ? 308 : undefined)` answered with a 500.
- `json(undefined)` sends an empty body, not `null`.
- `1 ** NaN` and `1 ** Infinity` are `NaN`, and `Math.min(0, -0)` is `-0`.
- `xs.slice(1, null)` is empty, as `null` counts as 0.
