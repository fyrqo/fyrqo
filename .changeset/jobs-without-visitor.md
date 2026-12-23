---
"fyrqo": patch
---

A job that runs behind a request no longer sees the visitor of that request. On hosts without a job runner (Workers without `cloudflare-queues`, Vercel, Netlify, AWS Lambda), queued jobs run after some request, and on the TypeScript runtime `ctx.platform` in the job was that request's: its `clientAddress`, `cf` and client certificate, often of another person than the one who sent the job. Now it holds the host's part only, as on the Rust runtime.

Changes (Data): `ctx.platform` in a job has `env` and `waitUntil`, and no `clientAddress`, `cf` or client certificate.

**What to do:** put what a job needs to know about a visitor in its payload.
