/** The `Content-Type` of what an endpoint makes a `Response` of, as Bun sends it: also on Bun 1.4 (`bun-responses.ts`). */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { endProcesses, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

const source = (file: string): string => JSON.stringify(join(import.meta.dir, '../../src', file))

const LONG = 'plain ☕ '.repeat(400)

/** Endpoints for each kind of body, at `/<kind>`, and at `/kept/<kind>` behind the response cache. */
const app = (options: Record<string, unknown>): string => `await (async () => {
  const { createHandler } = await import(${source('server/handler.ts')})
  class Own extends Response {}
  const form = () => {
    const fields = new FormData()
    fields.set('a', 'b')
    return new Response(fields)
  }
  const stream = (pull) => new Response(new ReadableStream({ pull }))
  const text = ${JSON.stringify(LONG)}
  const kinds = {
    text: () => new Response(text),
    own: () => new Own(text),
    copy: () => new Response(text).clone(),
    typed: () => new Response(text, { headers: { 'content-type': 'text/csv' } }),
    blob: () => new Response(new Blob([text], { type: 'text/csv' })),
    params: () => new Response(new URLSearchParams({ a: 'b' })),
    form,
    bytes: () => new Response(new TextEncoder().encode(text)),
    json: () => Response.json({ text }),
    stream: () => stream((c) => { c.enqueue(new TextEncoder().encode(text)); c.close() }),
    broken: () => stream(async (c) => {
      c.enqueue(new Uint8Array(1))
      await sleep(20)
      throw new Error('the database is gone')
    }),
  }
  const route = (id, endpoint) => ({
    id,
    pattern: id,
    segments: id.slice(1).split('/').map((value) => ({ kind: 'static', value })),
    layouts: [],
    endpoint,
  })
  return createHandler({
    manifest: { islands: {}, loader: '' },
    options: ${JSON.stringify(options)},
    hooks: {
      handleError: ({ error, where }) => console.log(['heard', where, String(error)].join(' ')),
    },
    routes: Object.entries(kinds).flatMap(([kind, make]) => [
      route('/' + kind, { GET: make, POST: make }),
      route('/kept/' + kind, { GET: make, revalidate: 30 }),
    ]),
  })
})()`

const TYPES: Record<string, string | null> = {
  text: 'text/plain;charset=utf-8',
  own: 'text/plain;charset=utf-8',
  copy: 'text/plain;charset=utf-8',
  typed: 'text/csv',
  blob: 'text/csv',
  params: 'application/x-www-form-urlencoded;charset=UTF-8',
  form: 'multipart/form-data',
  bytes: 'application/octet-stream',
  json: 'application/json;charset=utf-8',
  stream: null,
}

const ORIGIN = 'https://app.example.com'
const compress = `compress: (await import(${source('serve/compress.ts')})).compressor, compression: true`

test.each([
  ['alone', {}, ''],
  ['with etag', { etag: true }, ''],
  ['with cors', { cors: { origins: [ORIGIN] } }, ''],
  ['with compression', {}, compress],
  ['with all of them', { etag: true, cors: { origins: [ORIGIN] } }, compress],
])(
  'every kind of body has its type %s',
  async (_, options, code) => {
    const server = await serveProcess('bun', app(options), { workers: 1 }, { code })
    expect((await server.pids(1)).size).toBe(1)
    const ask = async (path: string, method = 'GET') => {
      const headers = 'cors' in options ? { origin: ORIGIN } : undefined
      const answer = await fetch(server.url + path, { method, ...(headers && { headers }) })
      const type = answer.headers.get('content-type')
      return { type: type?.split('; boundary')[0] ?? null, answer, text: await answer.text() }
    }
    for (const method of ['GET', 'POST']) {
      const types: Record<string, string | null> = {}
      for (const kind of Object.keys(TYPES)) types[kind] = (await ask(`/${kind}`, method)).type
      expect(types).toEqual(TYPES)
    }
    for (const kind of ['text', 'own', 'typed', 'blob'])
      for (const state of ['MISS', 'HIT']) {
        const { type, answer, text } = await ask(`/kept/${kind}`)
        expect([kind, answer.headers.get('x-fyrqo-cache'), type, text]).toEqual([
          kind,
          state,
          TYPES[kind] ?? null,
          LONG,
        ])
      }
    // One without a type that breaks half-way is told of all the same.
    expect(ask('/broken')).rejects.toThrow()
    expect(await until(() => server.log().includes('heard stream Error: the database'), 5000)).toBe(
      true,
    )
  },
  30_000,
)
