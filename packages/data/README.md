# @fyrqo/data

`ctx.kv` and `ctx.db` for Fyrqo: key-value and SQL storage that behaves the same on the TS and Rust runtimes. Route code never talks to a driver directly, so switching from SQLite in development to Cloudflare D1 and KV in production is a config change.

```ts
// src/routes/api/notes/+server.ts
export async function GET(ctx: RequestContext) {
  const notes = await ctx.db.query('SELECT id, text FROM notes ORDER BY id')
  const views = ((await ctx.kv.get<number>('notes:views')) ?? 0) + 1
  await ctx.kv.set('notes:views', views, { ttl: 3600 })
  return json({ notes, views })
}
```

```ts
// fyrqo.config.ts
export default defineConfig({
  data: {
    kv: { driver: 'cloudflare-kv', binding: 'KV' },
    db: { driver: 'd1', binding: 'DB' },
  },
})
```

Drivers:
- **Key-value:** memory, SQLite, Cloudflare KV.
- **SQL:** SQLite and Cloudflare D1.

Docs: https://fyrqo.com/docs/storage
