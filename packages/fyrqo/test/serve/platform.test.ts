/** `ctx.platform` on Fyrqo's own server: the server finds its parts when they are read, an app has a plain object. */
import { expect, spyOn, test } from 'bun:test'
import { PLAIN_KEY } from '../../src/config/keys-server.ts'
import { RequestPlatform } from '../../src/serve/platform.ts'
import { createServer } from '../../src/serve/server.ts'
import type { App } from '../../src/server/app-types.ts'
import { createHandler, json } from '../../src/server/index.ts'

const NAMES = [
  'env',
  'ctx',
  'waitUntil',
  'timer',
  'clientAddress',
  'requestId',
  'trace',
  'host',
  'observe',
  'watchBody',
  'writeLine',
  'jsonLog',
]
const seen = (platform: unknown) => {
  const copy: Record<string, unknown> = { ...Object(platform) }
  return { names: Object.keys(Object(platform)), ip: copy.clientAddress }
}
const app = (hooks: NonNullable<App['hooks']> = {}) =>
  createHandler({
    routes: [
      {
        id: 'a',
        pattern: '/a',
        layouts: [],
        endpoint: {
          GET: (ctx) => {
            const { platform } = ctx
            return json({ ...seen(platform), same: platform === ctx.platform })
          },
        },
      },
    ],
    manifest: { islands: {}, loader: '' },
    hooks,
  })
const ask = async (handler: Parameters<typeof createServer>[0]): Promise<unknown> => {
  const server = createServer(handler, { reserve: 0 })
  const request = new Request('http://localhost/a')
  return (await server.fetch(request, { remoteAddress: '10.0.0.1' })).json()
}

test('an app can look through it and copy it', async () => {
  expect(await ask(app())).toEqual({ names: NAMES, ip: '10.0.0.1', same: true })
})

test('so can a function around the handler, which passes a copy on', async () => {
  const handler = app()
  let around: unknown
  const answer = await ask((request, platform) => {
    around = seen(platform)
    return handler(request, { ...platform, clientAddress: '10.0.0.2' })
  })
  expect(around).toEqual({ names: NAMES, ip: '10.0.0.1' })
  expect(answer).toEqual({ names: NAMES, ip: '10.0.0.2', same: true })
})

test('what `handle` puts in its place is what the route gets', async () => {
  const handler = app({
    handle: ({ ctx, resolve }) =>
      resolve({ ...ctx, platform: { ...ctx.platform, clientAddress: '10.0.0.3' } }),
  })
  expect(await ask(handler)).toEqual({ names: NAMES, ip: '10.0.0.3', same: true })
})

test('nobody makes it for a page, an endpoint or an error that does not ask for it', async () => {
  const handler = createHandler({
    routes: [
      {
        id: 'page',
        pattern: '/',
        layouts: [{ head: () => ({ title: 'layout' }), default: (p) => p.children }],
        page: { head: ({ route }) => ({ title: route.id ?? '' }), default: () => 'page' },
      },
      {
        id: 'a',
        pattern: '/a',
        layouts: [],
        endpoint: { GET: () => json(1), POST: () => json(2) },
      },
      {
        id: 'broken',
        pattern: '/broken',
        layouts: [],
        endpoint: {
          GET: () => {
            throw new Error('broken')
          },
        },
      },
    ],
    manifest: { islands: {}, loader: '' },
  })
  const made = spyOn(RequestPlatform.prototype, PLAIN_KEY)
  const quiet = spyOn(console, 'error').mockImplementation(() => {})
  try {
    const server = createServer(handler, { reserve: 0 })
    const status = async (path: string, method = 'GET') => {
      const request = new Request(`http://localhost${path}`, { method })
      return (await server.fetch(request, { remoteAddress: '10.0.0.1' })).status
    }
    expect([await status('/'), await status('/a'), await status('/a', 'POST')]).toEqual([
      200, 200, 200,
    ])
    expect([await status('/broken'), await status('/none')]).toEqual([500, 404])
    expect(made).toHaveBeenCalledTimes(0)
  } finally {
    made.mockRestore()
    quiet.mockRestore()
  }
})
