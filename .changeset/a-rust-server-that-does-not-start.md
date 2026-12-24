---
"fyrqo": patch
---

Changes (Servers): a Rust server that does not start says why in one plain line, such as `[fyrqo] can't listen on 0.0.0.0:3000: Address already in use`. It printed the error as Rust writes a value: `Error: Custom { kind: AddrInUse, error: "…" }`.
