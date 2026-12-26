---
"fyrqo": patch
---

Two names of an app no longer become one in a Rust build. `$n` and `_dn` had the same name there, so `$n - _dn` gave 0 without a word. The same held for `é` written in two ways, and `cargo build` failed for a `let` named `x_init` beside a `let` named `x`. A name with a letter that Rust does not have compiles too.
