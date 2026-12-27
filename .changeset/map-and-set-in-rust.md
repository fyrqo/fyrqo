---
"fyrqo": patch
---

`Map` and `Set` compile to Rust in the function that makes them, with `size`, `get`, `has`, `set`, `add`, `delete`, `clear`, `for…of`, `[...seen]`, `keys()`, `values()` and `entries()`: `const seen = new Set(ids)`. Keys keep their order and count as in JavaScript. One at the top of a module, `const LABELS = new Map([['de', 'Preis']])`, compiles as long as nothing changes it. Such code stayed JavaScript until now, and the Rust server called it in Bun. An island with one in its HTML is rendered on the Rust server too.

Counting 2,000 words takes 0.4 ms with a `Map`, and 8.6 ms with an object that is copied for each word (`{ ...counts, [word]: n }`), which was the way to write it for Rust. Adding a number to a `Set` or asking for one takes about 45 ns. Bun is faster at both: 0.08 ms for the words, about 16 ns for a number.
