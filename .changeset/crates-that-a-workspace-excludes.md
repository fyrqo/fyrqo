---
"fyrqo": patch
---

Changes (Build): a crate in a folder that the `exclude` of a cargo workspace names is no part of the app, unless the app uses it, as for cargo itself. Its `#[fyrqo::export]` functions and endpoints were taken in, and the Rust build failed on a crate that cargo leaves out.
