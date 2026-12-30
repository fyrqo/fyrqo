---
"fyrqo": patch
---

Changes (Languages): on Duoryn and Rust, a sort may take a comparison that has a name, `rows.toSorted(byName)`, or one out of a table of the same file: `const ways = { name: byName, price: byPrice }` with `rows.toSorted(ways[by] ?? ways.name)`, also as `const way = ways[by]` with `if (!way) return …` before the sort. On Duoryn, code may also call a function out of a table, `ops[op](4, 2)`, sort numbers without a comparison, give `json()` a value that may be `undefined`, and take the accents off a text with `title.normalize('NFD').replace(/[\u0300-\u036f]/g, '')`. Such code was answered by JavaScript on Duoryn before, and stopped the build on Rust.
