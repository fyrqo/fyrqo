---
"fyrqo": patch
---

Changes (Languages): on Duoryn and Rust, code may use what a change of a `Map`, a `Set` or a list gives: `rows.filter((row) => !seen.has(row.id) && seen.add(row.id))`, `rows.reduce((all, row) => all.set(row.id, row), new Map())`, `new Set(ids).add(id)`, `const size = list.push(row)` and `const cut = list.splice(1, 2)`. On Duoryn, a callback of `map` or `filter` may change a list or a `Set` of the function around it, and `if (open.delete(id))` works. On Rust, so do `forEach()` of a `Map` or a `Set`, and groups that grow in a `Map`: `byKind.get(kind)!.push(row)`. Such code was answered by JavaScript on Duoryn before, and stopped the build on Rust.
