---
"fyrqo": minor
---

Changes (Servers): a server at its limit lets new requests wait and leaves what runs alone, on Bun, Node, Deno and Rust. No thread sleeps for `server.reserve` any more.

- `server.reserve` watches the memory too, and the whole machine: what other programs use counts, and in a container its own limits. The server keeps at least half of its part of the processors beside other programs.
- A request waits for `server.queueTime` at most (new, 5000 milliseconds), then it gets the `503` with `Retry-After`.
- Without your own `server.queue`, as many wait as have their turn in that time. With 3,000 visitors at once the Rust server refused most requests before, and answers all of them now.

**What to do:** nothing in most apps. If your server runs on a machine whose memory is more than 90% in use all the time, set a smaller `server.reserve`, or start it with `--usage=95%`. `--usage=full` turns the limit off.
