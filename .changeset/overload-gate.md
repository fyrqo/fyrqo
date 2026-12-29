---
"fyrqo": minor
---

Changes (Servers): a server at its limit lets new requests wait and leaves what runs alone, on Bun, Node, Deno, Rust and Duoryn. No thread sleeps for `server.reserve` any more.

- `server.reserve` watches the memory too, and the whole machine: what other programs use counts, and in a container its own limits. The server keeps at least half of its part of the processors beside other programs.
- A request waits for `server.queueTime` at most (new, 5000 milliseconds), then it gets the `503` with `Retry-After`.
- Without your own `server.queue`, as many wait as have their turn in that time. With 3,000 visitors at once the Rust server refused most requests before, and answers all of them now.
- A server in Duoryn had a lower priority in place of the reserve. Now it keeps `server.reserve` like the others, and its requests that wait hold no worker.
- On a server in Duoryn, long calculations leave short requests at least half of the processors: they wait in a queue of their own, and as many run at once as there is room for. A server on four processors gave 109,000 small answers a second beside 64 connections that ask for calculations all the time. With `reserve: 0` it gave 489.
- A server in Duoryn answers its compiled routes itself also in an app with `health()`, or with `server.queue`, `server.reserveInterval` or `server.retryAfter` in the config. All routes went to the JavaScript before.

Changes (Pages): the loader in the page, `<script…>`, has other short names for its variables. It does the same and is as large as before.

**What to do:** nothing in most apps. If your server runs on a machine whose memory is more than 90% in use all the time, set a smaller `server.reserve`, or start it with `--usage=95%`. `--usage=full` turns the limit off.
