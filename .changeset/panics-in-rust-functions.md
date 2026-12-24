---
"fyrqo": patch
---

Changes (Rust): on the Rust server, a panic in one of your Rust functions or hooks is an ordinary error of its request, as on the TypeScript runtime. The visitor gets the app's error page, `after` hooks run, `handleError` is told, and the log names the route, the request and what the panic said. The answer was bare text without any of these, and the log said only that the app panicked.

Changes (Rust): when a Rust plugin panics in `on_start` or `on_stop`, the log names it, and the other plugins still run their `on_stop`. They were left without it, so data that one of them held back was lost.
