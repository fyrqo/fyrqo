# @fyrqo/adapter-vercel

```ts
// fyrqo.config.ts
import { vercelAdapter } from '@fyrqo/adapter-vercel'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: vercelAdapter() })
```

Fyrqo adapter for Vercel (Build Output API v3, edge functions).

Run `fyrqo build`; the output location and deploy command are printed at the end.
