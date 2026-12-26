---
"fyrqo": patch
---

`for (let i = 0; i < n; i++)`, `while` and `do … while` compile to Rust, with `break`, `continue` and labels. A function with such a loop stayed JavaScript until now, and the Rust server called it in Bun. Numbers count as in JavaScript. Counting the prime numbers up to 20,000 with two loops takes 0.53 ms; the same written by hand in Rust takes 0.40 ms, and Bun needs 0.42 ms. Reading lists and texts is slower than in Bun: 11 ns for an item by its index and 5 ns with `for…of`, where Bun needs less than 1 ns.

The compiler to Duoryn takes `%` too.

Changes (Rust): a function given to `ctx.defer()` that reads a variable which changes after that stays JavaScript, and so does a `var` in a block with the name of another variable of the function. The Rust server used the value from before the change. With `backend.javascript: 'refuse'` the build stops there and says what to write.

**What to do:** nothing in most apps. To have such code in Rust, give the function a copy, `const now = n`, and leave out the second `var`.
