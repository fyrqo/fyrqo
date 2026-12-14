---
'fyrqo': minor
---

`server.tls` (or `FYRQO_TLS_CERT` / `FYRQO_TLS_KEY`) serves HTTPS from the built server: HTTP/2 or HTTP/1.1 by ALPN on one port, and on the Rust server HTTP/3 over QUIC on the same port, announced with `Alt-Svc`. A renewed certificate is used without a restart (Rust, Node; `server.tls.reload`). On Rust, `fyrqo build` adds the TLS stack (fyrqo-server's new `tls` feature) only when the config sets `server.tls`.
