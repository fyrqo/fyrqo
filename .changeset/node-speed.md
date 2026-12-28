---
"fyrqo": minor
---

Node answers up to twice as many requests a second, and its slowest answers come five to fifteen times sooner. `/hello` on one core of a laptop: 33,000 → 74,000 requests a second, the slowest 1% 15.6 → 1.0 ms. A page with a list of 50 rows: 15,400 → 27,500, and 15.6 → 2.8 ms. Posted JSON: 21,900 → 41,000, and 13.8 → 1.6 ms.

- A request leaves the memory as soon as it is answered. Each stayed until the next full garbage collection, which the server stopped for again and again: `ctx`, `ctx.platform`, sessions and the properties of components had getters of their own, and V8 keeps what such a getter refers to. All objects of a kind now share theirs.
- The signal of a request on Node is the one that aborts when the visitor leaves, not a copy that follows it.
- An answer whose body is all there goes out in one piece with its headers, and with a `content-length`.

Changes (Servers): on Node, an answer whose body is all there says how long it is, and has no `transfer-encoding: chunked` any more.

<!-- docs: none, nothing changes for the code of an app -->
