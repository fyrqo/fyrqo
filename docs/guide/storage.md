---
title: Storage
description: ctx.kv, ctx.db and ctx.files, a key-value store, SQL database and file store with the same API on both runtimes, from SQLite and a folder to Cloudflare KV, D1 and R2.
section: Data & server
order: 11
---

# Storage

Every loader, action, endpoint and hook gets `ctx.kv` and `ctx.db`. The code is the same on the TS and Rust runtimes; the driver is an [option](/docs/config).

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

- `get(key)` returns `{ body, size, type?, etag }` or `null`; `put(key, body, { type })` takes a string, bytes or a stream; `delete(key)`; `list(prefix)` returns the keys, sorted.
- Keys are paths like `avatars/ann.png`; `..` and absolute paths are refused.

| Driver | Where |
| --- | --- |
| `r2` | Cloudflare Workers (`binding`). Streams are read into memory before upload (R2 needs the length): for very large uploads, use the R2 binding directly through `ctx.platform.env` |
| `fs` | Bun, Node, Deno (`path`, default `.data/files`) |

```ts title="fyrqo.config.ts"
export default defineConfig({
  data: { files: { driver: 'r2', binding: 'FILES' } },
})
```

`ctx.files` is off unless configured. The Rust runtime gets it in a later release; until then a portable app that uses it reports where.
