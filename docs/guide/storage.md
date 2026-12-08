---
title: Storage
description: ctx.kv and ctx.db, a key-value store and SQL database with the same API on both runtimes, from SQLite to Cloudflare KV and D1.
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
