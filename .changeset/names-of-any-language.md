---
"fyrqo": patch
---

A Rust build of an app with a name such as `größe` compiles when the page uses it inside `<Suspense>` or another boundary, or the server in `ctx.defer()`. Before, `cargo build` failed with an error about a moved value.
