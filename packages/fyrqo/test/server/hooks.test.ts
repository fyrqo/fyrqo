import { describe, expect, spyOn, test } from 'bun:test'
import { BACKGROUND_MAX_TASKS } from '../../src/config/defaults.ts'
import { parseSearch, route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import type { Conn } from '../../src/realtime/server.ts'
import type { After, Before, LayoutModule, RouteDef } from '../../src/router/index.ts'
import { createHandler, type Hooks } from '../../src/server/handler.ts'
import { background, error, sequence } from '../../src/server/index.ts'
import { serverLifecycle } from '../../src/server/plugins.ts'

/** An app with one route at `/x`, under one layout, and the hooks given. */
function app(options: {
  hooks?: Hooks
  layout?: Partial<LayoutModule>
  endpoint?: RouteDef['endpoint']
  options?: Parameters<typeof createHandler>[0]['options']
}) {
  const layouts: LayoutModule[] = options.layout
    ? [{ default: () => null as never, ...options.layout }]
    : []
  return createHandler({
    manifest: { islands: {}, loader: '' },
    lifecycle: serverLifecycle,
    routes: [
      {
        id: '/x',
        pattern: '/x',
        layouts,
        endpoint: options.endpoint ?? { GET: (ctx) => Response.json(ctx.locals) },
      },
    ],
    ...(options.hooks ? { hooks: options.hooks } : {}),
    ...(options.options ? { options: options.options } : {}),
  })
}
const get = (h: ReturnType<typeof app>, init?: RequestInit) =>
  h(new Request('http://localhost/x', init), {
    waitUntil: (p: Promise<unknown>) => tasks.push(p),
  })
const tasks: Promise<unknown>[] = []

describe('before and after hooks (RFC 0019 §6)', () => {
  test('global, layout, route, method: in that order, and `after` the other way round', async () => {
    const seen: string[] = []
    const b =
      (name: string): Before =>
      () => {
        seen.push(`before ${name}`)
      }
    const a =
      (name: string): After =>
      ({ response }) => {
        seen.push(`after ${name}`)
        response.headers.append('x-after', name)
      }
    const h = app({
      hooks: { before: [b('global')], after: [a('global')] },
      layout: { before: [b('layout')], after: [a('layout')] },
      endpoint: {
        before: [b('route')],
        after: [a('route')],
        GET: route(
          {
            query: s.object({ n: s.integer().default(1) }),
            before: [
              (_ctx, { query }) => {
                seen.push(`before method ${query.n}`)
              },
            ],
            after: [a('method')],
          },
          async () => {
            seen.push('handler')
            return new Response('ok')
          },
        ),
      },
    })
    const res = await get(h)
    expect(await res.text()).toBe('ok')
    expect(seen).toEqual([
      'before global',
      'before layout',
      'before route',
      'before method 1',
      'handler',
      'after method',
      'after route',
      'after layout',
      'after global',
    ])
    expect(res.headers.get('x-after')).toBe('method, route, layout, global')
  })

  test("a method's `after` sees what was returned, and the route's sees errors too", async () => {
    let seen: string[] = []
    const a =
      (name: string): After =>
      ({ response }) =>
        void seen.push(`${name} ${response.status}`)
    const h = app({
      endpoint: {
        after: [a('route')],
        GET: route(
          {
            query: s.object({ do: s.string() }),
            before: [
              (_ctx, { query }) =>
                query.do === 'wait' ? new Response('busy', { status: 429 }) : undefined,
            ],
            after: [a('method')],
          },
          async (_ctx, { query }) => {
            if (query.do === 'throw') throw error(403)
            return new Response('ok')
          },
        ),
      },
    })
    const asked = async (query: string) => {
      seen = []
      await h(new Request(`http://localhost/x${query}`))
      return seen
    }
    expect(await asked('?do=it')).toEqual(['method 200', 'route 200'])
    expect(await asked('?do=wait')).toEqual(['method 429', 'route 429'])
    expect(await asked('?do=throw')).toEqual(['route 403'])
    expect(await asked('')).toEqual(['route 400'])
  })

  test("a route's `after` sees what is answered before anything of the route is asked, too", async () => {
    let seen: string[] = []
    const a =
      (name: string): After =>
      ({ response }) =>
        void seen.push(`${name} ${response.status}`)
    const leaf = { search: s.object({ n: s.integer() }), after: [a('route')] }
    const layouts: LayoutModule[] = [{ default: () => null as never, after: [a('layout')] }]
    const h = createHandler({
      manifest: { islands: {}, loader: '' },
      parseSearch,
      options: { invalidSearch: '400' },
      hooks: { after: [a('global')] },
      routes: [
        { id: '/x', pattern: '/x', layouts, endpoint: { ...leaf, GET: () => new Response('ok') } },
        { id: '/p', pattern: '/p', layouts, page: { ...leaf, default: () => null as never } },
      ],
    })
    const asked = async (path: string, method = 'GET') => {
      seen = []
      await h(new Request(`http://localhost${path}`, { method, headers: { accept: 'text/html' } }))
      return seen
    }
    const all = (status: number) => ['route', 'layout', 'global'].map((name) => `${name} ${status}`)
    expect(await asked('/x?n=1')).toEqual(all(200))
    // A search that does not match its schema, and a method that the page has no action for.
    expect(await asked('/x?n=no')).toEqual(all(400))
    expect(await asked('/p?n=no')).toEqual(all(400))
    expect(await asked('/p?n=1', 'POST')).toEqual(all(405))
  })

  test('a `before` adds to locals, answers, or throws; `after` sees and replaces any answer', async () => {
    const h = app({
      hooks: {
        before: [
          () => ({ locals: { user: 'ada' } }),
          (ctx) =>
            ctx.url.searchParams.has('stop') ? new Response('stopped', { status: 418 }) : undefined,
        ],
        after: [
          ({ response }) =>
            response.status === 418 ? new Response('replaced', { status: 200 }) : undefined,
        ],
      },
      layout: {
        before: [
          (ctx) => {
            if (ctx.url.searchParams.has('deny')) throw new Response('no', { status: 403 })
          },
        ],
      },
    })
    expect(await (await get(h)).json()).toEqual({ user: 'ada' })
    const replaced = await h(new Request('http://localhost/x?stop'))
    expect([replaced.status, await replaced.text()]).toEqual([200, 'replaced'])
    expect((await h(new Request('http://localhost/x?deny'))).status).toBe(403)
  })

  test('sequence() runs hooks in order and gathers their locals', async () => {
    const h = app({
      hooks: {
        before: [
          sequence(
            () => ({ locals: { a: 1 } }),
            () => ({ locals: { b: 2 } }),
          ),
        ],
      },
    })
    expect(await (await get(h)).json()).toEqual({ a: 1, b: 2 })
  })

  test('sequence(): a hook sees what the one before it returned, as in a list', async () => {
    const banned: Before = (ctx) => {
      if (ctx.locals.user === 'mallory') throw error(403)
    }
    const auth: Before = (ctx) => ({ locals: { user: ctx.url.searchParams.get('user') } })
    for (const before of [[auth, banned], [sequence(auth, banned)]]) {
      const h = app({ hooks: { before } })
      expect((await h(new Request('http://localhost/x?user=mallory'))).status).toBe(403)
      expect((await h(new Request('http://localhost/x?user=ada'))).status).toBe(200)
    }
  })

  test('sequence(): what a hook writes on ctx.locals itself stays, as in a list', async () => {
    const auth: Before = () => ({ locals: { user: 'mallory', admin: true, seen: 1 } })
    const signOut: Before = (ctx) => {
      ctx.locals.user = 'nobody'
      Reflect.deleteProperty(ctx.locals, 'admin')
    }
    for (const before of [[auth, signOut], [sequence(auth, signOut)]]) {
      const h = app({ hooks: { before } })
      expect(await (await get(h)).json()).toEqual({ user: 'nobody', seen: 1 })
    }
  })

  test('ctx.defer and background() run after the answer, never delaying it; failures go to handleError', async () => {
    tasks.length = 0
    const order: string[] = []
    const errors: unknown[] = []
    let release = (): void => {}
    const slow = new Promise<void>((r) => {
      release = r
    })
    const h = app({
      hooks: {
        after: [
          background(async () => {
            await slow
            order.push('audit')
          }),
        ],
        handleError: ({ error, where }) => {
          errors.push([where, String(error)])
        },
      },
      endpoint: {
        GET: (ctx) => {
          ctx.defer(async () => {
            await slow
            order.push('email')
          })
          ctx.defer(Promise.reject(new Error('lost')))
          return new Response('sent')
        },
      },
    })
    expect(await (await get(h)).text()).toBe('sent')
    expect(order).toEqual([])
    expect(tasks.length).toBe(3)
    release()
    await Promise.all(tasks)
    expect(order.sort()).toEqual(['audit', 'email'])
    expect(errors).toEqual([['background', 'Error: lost']])
  })

  test('past BACKGROUND_MAX_TASKS, a response waits for its own deferred work, with no session too', async () => {
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    let done = 0
    const h = app({
      endpoint: {
        GET: (ctx) => {
          for (let i = 0; i <= BACKGROUND_MAX_TASKS; i++)
            ctx.defer(async () => {
              await gate
              done++
            })
          return new Response('ok')
        },
      },
    })
    let answered = false
    const response = get(h).then((r) => {
      answered = true
      return r
    })
    await Bun.sleep(20)
    // Over the bound: this response holds until its own extra task has run.
    expect(answered).toBe(false)
    open()
    expect(await (await response).text()).toBe('ok')
    await Promise.all(tasks)
    expect(done).toBe(BACKGROUND_MAX_TASKS + 1)
  })

  test('app.deferMaxTasks sets the bound: with 0, a response waits for its own deferred work', async () => {
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    let done = 0
    const h = app({
      options: { deferMaxTasks: 0 },
      endpoint: {
        GET: (ctx) => {
          ctx.defer(async () => {
            await gate
            done++
          })
          return new Response('ok')
        },
      },
    })
    let answered = false
    const response = get(h).then((r) => {
      answered = true
      return r
    })
    await Bun.sleep(20)
    expect(answered).toBe(false)
    open()
    expect(await (await response).text()).toBe('ok')
    expect(done).toBe(1)
  })
})

describe('ctx.route.id (RFC 0019 §6)', () => {
  test("is the route's id (its pattern, not its folder) in hooks, guards and endpoints; null on a 404", async () => {
    const seen: unknown[] = []
    const h = createHandler({
      manifest: { islands: {}, loader: '' },
      hooks: {
        before: [(ctx) => void seen.push(['global', ctx.route.id])],
        after: [({ ctx }) => void seen.push(['after', ctx.route.id])],
      },
      routes: [
        {
          id: '(app)/posts/[slug]',
          pattern: '/posts/[slug]',
          layouts: [],
          endpoint: {
            guard: (ctx) => void seen.push(['guard', ctx.route.id]),
            before: [(ctx) => void seen.push(['route', ctx.route.id])],
            GET: route(
              { before: [(ctx) => void seen.push(['method', ctx.route.id])] },
              async (ctx) => Response.json({ id: ctx.route.id }),
            ),
          },
        },
      ],
    })
    const res = await h(new Request('http://localhost/posts/hello'))
    expect(await res.json()).toEqual({ id: '/posts/[slug]' })
    expect(seen).toEqual([
      ['global', '/posts/[slug]'],
      ['guard', '/posts/[slug]'],
      ['route', '/posts/[slug]'],
      ['method', '/posts/[slug]'],
      ['after', '/posts/[slug]'],
    ])
    // No route matched: no hook runs, and an error page's context says so.
    seen.length = 0
    expect((await h(new Request('http://localhost/nope'))).status).toBe(404)
    expect(seen).toEqual([])
  })
})

describe('hooks on channel connections (RFC 0019 §6)', () => {
  /** An app with the `chat` channel, `src/hooks.ts`'s `before` and the channel's own. */
  function channelApp(seen: unknown[]) {
    return createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [],
      hooks: {
        before: [
          (ctx) => {
            seen.push(['global', ctx.route.id, ctx.request.method])
            if (ctx.url.searchParams.has('anon')) return new Response('Sign in', { status: 401 })
            return { locals: { user: 'ada' } }
          },
        ],
      },
      channels: {
        chat: {
          before: [
            (ctx) => {
              seen.push(['channel', ctx.locals.user])
              if (ctx.url.searchParams.has('banned')) throw error(403, 'Banned')
              return { locals: { room: 'lobby' } }
            },
          ],
          join: (conn: Conn) => {
            seen.push(['join', conn.locals])
            conn.emit('welcome', conn.locals)
          },
        },
      },
    })
  }
  const open = (h: ReturnType<typeof channelApp>, query = '') =>
    h(
      new Request(`http://localhost/_fyrqo/ch/chat${query}`, {
        headers: { accept: 'text/event-stream' },
      }),
    )

  test('run in order before `join`; the locals they add are the connection’s', async () => {
    const seen: unknown[] = []
    const res = await open(channelApp(seen))
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    const reader = (res.body as ReadableStream<Uint8Array>).getReader()
    let text = ''
    while (!text.includes('welcome')) text += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    expect(text).toContain('"e":"welcome","d":{"user":"ada","room":"lobby"}')
    expect(seen).toEqual([
      ['global', '/_fyrqo/ch/chat', 'GET'],
      ['channel', 'ada'],
      ['join', { user: 'ada', room: 'lobby' }],
    ])
  })

  test('a hook refuses a connection with a response or a thrown error; `join` never runs', async () => {
    const seen: unknown[] = []
    const h = channelApp(seen)
    const anon = await open(h, '?anon')
    expect([anon.status, await anon.text()]).toEqual([401, 'Sign in'])
    const banned = await open(h, '?banned')
    expect(banned.status).toBe(403)
    expect(await banned.json()).toMatchObject({ status: 403, detail: 'Banned' })
    expect(seen.map((s) => (s as unknown[])[0])).toEqual(['global', 'global', 'channel'])
  })

  test("an SSE session's frames (POST) run no hooks: they belong to a connection already let through", async () => {
    const seen: unknown[] = []
    const h = channelApp(seen)
    const post = await h(
      new Request('http://localhost/_fyrqo/ch/chat?sid=missing&anon', {
        method: 'POST',
        body: '{}',
      }),
    )
    expect(post.status).toBe(404)
    expect(seen).toEqual([])
  })
})

