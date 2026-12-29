---
"fyrqo": minor
---

Changes (Languages): an assignment may give a value in code that compiles to Rust and Duoryn, as in `while ((row = next()) !== null)`, `const id = last++` and `return (seed = step(seed))`. Nothing beside it in the expression may read the variable.

Changes (Languages): a function inside another one compiles to Rust, and on Duoryn it may change a variable around it: `const add = (n: number) => { total += n }`. Its code is written where it is called.
