---
'fyrqo': patch
---

- A value that JSON has no form for is no longer lost on its way to a `#[fyrqo::export]` function. A `Map`, a `Set`, a `File`, an `Error`, a function, `NaN` or `Infinity` arrived as `{}` or `null`. Now the call fails with a `TypeError` that names the function, the argument and the member, on both runtimes: ``price: argument 1 has `tags`, which is of the class Set, and cannot go to Rust: pass plain data``.
- `fyrqo start` stops with a clear message when a service was built for a runtime that this version of Fyrqo does not know.
- The Rust build says what is wrong when an import is a JavaScript file, a path alias or a file with another ending, and what to write instead.
- The Rust build warns about each `any` written in the code it compiles, with file, line and column. The build goes on.
