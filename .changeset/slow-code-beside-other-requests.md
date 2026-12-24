---
"fyrqo": patch
---

Changes (Servers): on the Rust server, a request that computes for long no longer holds up the others. On a quiet server one such request could stop every answer until it was done, although all other processors were idle.

Changes (Rust): a Rust function without `async` may take its time: on the Rust server other requests go on while it computes or waits for a file, also with `server.workers: 1`. As many slow calls as the server has workers stopped everything else. On the TypeScript runtime, where as many as the machine has processors held up the calls of all other Rust functions, those go on as well. In an `async` function, give such a part to `tokio::task::spawn_blocking`.
