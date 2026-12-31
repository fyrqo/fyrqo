/** Which answers a server watches for a body that breaks half-way: those that can. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { madeOf, noteResponses } from '#config/made'
import { watchBody } from '../../src/server/platform.ts'

const before = globalThis.Response
let undo = (): void => {}
beforeAll(() => {
  undo = noteResponses()
})
afterAll(() => undo())

const watched = (response: Response): boolean => {
  let asked = false
  watchBody({ watchBody: () => (asked = true) }, response, () => {})
  return asked
}
const stream = () => new ReadableStream({ pull: (c) => c.error(new Error('broke')) })

test('a stream is watched, whatever type it has', () => {
  expect(watched(new Response(stream()))).toBe(true)
  for (const type of ['application/json', 'application/json; charset=utf-8', 'text/plain'])
    expect(watched(new Response(stream(), { headers: { 'content-type': type } }))).toBe(true)
})

test('what is all there is not, and stays as it is', async () => {
  class Own extends Response {}
  const whole = {
    text: new Response('a'),
    own: new Own('a'),
    bytes: new Response(new Uint8Array([97])),
    blob: new Response(new Blob(['a'])),
    json: Response.json('a'),
    none: new Response(null, { status: 204 }),
  }
  for (const response of Object.values(whole)) expect(watched(response)).toBe(false)
  expect(whole.own).toBeInstanceOf(Own)
  expect(madeOf(whole.blob)).toBeInstanceOf(Blob)
  expect(await whole.text.text()).toBe('a')
})

test('what `fetch` gave is watched', async () => {
  await using server = Bun.serve({ port: 0, fetch: () => new Response('a') })
  const given = await fetch(server.url)
  expect(given).toBeInstanceOf(Response)
  expect(watched(given)).toBe(true)
})

test('`Response` stays the class it was', () => {
  expect(Response.name).toBe('Response')
  expect(new Response('a').constructor).toBe(Response)
  expect(Response.prototype).toBe(before.prototype)
  expect(Response.error().type).toBe('error')
  expect(Response.redirect('https://a.test/').status).toBe(302)
  expect(() => Reflect.apply(Response, undefined, ['a'])).toThrow(TypeError)
  const once = Response
  noteResponses()
  expect(Response).toBe(once)
})

test('a copy of an answer is made of the same', async () => {
  const first = new Response('a', { headers: { 'x-a': '1' } })
  const copy = new Response(first.body, first)
  expect(madeOf(copy)).toBe('a')
  expect(await copy.text()).toBe('a')
  const other = new Response('b')
  expect(madeOf(new Response(other.body, new Response('c')))).toBeUndefined()
  expect(madeOf(new Response(stream(), new Response('c')))).toBeUndefined()
})
