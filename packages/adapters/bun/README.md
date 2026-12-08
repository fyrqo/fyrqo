# @fyrqo/adapter-bun

```ts
// fyrqo.config.ts
import { bunAdapter } from '@fyrqo/adapter-bun'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: bunAdapter() })
```

Fyrqo adapter for Bun: a single self-contained server file with static asset serving.

Run `fyrqo build`; the output location and deploy command are printed at the end.
