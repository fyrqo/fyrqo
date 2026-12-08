# @fyrqo/adapter-deno

```ts
// fyrqo.config.ts
import { denoAdapter } from '@fyrqo/adapter-deno'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: denoAdapter() })
```

Fyrqo adapter for Deno: a single Deno.serve entry with static files.

Run `fyrqo build`; the output location and deploy command are printed at the end.
