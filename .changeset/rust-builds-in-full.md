---
"fyrqo": patch
---

A release build of a Rust server optimizes the app and its crates as one program (`lto` and one code unit in the generated `Cargo.toml`). The program of a small app has 10.7 MB in place of 16 MB. The build takes longer: 55 s in place of 23 s on a fast laptop with six jobs, 86 s in place of 24 s on a server. `rust: { release: false }` still builds fast, for a try.
