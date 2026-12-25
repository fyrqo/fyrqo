---
"fyrqo": patch
---

Changes (Servers): on Bun, Node and Deno, a request whose client has reset the connection before the server looks at it does not run any more. The server can't tell its address then, so `ctx.platform.clientAddress` was `undefined` (`0.0.0.0` on Deno), and rate limits and audit events did not know whose it was. The access log has such a request with the status 499. The Rust server knows the address from the start, and runs the request as before.

**What to do:** nothing in most apps. A client that sends a request and does not wait for the answer must close its connection in the normal way, not reset it.
