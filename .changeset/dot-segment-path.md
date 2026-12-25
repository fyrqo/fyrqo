---
'fyrqo': patch
---

Changes (Rust):

- An address that ends in a dot segment after an empty one (`//.`) has the same path in Rust as in TypeScript and browsers.
- A request whose chunked body is malformed gets a 400 on the Rust server, as on Bun and Node. It got a 499.
