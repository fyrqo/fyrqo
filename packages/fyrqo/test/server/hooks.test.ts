import { describe, expect, test } from 'bun:test'
import { BACKGROUND_MAX_TASKS } from '../../src/config/defaults.ts'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import type { After, Before, LayoutModule, RouteDef } from '../../src/router/index.ts'
import { createHandler, type Hooks } from '../../src/server/handler.ts'
import { background, sequence } from '../../src/server/index.ts'

/** An app with one route at `/x`, under one layout, and the hooks given. */
function app(options: {
  hooks?: Hooks
  layout?: Partial<LayoutModule>
  endpoint?: RouteDef['endpoint']
}) {
  const layouts: LayoutModule[] = options.layout
    ? [{ default: () => null as never, ...options.layout }]
    : []
  return createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [
      {
        id: '/x',
        pattern: '/x',
        layouts,
        endpoint: options.endpoint ?? { GET: (ctx) => Response.json(ctx.locals) },
      },
    ],
    ...(options.hooks ? { hooks: options.hooks } : {}),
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
})
