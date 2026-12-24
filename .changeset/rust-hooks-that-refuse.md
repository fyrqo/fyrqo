---
"fyrqo": patch
---

Changes (Rust): a hook written in Rust that ends a request with `Err(fyrqo::error(401, "Sign in"))`, `Err(fyrqo::not_found())` or `Err(fyrqo::redirect("/login", 303))` gives the visitor that answer in `fyrqo dev` and on the TypeScript runtime too, as on the Rust server. They got a 500 there, and the refusal was logged as a failure.
