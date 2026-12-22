---
"fyrqo": minor
---

Keep browser hydration and both server renderers consistent for prop spreads, form values, boolean attributes, raw text and reactive imports. Type event targets per element, isolate render state, recover store writes, and bound navigation waits with `app.navigation.fetchTimeout`.

Reject unsupported portable code before deployment. Harden native request cancellation, forwarded headers, transaction rollback, telemetry export, cookie handling, cache regeneration and ordered realtime delivery.

Drain HTTP/3 requests under the server shutdown deadline. Isolate unwinding job handlers so later attempts and scheduled jobs still run.

On TypeScript, set `portable: true` to keep Rust compatibility checks. Rust builds still require them. Local servers bind to loopback unless given `--host`. Trusted proxies use only `X-Forwarded-*` by default. Set `server.forwardedHeaders: 'forwarded'` for RFC 7239. Validate hook arrays and plugin options at build time. Authorize requested rooms and call `conn.join(room)` explicitly. Drain keyed jobs before migrating storage.

Report initial dependency chains per route and allow shared module hints through `app.islands.sharedPreloadBytes`. Start route styles when navigating. Add optional atomic KV counters and identify replayed responses.
