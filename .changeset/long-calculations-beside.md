---
"fyrqo": minor
---

Changes (Servers): on Bun, Node and Deno, a server with more than one worker answers a route that calculates for long in processes beside the workers (threads on Deno), so that the other requests no longer wait for it. The server finds such routes itself, starts these processes when they are needed and ends them after five minutes without work. Behind a server in Duoryn the same holds for the routes that stay JavaScript, and beside a Rust server for these and for single functions. `server.aside: false` turns it off (RFC 0052).
