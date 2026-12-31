---
"fyrqo": patch
---

Changes (Rust): code may call a function out of a table or a list. `ops[op](4, 2)`, `rows.map(show[as])` and `const run = ops[op]` with `if (!run) return …` choose by a name that comes with the request, and `rules.filter((rule) => !rule.ok(row)).map((rule) => rule.name)` or `steps.reduce((n, step) => step(n), 1)` go through a list of them. Such code stopped the build before.

Changes (Languages): on Duoryn and Rust, a choice whose value nobody takes is the `if` that it stands for: `open ? add(row) : skip(row)`, `row.open && out.push(row)`, `rows.forEach((row) => row.open && out.push(row))`. Such code was answered by JavaScript on Duoryn before, and stopped the build on Rust.
