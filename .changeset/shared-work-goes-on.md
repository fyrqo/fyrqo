---
"fyrqo": patch
---

What one request does for others too no longer hangs on that request. A host can end a request while others wait for its work: a Worker does so half a minute after the visitor left, or when the CPU time is used up. This concerns a page with `revalidate`, `init`, `onStart`, the tables of the `database` job queue, and the messages of a channel over SSE with `realtime: 'isolate'`. On the TypeScript runtime, those who waited got a 500 or a 503, and so did every later visitor until the isolate ended. Now one of those who wait does the work again, on both runtimes.

- A request waits at most 30 seconds for a page that another one renders for the cache. Then it renders the page itself.
- With `realtime: 'isolate'` on a TypeScript Worker, a handler that waits for something (a `fetch`, a store) now runs to its end. Before, it was cut off when the message had been taken.
- With `realtime: 'isolate'` on a Rust Worker, messages that one connection sends at the same time over SSE are all handled, in their order. Before, the second one got a 500.
- On a Rust Worker with a `PubSub` of your own, messages to the other instances go out again after the host ended a request that was sending one. Before, none did until the isolate ended.

Changes (Hosts): on a host that ends requests (Workers), `init` and `onStart` can run a second time in the same isolate, when the host ended the request that ran them.

**What to do:** write them so that a second run does no harm, as after a failure.
