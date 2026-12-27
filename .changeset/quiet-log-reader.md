---
'fyrqo': minor
---

A log collector that stops reading holds up no visitor of the Rust server on Linux. Its lines wait in memory, up to 16 MB, and are written when it reads again. Before, every request that logged a line waited for it as soon as the pipe or the journal of systemd was full, and soon the whole server with them. A server that ends, on Rust and on Bun, waits for such a reader for a second at most.
