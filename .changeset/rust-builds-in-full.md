---
"fyrqo": patch
---

A release build of a Rust server optimizes the app and its crates as one program (`lto` and one code unit in the generated `Cargo.toml`). The same app on four processors: a small JSON answer 16 to 28% more requests a second, and the program has 10.6 MB in place of 16 MB. The build takes longer: 86 s in place of 24 s for a small app from nothing. `rust: { release: false }` still builds fast, for a try.
