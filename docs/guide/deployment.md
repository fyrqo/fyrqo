---
title: Deployment
description: One web-standard handler, many hosts. Pick an adapter for Bun, Node, Deno, Cloudflare, Vercel, Netlify, AWS Lambda or any static host.
section: Deploy
order: 1
---

# Deployment

A Fyrqo app compiles to one function, `(Request) => Promise<Response>`, plus a folder of static files. Adapters wrap that function for each host.

```ts title="fyrqo.config.ts"
import { defineConfig } from 'fyrqo/config'
import { cloudflareAdapter } from '@fyrqo/adapter-cloudflare'

export default defineConfig({ adapter: cloudflareAdapter() })
```

| Adapter | Package | Output | Run / deploy |
| --- | --- | --- | --- |
| Bun *(default)* | `@fyrqo/adapter-bun` | `dist/index.js` | `bun dist/index.js` |
| Node | `@fyrqo/adapter-node` | `dist/node/` | `node dist/node/index.js` |
| Deno | `@fyrqo/adapter-deno` | `dist/deno/` | `deno run -A dist/deno/server.js` |
| Static | `@fyrqo/adapter-static` | `dist/static/` | any static host, GitHub Pages, S3 |
| Cloudflare | `@fyrqo/adapter-cloudflare` | `dist/cloudflare/` | `wrangler pages deploy dist/cloudflare` |
| Vercel | `@fyrqo/adapter-vercel` | `.vercel/output/` | `vercel deploy --prebuilt` |
| Netlify | `@fyrqo/adapter-netlify` | `.netlify/functions-internal/` | `netlify deploy` |
| AWS Lambda | `@fyrqo/adapter-aws-lambda` | `dist/lambda/` | zip, then deploy behind a Function URL or API Gateway |
| Rust *(Rust runtime)* | `@fyrqo/adapter-rust` | `dist/server/app` + `Dockerfile` | `./dist/server/app --port 8080` |
| Tauri | `@fyrqo/target-tauri` | `dist/tauri/` | `bunx @tauri-apps/cli build` ([Apps](/docs/apps)) |

With `backend: { runtime: 'rust' }` the same app is compiled to native Rust: see [Runtimes](/docs/runtimes).

## Static

```ts
import { staticAdapter } from '@fyrqo/adapter-static'
export default defineConfig({ adapter: staticAdapter() })
```

Every page and static `GET` endpoint is prerendered. Dynamic routes need `entries()`:

```ts title="src/routes/blog/[slug]/+page.tsx"
export const entries = () => posts.map((p) => ({ slug: p.slug }))
```

`/about` is written to `about.html`, which hosts serve at `/about`, along with a `404.html` and a `_headers` file. **This site is deployed this way.**

The `_headers` file holds long-lived caching for the hashed build files, then the `security` and `headers` rules of
your config: see [Headers & security](/docs/security). A `_headers` file of your own in `public/` is kept, after
them.

## Cloudflare Pages / Workers

`dist/cloudflare` contains `_worker.js` (advanced mode), `_routes.json` (static assets skip the worker) and the static files. Bindings arrive as `platform`:

```ts
export const loader = async ({ platform }: RequestContext) => {
  const { env } = platform as { env: { DB: D1Database } }
  return env.DB.prepare('select * from posts').all()
}
```

### The Rust runtime on Cloudflare

With `--runtime rust`, `dist/cloudflare/_worker.js/` holds `index.js` (a small loader) and `index.wasm`: your pages and API compiled to Wasm, with no JavaScript rendering. Deploy it the same way (for Workers, `main = "dist/cloudflare/_worker.js/index.js"`). It needs `wasm-bindgen-cli` at the version the build names. `ctx.kv` and `ctx.db` can use Workers KV and D1 on either runtime ([Storage](/docs/storage)).

## Vercel

Writes the [Build Output API v3](https://vercel.com/docs/build-output-api/v3) to `.vercel/output`. Rendering runs as an Edge Function, and static files come from Vercel's CDN. Choose regions with `vercelAdapter({ regions: ['fra1'] })`.

## Netlify

Writes a Netlify Functions v2 function and prints the `publish` directory to put in `netlify.toml`.

## Your own host

The server entry exports `handler`. Wrap it in anything that speaks `Request` and `Response`:

```ts
import { handler } from './dist/server/entry.js'
Bun.serve({ fetch: handler })
// Deno.serve(handler) · export default { fetch: handler } · …
```
