# @fyrqo/serve

Fyrqo Server: runs any WinterTC fetch handler (`(request, env, ctx) => Response`) on Bun, Node and Deno with one feature set. No Express, no Hono. Fyrqo's Bun, Node and Deno adapters, `fyrqo start` and `fyrqo preview` all use it.

```ts
import { serve } from '@fyrqo/serve'

await serve(
  { fetch: (request) => new Response(`Hello from ${new URL(request.url).pathname}`) },
  {
    port: 3000,
    static: { dir: 'public' },
    limits: { bodyBytes: 1_000_000 },
    trustProxy: true,
    logs: { format: 'json' },
  },
  process.argv.slice(2), // --port, --host, --mode
)
```

- **Static files** with ETag/304, HEAD and range requests.
- **Compression:** brotli or gzip, flushed per chunk so streamed HTML still streams.
- **Limits:** request body size (declared and streamed), header and request timeouts.
- **Behind a proxy:** `trustProxy` reads `X-Forwarded-*` for the client address, host and protocol.
- **Operations:** request ids, access logs (JSON or text), a health endpoint (`/_fyrqo/health`), and graceful shutdown that drains requests on SIGTERM.
- **Same app everywhere:** the handler is the same `{ fetch }` shape Cloudflare, Deno and Bun use.

Every option has a default, and none of them is hardcoded in the server. Docs: https://fyrqo.com/docs/deployment
