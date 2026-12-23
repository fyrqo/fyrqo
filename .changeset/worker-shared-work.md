---
"fyrqo": patch
---

Answer all requests that wait for the same work on a Rust Worker. When several requests came at once, one of them did the work and the others got a 500. This happened while `init` or `onStart` ran, while a page or endpoint with `revalidate` had no copy yet, and when requests changed one session or raised one rate limit in Workers KV. Now the others wait and get their answer. `init`, `onStart` and a render for the cache run once, however long they take. Only if the request that runs one of them ends before it is done, another request begins it anew, after about three seconds.

On the Rust runtime, a render for the cache now goes on when the route's `timeout` answers its request. The visitor gets the 504, and the next one gets the copy. Before, the render stopped there until another request came. If your code panics in such a render, the next request renders anew. Before, later requests for that page got a 500 as well.

On a TypeScript Worker, such a render goes on too, for up to 30 seconds. Before, Cloudflare ended it together with the request that got the 504, and later requests for that page got a 500.

On both runtimes, a request on Cloudflare now runs to its end when the visitor leaves, for up to 30 seconds. Before, Cloudflare could stop it in the middle: work that other requests waited for was lost, and what its code does last did not run.

If you wrote your own host around the `fyrqo` crate and its requests can't share I/O, let `Platform::io_per_request` return `true`. If that host calls `App::init` or `App::start` itself, let it call `fyrqo::platform::set_current` before.
