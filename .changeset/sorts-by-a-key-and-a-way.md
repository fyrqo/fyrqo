---
"fyrqo": patch
---

Changes (Languages): on Duoryn and Rust, the direction of a `sort` may be known only when the request comes: `(a, b) => (a.price - b.price) * (down ? -1 : 1)`, `(a.price - b.price) * way` or `down ? b.price - a.price : a.price - b.price`. On Duoryn, the field may be as well: `a[key] < b[key] ? -1 : 1` where `key` is `'name' | 'city'`. Such code was answered by JavaScript before.
