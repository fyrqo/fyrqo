---
'fyrqo': patch
---

Changes (Rust): HTTP/3 on the Rust server now keeps `server.limits.headersTimeout`. A request whose headers are not complete by then ends, and so does a connection whose handshake takes longer. Request headers over HTTP/3 may have 64 KB; larger ones get a `431`. One connection can send 8 MB ahead of what the server has read.
