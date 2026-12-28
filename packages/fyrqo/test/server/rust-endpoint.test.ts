/**
 * What the TypeScript server hands to a Rust endpoint, and what it does with the reply (RFC 0045 §8). The crate is a
 * stand-in here: `crates/fyrqo/tests/endpoint.rs` tests the real other side, `e2e/rust-endpoints.test.ts` both.
 */
import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import type { PageModule, RequestContext } from '../../src/router/index.ts'
import { createHandler } from '../../src/server/handler.ts'
import { json } from '../../src/server/index.ts'
import { definePlugin, pluginHost, serverLifecycle } from '../../src/server/plugins.ts'
import { callRustEndpoint, type RustReply, visitorArgs } from '../../src/server/rust-endpoint.ts'

type Given = Record<string, unknown> & { lost: Record<string, string> }
/** The calls the crate got: the name, and the arguments. */
const calls: [string, unknown[]][] = []
const given = (): Given => JSON.parse(JSON.stringify(calls.at(-1)?.[1][0]))
const errors = spyOn(console, 'error').mockImplementation(() => {})
afterEach(() => {
  calls.length = 0
  errors.mockClear()
})

const host = { clientAddress: '203.0.113.7', env: { FYRQO_TEST_ENDPOINT: 'k'.repeat(32) } }

/** An app whose `/item` is an endpoint of a crate that answers with `reply`. */
function app(
  reply: RustReply | Error,
  {
    locals,
    page,
    takes = true,
    args = [7],
  }: { locals?: object; page?: PageModule; takes?: boolean; args?: unknown[] } = {},
) {
  const run = async (name: string, args: unknown[]) => {
    calls.push([name, args])
    if (reply instanceof Error) throw reply
    return reply
  }
  const ask = async (ctx: RequestContext) =>
    callRustEndpoint(run, 'crate.item$request', takes, ctx, visitorArgs('item', args, 1))
  const routes = [
    {
      id: '/item/[id]',
      pattern: '/item/[id]',
      layouts: [],
      endpoint: { GET: async (ctx: RequestContext) => json(await ask(ctx)) },
    },
    {
      id: '/kept',
      pattern: '/kept',
      layouts: [],
      page: {
        revalidate: 60,
        loader: async (ctx: RequestContext) => ({ value: await ask(ctx) }),
        default: () => null,
        ...page,
      },
    },
  ]
  const derived = { tenant: 'north', clock: () => 1 }
  return createHandler({
    manifest: { islands: {}, loader: '' },
    lifecycle: serverLifecycle,
    routes,
    ...(locals ? { hooks: { before: [() => ({ locals })] } } : {}),
    plugins: pluginHost([definePlugin({ name: 'tenant', derive: () => derived })], routes),
    options: {
      builtins: [],
      session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_ENDPOINT' },
      trustedOrigins: [],
      dev: false,
    },
  })
}
const get = (handler: ReturnType<typeof app>, headers: Record<string, string> = {}) =>
  handler(new Request('https://shop.example/item/7?a=1', { headers }), host)

describe('what crosses', () => {
  test('the request, as a function in TypeScript has it', async () => {
    const answer = await get(app({ value: 'ok' }, { locals: { user: { id: 1 } } }), { 'x-a': 'b' })
    expect([answer.status, await answer.json()]).toEqual([200, 'ok'])
    expect(calls.at(-1)?.[0]).toBe('crate.item$request')
    expect(calls.at(-1)?.[1][1]).toBe(7)
    expect(given()).toMatchObject({
      method: 'GET',
      url: 'https://shop.example/item/7?a=1',
      headers: [['x-a', 'b']],
      params: { id: '7' },
      route: '/item/[id]',
      locals: { user: { id: 1 } },
      derived: { tenant: 'north' },
      requestId: expect.any(String),
      client: '203.0.113.7',
      session: { isNew: true, data: {} },
    })
    // To hand the session over is no use of it: the answer stays one for everybody.
    expect(answer.headers.get('cache-control')).toBeNull()
    expect(answer.headers.get('set-cookie')).toBeNull()
  })

  test('nothing of it, for a function that does not take it', async () => {
    await get(app({ value: 'ok' }, { takes: false }))
    expect(calls.at(-1)?.[1]).toEqual([null, 7])
  })

  test('a value without a JSON form is named, never left out in silence', async () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    class Pool {}
    const locals = {
      when: new Date(0),
      list: [1, { a: null }],
      pool: new Pool(),
      map: new Map(),
      find: () => 1,
      big: 1n,
      none: Number.NaN,
      deep: { user: { roles: new Set() } },
      cyclic,
    }
    await get(app({ value: 1 }, { locals }))
    expect(given().locals).toEqual({ when: '1970-01-01T00:00:00.000Z', list: [1, { a: null }] })
    expect(given().lost).toEqual({
      'ctx.locals.pool': 'is of the class Pool',
      'ctx.locals.map': 'is of the class Map',
      'ctx.locals.find': 'is a function',
      'ctx.locals.big': 'is a bigint',
      'ctx.locals.none': 'is NaN',
      'ctx.locals.deep': 'has `user`, which is of the class Set,',
      'ctx.locals.cyclic': 'has `self`, which is nested deeper than 100 levels,',
      'ctx.clock': 'is a function',
    })
  })

  test('nothing of a visitor, in the render that everybody gets', async () => {
    const handler = app({ value: 'ok' }, { locals: { user: 'ada' } })
    const request = new Request('https://shop.example/kept', {
      headers: { cookie: 'sid=1', 'x-a': 'b', accept: 'text/html' },
    })
    expect((await handler(request, host)).status).toBe(200)
    const { headers } = given()
    expect(JSON.stringify(headers)).not.toMatch(/cookie|x-a/)
    expect(given()).toMatchObject({
      locals: {},
      session: expect.stringContaining('ctx.session'),
    })
    expect(given().client).toBeUndefined()
  })
})

