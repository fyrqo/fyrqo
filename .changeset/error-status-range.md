---
"fyrqo": patch
---

Changes (Requests): an `error()` with a status that no answer can have, below 200 or above 599, is answered like any other mistake in the code, the same on both runtimes: status 500 with "Something went wrong", a `RangeError` in the log and in `handleError`. The Rust server answered `fyrqo::error(99, …)` with 400 and sent 600 to 999 as they are. The TypeScript servers sent a bare HTML page, also to a client that asked for JSON, and did not call `handleError`.
