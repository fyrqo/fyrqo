---
"fyrqo": patch
---

Changes (API): on Cloudflare Workers without Durable Objects (`cloudflareAdapter({ realtime: 'isolate' })`, and Pages) channels use SSE only, on both runtimes. The TypeScript runtime accepted WebSockets there, but an event for another visitor did not arrive, and the message that sent it failed. Now it refuses a WebSocket with 426, and the client goes on over SSE by itself.

**What to do:** if your app sets `transport: 'websocket'` in `connect()`, or leaves `'sse'` out of `realtime.transports`, change that or use Durable Objects. With the default transport there is nothing to do.
