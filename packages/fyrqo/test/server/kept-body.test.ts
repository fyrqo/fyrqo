/** What comes back of an answer that was kept: the same bytes and the same type, from memory and from a store of JSON. */
import { describe, expect, test } from 'bun:test'
import type { EndpointModule, RouteDef } from '#router'
// As a Bun server loads it.
import '../../src/serve/hosts/bun-responses.ts'
import { kvCache, memoryKv } from '../../src/data/index.ts'
import { type CacheStore, memoryCache } from '../../src/server/cache.ts'
import { createHandler } from '../../src/server/index.ts'

const NO_TEXT = new Uint8Array([0, 200, 255, 254, 65])
const MARKED = new Uint8Array([0xef, 0xbb, 0xbf, 97, 44, 98])
const encode = (text: string) => new TextEncoder().encode(text)
const stream = (bytes: Uint8Array) =>
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(bytes)
        c.close()
      },
    }),
  )
const typed = (bytes: Uint8Array<ArrayBuffer>, type: string) =>
  new Response(bytes, { headers: { 'content-type': type } })

/** Whether a copy of each may be kept. */
const KINDS: Record<string, { make: () => Response; kept: boolean }> = {
  bytes: { make: () => new Response(NO_TEXT), kept: false },
  stream: { make: () => stream(NO_TEXT), kept: false },
  // A text in another encoding than the one a copy is kept in.
  latin: {
    make: () => typed(new Uint8Array([71, 114, 252, 223, 101]), 'text/plain; charset=iso-8859-1'),
    kept: false,
  },
  text: { make: () => new Response('plain ☕'), kept: true },
  textStream: { make: () => stream(encode('plain ☕')), kept: true },
  empty: { make: () => new Response(''), kept: true },
  // A table for a spreadsheet, which knows by the mark at its start that it is UTF-8.
  marked: { make: () => typed(MARKED, 'text/csv'), kept: true },
}

/** Workers KV, whose values are text. */
function workersKv(): CacheStore {
  const kept = new Map<string, string>()
  const kv = {
    get: async (key: string) => kept.get(key) ?? null,
    put: async (key: string, value: string) => void kept.set(key, value),
    delete: async (key: string) => void kept.delete(key),
    list: async () => ({ keys: [...kept.keys()].map((name) => ({ name })), list_complete: true }),
  }
  return kvCache(() => ({ KV: kv }), 'KV', { prefix: 'cache:' })
}

/** Serves `endpoint` of each kind at `/<kind>`: only on the wire Bun says which type an answer has. */
function served(endpoint: (make: () => Response) => EndpointModule, options = {}) {
  const routes = Object.entries(KINDS).map(
    ([kind, { make }]): RouteDef => ({
      id: `/${kind}`,
      pattern: `/${kind}`,
      layouts: [],
      endpoint: endpoint(make),
    }),
  )
  const handler = createHandler({ routes, manifest: { islands: {}, loader: '' }, options })
  const kv = memoryKv()
  return Bun.serve({ port: 0, fetch: (request) => handler(request, { kv }) })
}

const seen = async (answer: Response) => ({
  type: answer.headers.get('content-type'),
  body: [...new Uint8Array(await answer.arrayBuffer())],
})

describe.each([
  ['memory', memoryCache],
  ['Workers KV', workersKv],
])('a copy of an endpoint in %s', (_, store) => {
  test.each(Object.entries(KINDS))('%s', async (kind, { kept }) => {
    await using plain = served((GET) => ({ GET }))
    await using cached = served((GET) => ({ GET, revalidate: 60 }), { cache: { store: store() } })
    const expected = await seen(await fetch(new URL(kind, plain.url)))
    const states: (string | null)[] = []
    for (let i = 0; i < 3; i++) {
      const answer = await fetch(new URL(kind, cached.url))
      states.push(answer.headers.get('x-fyrqo-cache'))
      expect(await seen(answer)).toEqual(expected)
    }
    expect(states).toEqual(kept ? ['MISS', 'HIT', 'HIT'] : [null, null, null])
  })
})

test('the answer to a request that is sent again has the bytes and the type of the first', async () => {
  await using server = served((POST) => ({ POST, idempotent: { ttl: 60 } }))
  for (const kind of ['bytes', 'latin', 'text', 'empty', 'marked']) {
    const send = () =>
      fetch(new URL(kind, server.url), { method: 'POST', headers: { 'idempotency-key': kind } })
    const [first, second] = [await send(), await send()]
    expect(second.headers.get('idempotency-replayed')).toBe('true')
    expect(await seen(second)).toEqual(await seen(first))
  }
})
