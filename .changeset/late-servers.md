---
"fyrqo": patch
---

A TypeScript server that shares its core with other programs answers health checks in time while it has more requests than it can serve. It took itself for idle there, because it got less than its core, and a health check waited for every request that had come before it, for seconds.
