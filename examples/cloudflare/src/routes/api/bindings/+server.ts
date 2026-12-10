import { json, type RequestContext } from 'fyrqo/server'

/** The bindings this route uses (in an app, `fyrqo sync` types `ctx.platform.env` itself). */
interface Bound {
  env: {
    GREETING: string
    SECRET: string
    KV: {
      get(key: string, type?: 'json'): Promise<unknown>
      put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
      delete(key: string): Promise<void>
    }
    DB: { prepare(sql: string): Statement }
    FILES: {
      get(key: string): Promise<{ text(): Promise<string> } | null>
      put(
        key: string,
        body: string,
        options?: { httpMetadata?: { contentType?: string } },
      ): Promise<unknown>
      head(key: string): Promise<{ size: number } | null>
      delete(key: string): Promise<void>
    }
  }
}
interface Statement {
  bind(...values: unknown[]): Statement
  first(): Promise<unknown>
  run(): Promise<unknown>
}

/** Every portable binding call (RFC 0003 §7): the same answer on the TS and Rust runtimes. */
export async function GET(ctx: RequestContext) {
  const greeting = (ctx.platform as unknown as Bound).env.GREETING
  const secret = (ctx.platform as unknown as Bound).env.SECRET
  await (ctx.platform as unknown as Bound).env.KV.put('greeting', 'hello', { expirationTtl: 60 })
  const kv = await (ctx.platform as unknown as Bound).env.KV.get('greeting')
  await (ctx.platform as unknown as Bound).env.KV.put('doc', '{"n":1}')
  const doc = await (ctx.platform as unknown as Bound).env.KV.get('doc', 'json')
  await (ctx.platform as unknown as Bound).env.KV.delete('doc')
  await (ctx.platform as unknown as Bound).env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS items (name TEXT)',
  ).run()
  await (ctx.platform as unknown as Bound).env.DB.prepare('INSERT INTO items (name) VALUES (?)')
    .bind('a')
    .run()
  const count = await (ctx.platform as unknown as Bound).env.DB.prepare(
    'SELECT count(*) AS n FROM items',
  ).first()
  await (ctx.platform as unknown as Bound).env.FILES.put('hello.txt', 'from r2', {
    httpMetadata: { contentType: 'text/plain' },
  })
  const r2 = await (await (ctx.platform as unknown as Bound).env.FILES.get('hello.txt'))?.text()
  const head = await (ctx.platform as unknown as Bound).env.FILES.head('hello.txt')
  await (ctx.platform as unknown as Bound).env.FILES.delete('hello.txt')
  await ctx.files.put('notes/a.txt', 'from ctx.files', { type: 'text/plain' })
  const file = await (await ctx.files.get('notes/a.txt'))?.text()
  const files = await ctx.files.list('notes/')
  return json({ greeting, secret, kv, doc, count, r2, head, file, files })
}
