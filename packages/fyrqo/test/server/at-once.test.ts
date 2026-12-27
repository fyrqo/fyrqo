import { describe, expect, test } from 'bun:test'
import { answersAtOnce } from '../../src/config/at-once.ts'
import { createServer } from '../../src/serve/server.ts'
import type { App, Handler } from '../../src/server/app-types.ts'
import { createHandler, json } from '../../src/server/index.ts'

const app = (more: Partial<App> = {}): Handler =>
  createHandler({
    routes: [
      { id: 'now', pattern: '/now', layouts: [], endpoint: { GET: () => json({ at: 'once' }) } },
      {
        id: 'later',
        pattern: '/later',
        layouts: [],
        endpoint: { GET: async () => json({ at: 'later' }) },
      },
      {
        id: 'seen',
        pattern: '/seen/[id]',
        layouts: [],
        endpoint: {
          GET: (ctx) => {
            const { url } = ctx
            const all = { ...ctx }
            return json({
              keys: Object.keys(all).sort(),
              same: url === ctx.url && all.url === url,
              url: ctx.url.href,
              path: ctx.path,
              params: ctx.params,
            })
          },
        },
      },
    ],
    manifest: { islands: {}, loader: '' },
    ...more,
  })
const get = (path: string): Request => new Request(`http://localhost${path}`)

describe('an answer that had to wait for nothing', () => {
  test('is there at once for the server, and a promise for everybody else', async () => {
    const handler = app()
    const now = answersAtOnce.get(handler)
    expect(now?.(get('/now'), {})).toBeInstanceOf(Response)
    expect(now?.(get('/later'), {})).toBeInstanceOf(Promise)
    expect(handler(get('/now'))).toBeInstanceOf(Promise)
    const server = createServer(handler, { reserve: 0 })
    expect(server.answer(get('/now'))).toBeInstanceOf(Response)
    expect(server.answer(get('/later'))).toBeInstanceOf(Promise)
    expect(server.fetch(get('/now'))).toBeInstanceOf(Promise)
    expect(await (await server.fetch(get('/later'))).json()).toEqual({ at: 'later' })
    await server.idle()
    expect(server.inflight).toBe(0)
  })
  test('hooks that wait for nothing keep it so, and one that waits is waited for, in turn', async () => {
    const order: string[] = []
    const hooks = (slow: boolean): NonNullable<App['hooks']> => ({
      before: [
        () => void order.push('first'),
        slow
          ? async () => {
              await Bun.sleep(1)
              order.push('second')
            }
          : () => void order.push('second'),
      ],
      after: [() => void order.push('after')],
    })
    const quick = answersAtOnce.get(app({ hooks: hooks(false) }))
    expect(quick?.(get('/now'), {})).toBeInstanceOf(Response)
    expect(order.splice(0)).toEqual(['first', 'second', 'after'])
    const slow = answersAtOnce.get(app({ hooks: hooks(true) }))
    expect(await (await slow?.(get('/now'), {}))?.json()).toEqual({ at: 'once' })
    expect(order).toEqual(['first', 'second', 'after'])
  })
  test('a function around the handler that has its fields is the one a server asks', async () => {
    const handler = app()
    const around = Object.assign(async () => new Response('mine'), handler)
    expect(await (await createServer(around).fetch(get('/now'))).text()).toBe('mine')
  })
  test('a handler that throws at once is an error of its own request alone', async () => {
    const server = createServer(
      () => {
        throw new Error('at once')
      },
      { reserve: 0 },
    )
    expect((await server.fetch(get('/'))).status).toBe(500)
    expect(server.inflight).toBe(0)
  })
  test('what a context makes when it is read is all there, also in a copy of it', async () => {
    const seen = await (await app()(get('/seen/a%20b?q=1'))).json()
    expect(seen).toMatchObject({
      same: true,
      url: 'http://localhost/seen/a%20b?q=1',
      path: '/seen/a%20b',
      params: { id: 'a b' },
    })
    expect(seen.keys).toEqual(
      expect.arrayContaining(['cookies', 'jobs', 'path', 'requestId', 'session', 'url']),
    )
  })
})
