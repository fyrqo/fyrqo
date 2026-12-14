import { error, json, type RequestContext } from 'fyrqo/server'

const SCHEMA = 'CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)'

/** Notes in SQLite (`ctx.db`) with a view counter (`ctx.kv`): the same code on both runtimes. */
/** A retried POST with the same `Idempotency-Key` adds no second note. */
export const idempotent = {}

export async function GET(ctx: RequestContext) {
  await ctx.db.run(SCHEMA)
  const notes = await ctx.db.query('SELECT id, text FROM notes ORDER BY id')
  const views = ((await ctx.kv.get<number>('notes:views')) ?? 0) + 1
  await ctx.kv.set('notes:views', views, { ttl: 3600 })
  return json({ notes, views })
}

export async function POST(ctx: RequestContext) {
  let body: { text?: unknown }
  try {
    body = await ctx.request.json()
  } catch {
    throw error(400, 'Send JSON: { "text": "..." }')
  }
  if (typeof body.text !== 'string' || body.text.trim() === '')
    throw error(400, '`text` is required')
  await ctx.db.run(SCHEMA)
  const r = await ctx.db.run('INSERT INTO notes (text) VALUES (?)', [body.text.trim()])
  return json({ id: r.lastInsertRowid }, { status: 201 })
}