describe('what comes back', () => {
  test('is done to the request, also before an error', async () => {
    const all: RustReply['calls'] = [
      ['cookies'],
      ['header', 'x-made', 'Köln'],
      ['header', 'set-cookie', 'a=1; Path=/'],
      ['header', 'set-cookie', 'b=2; Path=/'],
      ['set', 'user', 'ada'],
      ['regenerate'],
    ]
    for (const [reply, status] of [
      [{ value: 'ok' }, 200],
      [{ thrown: { status: 404, message: 'No such item' } }, 404],
      [{ thrown: { message: 'db.internal' } }, 500],
    ] as const) {
      const answer = await get(app({ calls: all, ...reply }), { cookie: 'x=1' })
      expect(answer.status).toBe(status)
      expect(answer.headers.get('x-made')).toBe('Köln')
      const names = answer.headers.getSetCookie().map((line) => line.split('=')[0])
      expect(names).toEqual(['a', 'b', 'sid'])
      expect(answer.headers.get('cache-control')).toContain('private')
      expect(await answer.text()).not.toContain('db.internal')
    }
    expect(errors.mock.calls.flat().join()).toContain('db.internal')
  })

  test('locals are set and taken away', async () => {
    const reply: RustReply = {
      value: 1,
      calls: [
        ['local', 'made', { a: 1 }],
        ['local', 'user'],
      ],
    }
    const locals = { user: 'ada', kept: true }
    const run = async () => reply
    let seen: unknown
    const routes = [
      {
        id: '/item/[id]',
        pattern: '/item/[id]',
        layouts: [],
        endpoint: {
          GET: async (ctx: RequestContext) => {
            await callRustEndpoint(run, 'crate.item$request', true, ctx, [])
            seen = { ...ctx.locals }
            return json(1)
          },
        },
      },
    ]
    const handler = createHandler({
      manifest: { islands: {}, loader: '' },
      lifecycle: serverLifecycle,
      routes,
      hooks: { before: [() => ({ locals })] },
    })
    await get(handler)
    expect(seen).toEqual({ made: { a: 1 }, kept: true })
  })

  test('a Response is the answer as the function made it', async () => {
    const response = { status: 418, headers: [['x-a', 'b']] as [string, string][], body: 'tea' }
    const text = await get(app({ thrown: { response } }))
    expect([text.status, text.headers.get('x-a'), await text.text()]).toEqual([418, 'b', 'tea'])
    // The function gave no type, so none is made up.
    expect(text.headers.get('content-type')).toBeNull()
    const bytes = await get(
      app({ thrown: { response: { ...response, body: 'ÿ\u0000', binary: true } } }),
    )
    expect(new Uint8Array(await bytes.arrayBuffer())).toEqual(new Uint8Array([255, 0]))
    const none = await get(app({ thrown: { response: { ...response, status: 303, body: null } } }))
    expect([none.status, await none.text()]).toEqual([303, ''])
  })
})

test('a body that only JavaScript reads is a mistake of the visitor, any other failure is one of the server', async () => {
  const message = 'lone leading surrogate'
  for (const reply of [new Error(message), { thrown: { message } }]) {
    for (const body of [{ name: 'a\ud83c' }, [['\udc00']], { '\ud83c': 1 }, { n: [Infinity] }]) {
      const answer = await get(app(reply, { args: [body] }))
      expect([answer.status, (await answer.json()).errors]).toEqual([
        400,
        [{ path: '/body', message: 'Invalid JSON' }],
      ])
    }
    for (const body of [{ name: '🎉' }, { big: new Map([[1, 2]]) }])
      expect((await get(app(reply, { args: [body] }))).status).toBe(500)
  }
})
