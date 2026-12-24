---
"fyrqo": patch
---

Changes (Servers): with `server.tls.http3`, a stop of the Rust server waits until its HTTP/3 clients have the whole of their answers. An answer whose last part was still on its way was cut off. When `server.shutdown.timeout` is over, the clients that still wait are told that the server ends, instead of waiting for their own timeout.

Changes (Servers): an HTTP/3 answer has no `Connection` header any more. A 413 had one, and so had each answer during a stop. Browsers may refuse such an answer and show a network error.
