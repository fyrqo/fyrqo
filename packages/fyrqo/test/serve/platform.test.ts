/** `ctx.platform` on Fyrqo's own server: the server finds its parts when they are read, an app has a plain object. */
import { expect, test } from 'bun:test'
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
