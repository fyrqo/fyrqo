import { expect, test } from 'bun:test'
import { createHandler } from '#server'
import { apiDts, openapiDocument, route, s } from '../../src/openapi/index.ts'
import { multipart } from '../../src/openapi/multipart.ts'

const body = s
  .object({ photo: s.file({ maxBytes: 32, types: ['image/png'] }), n: s.integer() })
  .strict()
const POST = route({ body }, async (_, { body: { photo, n } }) =>
  Response.json({ name: photo.name, type: photo.type, text: await photo.text(), n }),
)
const routes = [{ id: '', pattern: '/', layouts: [], endpoint: { POST } }] as const
const handler = createHandler({
  routes: [{ ...routes[0], layouts: [] }],
  manifest: { islands: {}, loader: '' },
})
const send = (body: BodyInit, headers?: HeadersInit) =>
  handler(new Request('https://test/', { method: 'POST', body, ...(headers && { headers }) }))
const head =
  '--b\r\nContent-Disposition: form-data; name="photo"; filename="a;b"\r\nContent-Type: IMAGE/PNG\r\n\r\n'
const headers = { 'content-type': 'multipart/form-data; boundary="b"' }
const bytes = (data: string) => new TextEncoder().encode(data)
test('route reads a file and coerces scalar fields, even with split delimiters and similar binary data', async () => {
  const binary = 'a\r\n--b?ok\u0000b'
  const data = bytes(
    `${head + binary}\r\n--b\r\nContent-Disposition: form-data; name="n"\r\n\r\n5\r\n--b--\r\n`,
  )
  const response = await send(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const byte of data) controller.enqueue(Uint8Array.of(byte))
        controller.close()
      },
    }),
    headers,
  )
  expect(await response.json()).toEqual({ name: 'a;b', type: 'image/png', text: binary, n: 5 })
  const form = new FormData()
  form.set('n', '7')
  form.set('photo', new File(['ok'], 'image.png', { type: 'image/png' }))
  expect(await (await send(form)).json()).toEqual({
    name: 'image.png',
    type: 'image/png',
    text: 'ok',
    n: 7,
  })
  const doc = openapiDocument([{ ...routes[0], layouts: [] }], {
    info: { title: 'files', version: '1' },
  })
  expect(JSON.stringify(doc)).toContain('multipart/form-data')
  expect(apiDts(doc)).toContain('Blob')
})
test('file checks compare media types without parameters and preserve the declared type', async () => {
  const POST = route(
    { body: s.object({ photo: s.file({ types: ['text/plain'] }) }) },
    (_, { body }) => Response.json({ type: body.photo.type }),
  )
  const handle = createHandler({
    routes: [{ id: '', pattern: '/', layouts: [], endpoint: { POST } }],
    manifest: { loader: '', islands: {} },
  })
  for (const type of ['text/plain', 'TEXT/PLAIN; charset=utf-8', 'text/plainx; charset=utf-8']) {
    const body = `${head.replace('IMAGE/PNG', type)}ok\r\n--b--\r\n`
    const r = await handle(new Request('https://test/', { method: 'POST', headers, body }))
    if (type.startsWith('text/plainx')) expect(r.status).toBe(400)
    else expect(await r.json()).toEqual({ type: type.toLowerCase() })
  }
})

test('the server refuses malformed multipart, duplicates, type and size violations, JSON impostors and invalid config', async () => {
  for (const invalid of [
    head,
    `${head + 'x'.repeat(33)}\r\n--b--`,
    `${head}ok\r\n${head}evil\r\n--b--`,
    `${head.replace('IMAGE/PNG', 'text/plain')}bad\r\n--b--`,
  ]) {
    const r = await send(invalid, headers)
    expect(r.status).toBe(400)
    expect(await r.text()).toContain('/body')
  }
  expect(
    (
      await send(JSON.stringify({ photo: { size: 3, type: 'image/png' }, n: 1 }), {
        'content-type': 'application/json',
      })
    ).status,
  ).toBe(400)
  expect(() => s.file({ maxBytes: -1 })).toThrow()
  expect(() => s.file({ types: ['*/png'] })).toThrow()
  expect(s.file().nullable().parse(null)).toBe(null)
  expect(() => s.file({ maxBytes: 0 }).parse(new File(['a'], 'a'))).toThrow('At most 0 bytes')
})
test('an oversized upload cancels upstream without reading the next body chunk', async () => {
  let cancelled = false,
    reads = 0
  const body = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        reads++
        if (reads === 1) c.enqueue(bytes(`${head}1234`))
        else if (reads === 2) c.enqueue(bytes('5'))
        else c.error(new Error('read beyond limit'))
      },
      cancel() {
        cancelled = true
      },
    },
    { highWaterMark: 0 },
  )
  const result = await multipart(
    new Request('https://t/', { method: 'POST', body, headers }),
    new Map([['photo', { maxBytes: 4 }]]),
  )
  expect(result.error).toEqual({ path: '/body/photo', message: 'At most 4 bytes' })
  expect(reads).toBe(2)
  expect(cancelled).toBe(true)
})

test('a form of nothing but line breaks costs about what the platform takes to read it', async () => {
  const text = '\r\n'.repeat(1 << 22)
  const form = `${head}${text}\r\n--b--\r\n`
  const request = () => new Request('https://t/', { method: 'POST', body: form, headers })
  const time = async (read: () => Promise<unknown>) => {
    const start = performance.now()
    await read()
    return performance.now() - start
  }
  const read = () => multipart(request(), new Map([['photo', {}]]))
  const platform = Math.min(
    ...[await time(() => request().formData()), await time(() => request().formData())],
  )
  const own = Math.min(...[await time(read), await time(read), await time(read)])
  const { value } = await read()
  expect(await (Reflect.get(Object(value), 'photo') as File).text()).toBe(text)
  // It took more than a hundred times as long when each line break was copied by itself.
  expect(own).toBeLessThan(platform * 40 + 50)
})

test('literal filename backslashes and carriage returns survive multipart decoding', async () => {
  const text = '\r'.repeat(16)
  const data = bytes(
    `${head.replace('a;b', 'a\\b') + text}\r\n--b\r\nContent-Disposition: form-data; name="n"\r\n\r\n5\r\n--b--\r\n`,
  )
  expect(await (await send(data, headers)).json()).toMatchObject({ name: 'a\\b', text })
})
