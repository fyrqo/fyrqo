---
"fyrqo": minor
---

Changes (Languages): `await Promise.all([…])` compiles to Duoryn. Calls of `fetch()` that stand in the list go out at the same time, and functions of the app that only calculate run one after the other, also with `Promise.all(rows.map((row) => load(row)))`. Two functions that each ask another server stay JavaScript, which does that at once.
