---
"fyrqo": patch
---

A Rust Worker is built with version 0.10 of the `worker` crate. A panic still ends its own request only: the crate itself
would end the whole isolate now, with the requests of others that run in it.

Changes (Hosts): a crate of your own that uses `worker` for a Rust Worker needs the same version, 0.10.

**What to do:** set `worker = "0.10"` in that crate's `Cargo.toml`.
