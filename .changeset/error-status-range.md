---
"fyrqo": patch
---

Changes (Requests): an `error()` with a status that no answer can have, below 200 or above 599, is answered like any other mistake in the code, the same on both runtimes: status 500 with "Something went wrong", a `RangeError` in the log and in `handleError`. The Rust server answered `fyrqo::error(99, …)` with 400 and sent 600 to 999 as they are. The TypeScript servers sent a bare HTML page, also to a client that asked for JSON, and did not call `handleError`. The same holds for a channel's `join`, and the message names the number that the code gave, also one below 0 or above 65535.

Changes (Requests): `error(204)`, `error(205)` and `error(304)` are answers with that status and without a body on every server. On Node and Deno they were a 500 with a bare HTML page, on Bun and the Rust server the answer still had a `Content-Type`.
