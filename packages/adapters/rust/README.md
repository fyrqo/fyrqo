# @fyrqo/adapter-rust

```ts
// fyrqo.config.ts
import { rustAdapter } from '@fyrqo/adapter-rust'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ backend: { runtime: 'rust' }, adapter: rustAdapter() })
```

Fyrqo adapter for the Rust runtime. `fyrqo build` compiles your pages, loaders and API routes to Rust and produces **a native server binary** (`dist/server/app`, no JS engine inside) that serves the built client assets from `dist/client`. It also writes a `Dockerfile` that packages both (`rustAdapter({ docker: false })` to skip it, or `{ docker: { image, port } }` to change it). Deploy it to Docker, a VPS or Fly.

The binary takes the same flags as the JS server: `./app --port 8080 --mode api`.

Docs: https://fyrqo.com/docs/rust-backend
