---
'fyrqo': patch
---

Changes (Servers): behind a trusted proxy, `ctx.platform.clientAddress` is the IP address your proxy wrote, or `undefined`. Both runtimes now count proxies by their place in `X-Forwarded-For` and `Forwarded`, so an element without an address (`unknown`, a name, nothing) keeps its place and gives no address. IP rate limits count requests without an address together and warn. A request without the header keeps the address of its connection.

**What to do:** if you see that warning, let the proxy send the visitor's address.

The Rust server reads these headers byte for byte, as the TypeScript server does.
