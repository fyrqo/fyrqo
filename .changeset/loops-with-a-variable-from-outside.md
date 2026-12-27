---
"fyrqo": patch
---

A `for…of` loop that fills a variable from outside the loop (`let last = 0; for (last of xs) {}`) no longer compiles to Rust with a wrong result: after the loop the variable still had its old value. The build now stops there or leaves the code to JavaScript, as with other code that has no form in Rust. Write `for (const x of xs) last = x`.
