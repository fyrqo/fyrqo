import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
import { defineConfig } from 'fyrqo/config'

/**
 * The Cloudflare fixture (RFC 0003): every binding Wrangler simulates locally, used from portable
 * code on both runtimes. e2e/runtimes runs it under `wrangler dev`.
 */
export default defineConfig({
  adapter: cloudflareAdapter(),
  data: {
    kv: { driver: 'cloudflare-kv', binding: 'KV' },
    db: { driver: 'd1', binding: 'DB' },
    files: { driver: 'r2', binding: 'FILES' },
  },
  app: { cache: { store: { driver: 'cloudflare-kv', binding: 'KV' } } },
})
