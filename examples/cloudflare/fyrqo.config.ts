import { cloudflareAdapter } from 'fyrqo/adapters/cloudflare'
import { defineConfig } from 'fyrqo/config'
import { cache } from 'fyrqo/plugins'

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
  // The response cache in Workers KV, shared by every instance (the `cache()` built-in plugin, RFC 0031).
  plugins: [cache({ store: { driver: 'cloudflare-kv', binding: 'KV' } })],
})
