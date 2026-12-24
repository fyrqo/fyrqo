/** `ctx.channels`: messages to the channels from an endpoint, a hook and a job. */
import { afterEach, expect, spyOn, test } from 'bun:test'
import { memoryPubSub } from '#data'
import { job, jobsHost } from '#jobs'
import { s } from '#openapi'
import type { RequestContext } from '#router'
import { type App, createAppHandler, createHandler, error } from '#server'
import { type Conn, channel, resetChannels, type ServerChannels } from '../../src/realtime/index.ts'
import { type ChannelSender, noChannels, sendersBy } from '../../src/realtime/senders.ts'

afterEach(resetChannels)

const ORDERS = 'https://shop.example/_fyrqo/ch/orders'
const orders = {
  contract: channel({ server: { status: s.object({ state: s.string() }), notice: s.string() } }),
  join: (conn: Conn) => conn.join(`user:${conn.url.searchParams.get('room')}`),
  leave: (conn: Conn) => void left.push(String(conn.url.searchParams.get('room'))),
}
let left: string[] = []

/** The app's own types name its channels. This test has none, so it asks by name. */
const senderOf = (channels: ServerChannels, name: string): ChannelSender =>
  Reflect.get(channels, name)
const ship = (ctx: { channels: ServerChannels }, user: string) =>
  senderOf(ctx.channels, 'orders').to(`user:${user}`).emit('status', { state: 'shipped' })

const app = (more: Partial<App> = {}): App => ({
  manifest: { islands: {}, loader: '' },
  channels: { orders },
  routes: [
    {
      id: 'api',
      pattern: '/api/[what]',
      layouts: [],
      endpoint: {
        GET: (ctx: RequestContext) => {
          const sender = senderOf(ctx.channels, 'orders')
          if (ctx.params.what === 'ship') ship(ctx, 'a')
          else if (ctx.params.what === 'close') sender.to('user:a').close(error(401, 'Signed out'))
          else if (ctx.params.what === 'typo') senderOf(ctx.channels, 'order').broadcast('notice')
          else sender.broadcast('notice', 'Back soon')
          return Response.json({ sent: true })
        },
      },
    },
  ],
  ...more,
})

/** Opens a stream, and gives what it has got. */
async function listen(handler: ReturnType<typeof createHandler>, room: string) {
  const response = await handler(new Request(`${ORDERS}?room=${room}`))
  if (!response.body) throw new Error('no stream')
  const got: string[] = []
  let done = false
  void response.body.pipeThrough(new TextDecoderStream()).pipeTo(
    new WritableStream({
      write: (text) => {
        if (!text.includes('"hello"')) got.push(text.slice(6).trim())
      },
      close: () => {
        done = true
      },
    }),
  )
  return { got, ended: () => done }
}
const ask = (handler: ReturnType<typeof createHandler>, what: string, platform?: unknown) =>
  handler(new Request(`https://shop.example/api/${what}`), platform)
const settled = () => Bun.sleep(5)

test('an endpoint sends to a room, to everybody, and closes the connections of a room', async () => {
  left = []
  const handler = createHandler(app())
  const [a, b] = [await listen(handler, 'a'), await listen(handler, 'b')]
  for (const what of ['ship', 'all', 'close']) expect((await ask(handler, what)).status).toBe(200)
  await settled()
  const notice = '{"t":"emit","e":"notice","d":"Back soon"}'
  expect(a.got).toEqual([
    '{"t":"emit","e":"status","d":{"state":"shipped"}}',
    notice,
    '{"t":"error","problem":{"type":"about:blank","title":"Unauthorized","status":401,"detail":"Signed out"},"end":true}',
  ])
  expect([b.got, a.ended(), b.ended(), left]).toEqual([[notice], true, false, ['a']])
})

test('a hook and a job send too', async () => {
  const work = job({ run: (ctx) => ship(ctx, 'a') })
  const handler = createHandler(
    app({
      jobs: { modules: { work }, host: jobsHost },
      hooks: {
        handle: async ({ ctx, resolve }) => {
          if (ctx.url.pathname === '/api/hook') ship(ctx, 'a')
          return resolve(ctx)
        },
      },
    }),
  )
  const a = await listen(handler, 'a')
  await ask(handler, 'hook')
  await handler.jobs?.client(undefined).send('work')
  const runner = handler.jobs?.start(undefined)
  for (let i = 0; i < 200 && a.got.length < 3; i++) await Bun.sleep(5)
  await runner?.stop(1000)
  expect(a.got.filter((text) => text.includes('shipped'))).toHaveLength(2)
})

test('a message goes through the broker, and the host is asked to wait for it', async () => {
  const broker = memoryPubSub()
  const heard: string[] = []
  await broker.subscribe('fyrqo:ch:orders', (text) => heard.push(text))
  const handler = createHandler(
    app({ hooks: { drivers: { pubsub: () => broker } }, channelsHost: 'vercel' }),
  )
  const kept: Promise<unknown>[] = []
  await ask(handler, 'ship', { waitUntil: (task: Promise<unknown>) => kept.push(task) })
  expect(kept.length).toBeGreaterThan(0)
  await Promise.all(kept)
  expect(heard.map((text) => JSON.parse(text))).toMatchObject([
    { r: 'user:a', m: '{"t":"emit","e":"status","d":{"state":"shipped"}}' },
  ])
})

test('where channels do not run, a call throws and names the reason', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => {})
  const why = async (handler: ReturnType<typeof createHandler>, what = 'ship') => {
    logged.mockClear()
    expect((await ask(handler, what)).status).toBe(500)
    return logged.mock.calls.flat().map(String).join(' ')
  }
  try {
    expect(await why(createHandler(app({ channelsHost: 'vercel' })))).toContain(
      'ctx.channels.orders: vercel keeps no connections, so channels do not run there.',
    )
    expect(await why(createHandler(app()), 'typo')).toContain(
      'ctx.channels.order: this server does not serve that channel',
    )
    const { channels: _, ...none } = app()
    expect(await why(createAppHandler(none))).toContain('this server serves no channels')
  } finally {
    logged.mockRestore()
  }
})

test('a context can be printed and awaited: only a call throws', async () => {
  expect(await noChannels).toBe(noChannels)
  expect(() => Bun.inspect(sendersBy(() => senderOf(noChannels, 'x')))).not.toThrow()
  expect(() => senderOf(noChannels, 'x').broadcast('a')).toThrow('ctx.channels.x')
})
