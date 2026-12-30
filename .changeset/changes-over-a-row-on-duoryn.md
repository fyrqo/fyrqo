---
"fyrqo": patch
---

Changes (Languages): on Duoryn, an object whose fields may be left out can be spread over another one: a change over a row, `{ ...row, ...patch }` with a `Partial<Row>`, or options over their defaults, `{ limit: 10, sort: 'id', ...options }`. Such an object can be filled step by step, `if (name) patch.name = name`, and `Object.keys()`, `Object.entries()`, `Object.values()` and `in` tell which fields are there. The answer has its fields in the same order as on Bun. A constant whose fields stand in another order than in its type, `const LABELS: Record<State, string> = { open: 'Open', closed: 'Closed' }`, compiles too. Endpoints with either were answered by JavaScript before.

On Duoryn, a list has `with()`, and the names of a body's fields may be listed when it has more of them than its type.
