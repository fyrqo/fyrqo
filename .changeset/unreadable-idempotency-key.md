---
'fyrqo': patch
---

Changes (Rust): an `Idempotency-Key` that is not plain text gets a 400, as on the TypeScript servers. The request ran without a key until now.
