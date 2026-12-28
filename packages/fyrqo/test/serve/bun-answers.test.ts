/** What the server on Bun looks at before an answer goes out, and which answers it sends as a file of Bun's. */
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeFiles } from '../../src/serve/files.ts'
import { serveBun, withBunFile } from '../../src/serve/hosts/bun.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-answers-'))
const text = 'fyrqo'.repeat(60_000)
writeFileSync(join(dir, 'large.txt'), text)

/** A plain answer, and how often its body was looked at. */
let looks = 0
const plain = (): Response => {
  const answer = new Response('{"hello":"world"}')
  const { get } = Object.getOwnPropertyDescriptor(Response.prototype, 'body') ?? {}
  return Object.defineProperty(answer, 'body', {
    get() {
      looks++
      return get?.call(answer)
    },
  })
}
const large = async (): Promise<Response> => {
  const file = await nodeFiles.open(join(dir, 'large.txt'))
  return new Response(await file?.body(0, text.length - 1))
}

const server = await serveBun(
  async (request) => {
    if (new URL(request.url).pathname !== '/again') return plain()
    // As a hook or the compression makes an answer anew, with a header more.
    const answer = await large()
    return new Response(answer.body, { headers: { 'x-own': '1' } })
  },
  { port: 0, host: '127.0.0.1', static: { dir } },
)
afterAll(async () => {
  await server.stop()
  rmSync(dir, { recursive: true, force: true })
})

test('the body of a plain answer is left alone: to look at it costs as much as the answer', async () => {
  // Also after a file has gone out.
  expect(await (await fetch(new URL('/large.txt', server.url))).text()).toBe(text)
  looks = 0
  for (let i = 0; i < 5; i++)
    expect(await (await fetch(new URL('/', server.url))).text()).toBe('{"hello":"world"}')
  expect(looks).toBe(0)
})

test('an answer that was made anew around the stream of a file still goes out as one, with its length', async () => {
  const copy = new Response((await large()).body, { status: 203, headers: { 'x-own': '1' } })
  const sent = withBunFile(copy)
  expect(sent).not.toBe(copy)
  expect([sent.status, sent.headers.get('x-own')]).toEqual([203, '1'])

  const answer = await fetch(new URL('/again', server.url))
  expect(answer.headers.get('content-length')).toBe(String(text.length))
  expect(answer.headers.get('x-own')).toBe('1')
  expect(await answer.text()).toBe(text)
})
