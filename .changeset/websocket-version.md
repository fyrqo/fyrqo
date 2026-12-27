---
'fyrqo': patch
---

The Rust server answers a request for a WebSocket with another version of the protocol than 13, or with none, with a 426 that names 13, as the servers on Bun and Node do. It opened the connection before.
