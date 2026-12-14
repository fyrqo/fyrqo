---
title: Storage
description: ctx.kv, ctx.db and ctx.files, a key-value store, SQL database and file store with the same API on both runtimes, from SQLite and a folder to Cloudflare KV, D1 and R2.
section: Data & server
order: 12
---

# Storage

Every loader, action, endpoint, hook and [job](/docs/jobs) gets `ctx.kv` and `ctx.db`. The code is the same on the TS and Rust runtimes; the driver is an [option](/docs/config).

```ts title="src/routes/api/notes/+server.ts"
export async function GET(ctx: RequestContext) {
  const notes = await ctx.db.query('SELECT id, text FROM notes ORDER BY id')
  const views = ((await ctx.kv.get<number>('notes:views')) ?? 0) + 1
  await ctx.kv.set('notes:views', views, { ttl: 3600 })
  return json({ notes, views })
}
```

- `ctx.kv.get(key)`, `set(key, value, { ttl })` (seconds), `delete(key)`: JSON values.
- `ctx.db.query(sql, params)` returns rows as objects; `run(sql, params)` returns `{ changes, lastInsertRowid }`. Use `?` placeholders.

| Driver | `kv` | `db` | Where |
| --- | --- | --- | --- |
| `memory` *(default)* | yes | — | anywhere, per process |
| `sqlite` | yes | yes | Bun, Node 22.5+, Deno 2.2+, the Rust server (`path`, or `:memory:`) |
| `cloudflare-kv` | yes | — | Cloudflare, both runtimes (`binding`) |
| `d1` | — | yes | Cloudflare, both runtimes (`binding`) |

```ts title="fyrqo.config.ts"
export default defineConfig({
  data: {
    kv: { driver: 'cloudflare-kv', binding: 'KV' },
    db: { driver: 'd1', binding: 'DB' },
  },
})
```

`ctx.db` is off unless configured. Workers KV keeps values at least 60 seconds when a `ttl` is set.

## Files

`ctx.files` stores files by key: R2 on Cloudflare Workers, a folder on servers.

```ts title="src/routes/api/avatar/[user]/+server.ts"
export async function PUT(ctx: RequestContext) {
  await ctx.files.put(`avatars/${ctx.params.user}`, ctx.request.body ?? '', {
    type: ctx.request.headers.get('content-type') ?? 'application/octet-stream',
  })
  return new Response(null, { status: 204 })
}

export async function GET(ctx: RequestContext) {
  const file = await ctx.files.get(`avatars/${ctx.params.user}`)
  if (!file) return new Response('Not found', { status: 404 })
  return new Response(file.body, {
    headers: { 'content-type': file.type ?? 'application/octet-stream', etag: file.etag },
  })
}
```

- `get(key)` returns `{ body, size, type?, etag, text(), json() }` or `null`; `put(key, body, { type })` takes a string, bytes or a stream; `delete(key)`; `list(prefix)` returns the keys, sorted.
- Keys are paths like `avatars/ann.png`; `..` and absolute paths are refused.

| Driver | Where |
| --- | --- |
| `r2` | Cloudflare Workers (`binding`). Streams are read into memory before upload (R2 needs the length): for very large uploads, use the R2 binding directly through `ctx.platform.env` |
| `fs` | Bun, Node, Deno, the Rust server (`path`, default `.data/files`) |

```ts title="fyrqo.config.ts"
export default defineConfig({
  data: { files: { driver: 'r2', binding: 'FILES' } },
})
```

`ctx.files` is off unless configured. On the Rust runtime bodies are text: `put(key, string, { type })`, `(await ctx.files.get(key))?.text()` or `.json()`, `delete` and `list` compile; reading `body` as a stream doesn't.

## Bindings on Cloudflare

On Workers, `ctx.platform.env` holds every binding of your `wrangler.jsonc`. Portable code (compiled to Rust) may use the common calls directly; `fyrqo sync` records the bindings in `.fyrqo/cloudflare/bindings.json` so the compiler knows what each name is:

| TS | Notes |
| --- | --- |
| `ctx.platform.env.NAME` for a var or secret | a string (an environment variable off Workers) |
| `await env.KV.get(k)` / `get(k, 'json')` / `put(k, v, { expirationTtl })` / `delete(k)` | string values, like Workers KV (not `ctx.kv`'s JSON) |
| `await env.DB.prepare(sql).bind(...).all()` / `.first()` / `.run()` | D1 |
| `(await env.FILES.get(k))?.text()` / `.json()`, `put(k, string)`, `delete(k)`, `head(k)` | R2, text bodies |
| `await env.JOBS.send(body)` / `sendBatch([{ body }])` | queues, JSON bodies |

Anything else (Workers AI, Durable Object stubs, services, `KV.list()`, R2 streams…) is a build error that says so: call it from a `rust:` function with the typed `Bindings` ([Rust backend](/docs/rust-backend)), or keep that route on the TS runtime. On the Rust server, where there are no bindings, these calls fail with "binding KV: not available on this host", as `env.KV` would be undefined on the TS runtime.