test('a route after hook sees guard and rate-limit refusals', async () => {
  const after: After = ({ response }) => {
    response.headers.set('x-after', String(response.status))
  }
  const h = app({
    endpoint: {
      GET: () => new Response('never'),
      guard: () => false,
      after: [after],
      rateLimit: { limit: 1, window: 60 },
    },
  })
  for (const code of [403, 429]) {
    const r = await get(h)
    expect(r.status).toBe(code)
    expect(r.headers.get('x-after')).toBe(String(code))
  }
})

test('raw JSON decoding failures are 400 and ordinary syntax errors still reach app error handling', async () => {
  const handle = app({
    endpoint: { POST: async ({ request }) => Response.json(await request.json()) },
  })
  for (const body of ['', '{']) {
    const response = await get(handle, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    })
    expect(response.status).toBe(400)
  }
  const valid = await get(handle, {
    method: 'POST',
    headers: { 'content-type': 'application/problem+json; charset=utf-8' },
    body: '{"ok":true}',
  })
  expect(await valid.json()).toEqual({ ok: true })
})

describe('init and onStart on a host that starts with its first request (Workers, functions)', () => {
  /** A hook that throws the first `failures` times it runs. */
  const flaky = (failures: number) => {
    const seen = { runs: 0 }
    const hook = async ({ env }: { env: Readonly<Record<string, unknown>> }) => {
      await Bun.sleep(1)
      if (++seen.runs <= failures) throw new Error(`no ${String(env.DB)} yet`)
    }
    return { seen, hook }
  }
  const visit = (h: ReturnType<typeof app>) =>
    h(new Request('http://localhost/x'), { env: { DB: 'orders' } })

  test.each(['init', 'onStart'] as const)(
    '%s that failed runs again with the next request, and is logged once for each run',
    async (name) => {
      const { seen, hook } = flaky(2)
      const log = spyOn(console, 'error').mockImplementation(() => {})
      // Work that an earlier test left behind may log meanwhile.
      const told = (): number =>
        log.mock.calls.filter((line) => line.map(String).join(' ').includes('no orders yet')).length
      try {
        const h = app({ hooks: { [name]: hook } })
        // Requests that wait for the same run share its end.
        const first = await Promise.all([visit(h), visit(h), visit(h)])
        expect(first.map((r) => [r.status, r.headers.get('retry-after')])).toEqual(
          first.map(() => [503, '5']),
        )
        expect(await first[0]?.json()).toMatchObject({ status: 503, detail: 'Service Unavailable' })
        expect([seen.runs, told()]).toEqual([1, 1])
        expect((await visit(h)).status).toBe(503)
        expect([seen.runs, told()]).toEqual([2, 2])
        expect((await visit(h)).status).toBe(200)
        expect((await visit(h)).status).toBe(200)
        expect([seen.runs, told()]).toEqual([3, 2])
      } finally {
        log.mockRestore()
      }
    },
  )

  test('a hook that throws at once, without a promise, runs again too', async () => {
    let runs = 0
    const init = () => {
      if (++runs === 1) throw new Error('not yet')
    }
    const log = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const h = app({ hooks: { init } })
      expect([(await visit(h)).status, (await visit(h)).status, runs]).toEqual([503, 200, 2])
    } finally {
      log.mockRestore()
    }
  })

  test('in development every request that waited gives the dev server the error to show', async () => {
    const h = app({ hooks: { init: flaky(1).hook }, options: { dev: true } })
    const ends = await Promise.allSettled([visit(h), visit(h)])
    expect(ends.map((end) => end.status === 'rejected' && String(end.reason))).toEqual([
      'Error: no orders yet',
      'Error: no orders yet',
    ])
    expect((await visit(h)).status).toBe(200)
  })
})
