---
"fyrqo": patch
---

On Rust Workers, an SSE connection to a channel keeps its heartbeats after a message. Before, they stopped there. With `cloudflareAdapter({ realtime: 'isolate' })`, Cloudflare then ended the connection at the next one, and the client connected again and missed what was sent meanwhile.
