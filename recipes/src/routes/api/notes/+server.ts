import { route, s, type as trusted } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
import type { Generated, Selectable } from 'kysely'
import type { NoteModel } from '#generated/models/models/Note.ts'
import { newNote } from '#generated/note-schema.ts'

type Row = Selectable<{ id: Generated<number>; title: string }>
const table = 'CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, title TEXT NOT NULL)'
const note = s.object({ id: s.integer(), title: s.string() })

export const POST = route({ body: newNote, responses: { 200: note } }, async (ctx, { body }) => {
  await ctx.db.run(table)
  const result = await ctx.db.run('INSERT INTO notes (title) VALUES (?)', [body.title])
  const row: NoteModel = { id: Number(result.lastInsertRowid), title: body.title }
  return json(row)
})

// Trusted, database-derived response only. Choose s.array(note) for a documented response schema.
export const GET = route({ responses: { 200: trusted<Row[]>() } }, async (ctx) => {
  await ctx.db.run(table)
  const rows = await ctx.db.query<Row>('SELECT id, title FROM notes ORDER BY id')
  return json(rows)
})
