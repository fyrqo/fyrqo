---
'fyrqo': patch
---

Both servers spend less of the processor on each request, most of all on small ones.

- **Rust**: what every request takes along (the app's stores, the server's settings) has a copy near each processor, so more workers get in each other's way less. A request is copied less often, headers are looked up by names that are read once, a connection keeps one timer for all its requests, and while nobody waits a request is let in without a lock.
- **JavaScript** (Bun, Node, Deno): a route without params is found by its address, the route lists and stores are looked at once, and an endpoint goes through fewer steps. The body of a `GET` is not asked for, and on Bun an answer of `Response.json()` stays whole instead of becoming a stream.

The same app before and after on four processors of a server, with 64 connections (requests a second):

| | Rust | JavaScript on Bun, four processes |
| --- | --- | --- |
| A small JSON answer | 52,200 → 80,600 | 56,300 → 74,800 |
| A checked `POST` | 35,000 → 59,500 | 42,000 → 51,500 |
| A call of a short `.duo` function | 20,400 → 25,400 | 21,500 → 25,400 |

The slowest 1% of the small answers took 1.0 ms in place of 1.8 on Rust, and 2.5 ms in place of 3.1 on Bun.

For Rust code of your own that builds a `ServerPlatform` by hand: what the server gives every request is in its `host` now, made with `ServerPlatform::of(host)`.
