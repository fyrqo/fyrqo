---
'fyrqo': minor
---

`server.metrics` serves Prometheus metrics (requests by method and status, a duration histogram, requests in flight and ISR states) at `/_fyrqo/metrics`, behind a bearer token when `FYRQO_METRICS_TOKEN` is set. `server.health` adds a readiness check at `/_fyrqo/ready`: 503 until `init` from `src/hooks.ts` has finished. `init` runs once before the first request is answered; one that throws keeps the instance out of rotation. Both runtimes.
