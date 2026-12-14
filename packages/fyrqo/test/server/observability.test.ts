import { describe, expect, test } from 'bun:test'
import type { AuditEvent } from '../../src/router/types.ts'
import type { HandleError } from '../../src/server/handler.ts'
import { createHandler, error } from '../../src/server/handler.ts'

describe('request ids and handleError', () => {
  const seen: Parameters<HandleError>[0][] = []
  const ids: string[] = []
  const handle = createHandler({
    manifest: { islands: {}, loader: '' },
    hooks: {
      handleError: (input) => {
        seen.push(input)
      },
    },
    routes: [
      {
        id: '/boom',
        pattern: '/boom',
        layouts: [],
        endpoint: {
          GET: (ctx) => {
            ids.push(ctx.requestId)
            throw new Error('database down')
          },
        },
      },
      {
        id: '/gone',
        pattern: '/gone',
        layouts: [],
        endpoint: {
          GET: () => {
            throw error(410, 'Gone')
          },
        },
      },
    ],
  })
  const get = (path: string, headers: Record<string, string> = {}, platform?: unknown) =>
    handle(new Request(`http://localhost${path}`, { headers }), platform)

  test('the id: the host’s, a valid X-Request-Id, the traceparent trace id, or a new one', async () => {
    await get('/boom', {}, { requestId: 'host-1' })
    await get('/boom', { 'x-request-id': 'abc.123' })
    await get('/boom', { 'x-request-id': 'bad id\n' })
    await get('/boom', { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' })
    expect(ids.slice(0, 2)).toEqual(['host-1', 'abc.123'])
    expect(ids[2]).toMatch(/^[\da-f-]{36}$/)
    expect(ids[3]).toBe('4bf92f3577b34da6a3ce929d0e0e4736')
  })

  test('a request draws its id only when something reads it, and then keeps it', async () => {
    const reads: string[] = []
    const app = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [
        {
          id: '/quiet',
          pattern: '/quiet',
          layouts: [],
          endpoint: { GET: () => new Response('ok') },
        },
        {
          id: '/read',
          pattern: '/read',
          layouts: [],
          endpoint: {
            GET: (ctx) => {
              reads.push(ctx.requestId, ctx.requestId)
              return new Response('ok')
            },
          },
        },
      ],
    })
    const random = crypto.randomUUID
    let drawn = 0
    crypto.randomUUID = () => {
      drawn++
      return random.call(crypto)
    }
    try {
      await app(new Request('http://localhost/quiet'))
      expect(drawn).toBe(0)
      await app(new Request('http://localhost/read'))
      expect(drawn).toBe(1)
      expect(reads[0]).toMatch(/^[\da-f-]{36}$/)
      expect(reads[1]).toBe(reads[0] ?? '')
    } finally {
      crypto.randomUUID = random
    }
  })

  test('unexpected errors reach handleError with the request; expected ones do not', async () => {
    seen.length = 0
    const res = await get('/boom', { 'x-request-id': 'r-9' })
    expect(res.status).toBe(500)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.status).toBe(500)
    expect(seen[0]?.where).toBe('request')
    expect(seen[0]?.ctx.requestId).toBe('r-9')
    expect(seen[0]?.error).toBeInstanceOf(Error)
    expect((await get('/gone')).status).toBe(410)
    expect(seen).toHaveLength(1)
  })

  test('a failing or slow handleError never changes the answer', async () => {
    const broken = createHandler({
      manifest: { islands: {}, loader: '' },
      hooks: {
        handleError: () => {
          throw new Error('reporter down')
        },
      },
      routes: [
        {
          id: '/x',
          pattern: '/x',
          layouts: [],
          endpoint: {
            GET: () => {
              throw new Error('x')
            },
          },
        },
      ],
    })
    expect((await broken(new Request('http://localhost/x'))).status).toBe(500)
  })
})

describe('audit events', () => {
  const events: AuditEvent[] = []
  const handle = createHandler({
    manifest: { islands: {}, loader: '' },
    options: { session: {}, builtins: [], trustedOrigins: [], dev: false },
    hooks: {
      handle: ({ ctx, resolve }) => {
        ctx.locals.user = { id: 7, name: 'Ada' }
        return resolve(ctx)
      },
      audit: (e) => {
        events.push(e)
      },
    },
    routes: [
      {
        id: '/admin',
        pattern: '/admin',
        layouts: [],
        endpoint: { guard: () => false, GET: () => new Response('no') },
      },
      {
        id: '/refund',
        pattern: '/refund',
        layouts: [],
        endpoint: {
          POST: (ctx) => {
            ctx.audit('order.refunded', { order: 'o-1' })
            ctx.session.destroy()
            return new Response('ok')
          },
        },
      },
    ],
  })
  const env = { SESSION_SECRET: 'k'.repeat(32) }

  test("the app's events and Fyrqo's, with who, when, the request id and the address", async () => {
    const res = await handle(
      new Request('http://localhost/refund', {
        method: 'POST',
        headers: { 'x-request-id': 'r-1', 'content-type': 'application/json' },
        body: '{}',
      }),
      { env, clientAddress: '203.0.113.9' },
    )
    expect(res.status).toBe(200)
    expect(events.map((e) => e.event)).toEqual(['order.refunded', 'session.destroyed'])
    expect(events[0]).toMatchObject({
      requestId: 'r-1',
      ip: '203.0.113.9',
      user: 7,
      details: { order: 'o-1' },
    })
    expect(Date.parse(events[0]?.at ?? '')).not.toBeNaN()
  })

  test('a denied guard and a cross-site form are recorded', async () => {
    events.length = 0
    expect((await handle(new Request('http://localhost/admin'), { env })).status).toBe(403)
    const form = await handle(
      new Request('http://localhost/refund', {
        method: 'POST',
        headers: {
          origin: 'https://evil.example',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: 'a=1',
      }),
      { env },
    )
    expect(form.status).toBe(403)
    expect(events.map((e) => [e.event, e.details])).toEqual([
      ['guard.denied', { route: '/admin', status: 403 }],
      ['csrf.refused', { path: '/refund' }],
    ])
  })

  test('without a sink: one JSON line on the console', async () => {
    const lines: string[] = []
    const info = console.info
    console.info = (line: string) => lines.push(line)
    try {
      const plain = createHandler({
        manifest: { islands: {}, loader: '' },
        routes: [
          {
            id: '/x',
            pattern: '/x',
            layouts: [],
            endpoint: {
              GET: (ctx) => {
                ctx.audit('export.started')
                return new Response('ok')
              },
            },
          },
        ],
      })
      await plain(new Request('http://localhost/x'))
    } finally {
      console.info = info
    }
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({
      audit: { event: 'export.started', user: null, ip: null, details: {} },
    })
  })
})
