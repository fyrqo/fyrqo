# @fyrqo/adapter-cloudflare

```ts
// fyrqo.config.ts
import { cloudflareAdapter } from '@fyrqo/adapter-cloudflare'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: cloudflareAdapter() })
```

Fyrqo adapter for Cloudflare Workers (static assets) and Cloudflare Pages.

Run `fyrqo build`; the output location and deploy command are printed at the end.
