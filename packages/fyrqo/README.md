# fyrqo

The Fyrqo framework: CLI, public API, every adapter and the Tauri target, in one package.

```sh
bun create fyrqo my-app
fyrqo dev       # live reload
fyrqo build     # size report, budgets, adapter
fyrqo preview
```

```ts
import { signal, For, Show } from 'fyrqo'           // components
import { redirect, error, json } from 'fyrqo/server' // loaders, actions, endpoints
import { defineConfig } from 'fyrqo/config'           // fyrqo.config.ts
import { staticAdapter } from 'fyrqo/adapters/static' // or node, deno, cloudflare, vercel, netlify, aws-lambda, rust
```

The build tooling requires Bun 1.4+. The output runs anywhere. See the [main README](../../README.md).
