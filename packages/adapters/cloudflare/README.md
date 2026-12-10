# @fyrqo/adapter-cloudflare

```ts
// fyrqo.config.ts
import { cloudflareAdapter } from '@fyrqo/adapter-cloudflare'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: cloudflareAdapter() })
```

Fyrqo adapter for Cloudflare Workers (static assets, the default) and Cloudflare Pages.

Keep your bindings in your own `wrangler.jsonc`. `fyrqo build` writes `dist/cloudflare/wrangler.json` from it (adding
`main`, `assets` and the compatibility settings), so `wrangler deploy` works from the project root. With
`bun add -d wrangler @cloudflare/workers-types`, `fyrqo sync` types `ctx.platform.env` from your bindings and
`fyrqo dev` runs them locally. `fyrqo add cloudflare` sets an app up. See [Cloudflare](https://fyrqo.com/docs/cloudflare).
