/** Which answers a server watches for a body that breaks half-way. */
import { expect, test } from 'bun:test'
import { watchBody } from '../../src/server/platform.ts'

const watched = (response: Response): boolean => {
  let asked = false
  watchBody({ watchBody: () => (asked = true) }, response, () => {})
  return asked
}

test('a stream is watched, whatever type it has; what `Response.json` made is whole', () => {
  const stream = () => new ReadableStream({ pull: (c) => c.error(new Error('broke')) })
  expect(watched(new Response(stream()))).toBe(true)
  for (const type of ['application/json', 'application/json; charset=utf-8', 'text/plain'])
    expect(watched(new Response(stream(), { headers: { 'content-type': type } }))).toBe(true)
  expect(watched(Response.json({ ok: true }))).toBe(false)
  expect(watched(new Response(null, { status: 204 }))).toBe(false)
})
