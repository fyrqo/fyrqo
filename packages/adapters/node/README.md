# @fyrqo/adapter-node

```ts
// fyrqo.config.ts
import { nodeAdapter } from '@fyrqo/adapter-node'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: nodeAdapter() })
```

Fyrqo adapter for Node.js 20+: a single self-contained node:http server.

Run `fyrqo build`; the output location and deploy command are printed at the end.
