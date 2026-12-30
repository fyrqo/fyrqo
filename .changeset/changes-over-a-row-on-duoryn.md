---
"fyrqo": patch
---

Changes (Languages): on Duoryn, an object whose fields may be left out can be spread over another one: a change over a row, `{ ...row, ...patch }` with a `Partial<Row>`, or options over their defaults, `{ limit: 10, sort: 'id', ...options }`. The answer has its fields in the same order as on Bun. A constant whose fields stand in another order than in its type, `const LABELS: Record<State, string> = { open: 'Open', closed: 'Closed' }`, compiles too. Endpoints with either were answered by JavaScript before.
