# @fyrqo/adapter-netlify

```ts
// fyrqo.config.ts
import { netlifyAdapter } from '@fyrqo/adapter-netlify'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: netlifyAdapter() })
```

Fyrqo adapter for Netlify (Functions v2 with web-standard Request/Response).

Run `fyrqo build`; the output location and deploy command are printed at the end.
