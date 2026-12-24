---
"fyrqo": patch
---

Changes (Servers): the Rust server takes no certificate whose key does not belong to it. When a renewal has replaced only one of the two files, the server keeps the pair it has, says so in the log, and takes the new one when both are there. A start with such a pair fails with that message. The server took the pair before, and no browser could connect. The TypeScript server on Node keeps its pair already.

Changes (Servers): a self-signed certificate (`server.tls: true`) whose kept key belongs to another certificate is made again, on both servers.
