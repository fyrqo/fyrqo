---
"fyrqo": patch
---

Changes (Rust): on the Rust runtime, `error(status, text)`, `notFound(text)`, `redirect(to, status)` and `new Error(text)` use their default for an argument that is `undefined`, as on the TypeScript runtime. `redirect('/new', moved ? 308 : undefined)` answered with a 500.

Changes (Rust): on the Rust runtime, `json(undefined)` sends an empty body, not `null`, as on the TypeScript runtime. `1 ** NaN` and `1 ** Infinity` are `NaN`, `Math.min(0, -0)` is `-0`, `xs.slice(1, null)` is empty, and a promise is equal to itself (`===`).
