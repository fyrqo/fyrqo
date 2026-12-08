# @fyrqo/adapter-static

```ts
// fyrqo.config.ts
import { staticAdapter } from '@fyrqo/adapter-static'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: staticAdapter() })
```

Fyrqo adapter for static hosting: prerenders every page to HTML (GitHub Pages, Cloudflare Pages, Netlify, Vercel, S3).

Run `fyrqo build`; the output location and deploy command are printed at the end.
