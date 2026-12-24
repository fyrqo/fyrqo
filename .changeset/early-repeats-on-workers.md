---
"fyrqo": patch
---

Changes (Hosts): on Cloudflare Workers, a request that repeats an `Idempotency-Key` while the first one still runs leaves no "A promise was resolved or rejected from a different request context" warning in the log any more. It gets its `409` at once, as before.
