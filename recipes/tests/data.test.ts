import { expect, expectTypeOf, test } from 'bun:test'
import type { InferSource } from 'fyrqo/openapi'
import { loadApp, testClient } from 'fyrqo/test'
import type { NoteModel } from '#generated/models/models/Note.ts'
import type { newNote } from '#generated/note-schema.ts'
import type { typebox, valibot, zod } from '../src/drizzle.ts'

type Draft = Pick<NoteModel, 'title'>
expectTypeOf<InferSource<typeof newNote>>().toEqualTypeOf<Draft>()
expectTypeOf<InferSource<typeof zod>>().toEqualTypeOf<Draft>()
expectTypeOf<InferSource<typeof valibot>>().toEqualTypeOf<Draft>()
expectTypeOf<InferSource<typeof typebox>>().toEqualTypeOf<Draft>()

test('SQL, JSON Schema, Prisma and the three Drizzle providers through the app', async () => {
  await using built = await loadApp()
  const app = testClient(built)
  expect((await app.fetch('/api/restricted')).status).toBe(403)
  const send = (path: string, method: string, value: unknown) =>
    app.fetch(`/api/${path}`, {
      method,
      headers: { 'content-type': 'application/json', origin: 'http://localhost' },
      body: JSON.stringify(value),
    })
  for (const method of ['POST', 'PUT', 'PATCH']) {
    const ok = await send('drizzle', method, { title: ' A ' })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ title: 'A' })
    expect((await send('drizzle', method, { title: 4 })).status).toBe(400)
  }
  for (const bad of [{}, { title: '' }, { title: 'a', id: 3 }])
    expect((await send('notes', 'POST', bad)).status).toBe(400)
  const created = await send('notes', 'POST', { title: 'first' })
  const note = { id: 1, title: 'first' }
  expect(await created.json()).toEqual(note)
  expect(await (await app.fetch('/api/notes')).json()).toEqual([note])
  const doc = await (await app.fetch('/openapi.json')).json()
  for (const verb of ['post', 'put', 'patch']) {
    const body = doc.paths['/api/drizzle'][verb].requestBody
    expect(body.content['application/json'].schema.properties.title.type).toBe('string')
  }
}, 30_000)
