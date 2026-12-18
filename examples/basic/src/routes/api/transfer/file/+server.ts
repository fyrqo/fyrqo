import { file, route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'

export const GET = () =>
  file(new Response('abcdef'), { range: true, etag: '"v1"', lastModified: 0 })

export const POST = route(
  {
    body: s.object({ note: s.file({ maxBytes: 16, types: ['text/plain'] }) }),
  },
  async (_ctx, { body }) =>
    json({ name: body.note.name, type: body.note.type, text: await body.note.text() }),
)
