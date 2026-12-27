---
'fyrqo': patch
---

A build for Rust takes a type that a file exports with its other names: `interface Order { … }` and later `export { Order, total }`. It stopped before, as if the type were a value of another file.

<!-- docs: none, a fault of the build -->
