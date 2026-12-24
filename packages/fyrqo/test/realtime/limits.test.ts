/** `export const rateLimit` and `connections` of a channel (RFC 0045). `crates/fyrqo/tests/channel_limits.rs` asks the same. */
import { afterEach, expect, spyOn, test } from 'bun:test'
import { s } from '#openapi'
import { bunUpgrader, bunWebSocket } from '#serve/bun'
import { type AppOptions, createHandler, error } from '#server'
import {
  type ChannelModule,
  type Conn,
  channel,
  connect,
  resetChannels,
} from '../../src/realtime/index.ts'
import { open } from '../../src/realtime/server.ts'

afterEach(() => resetChannels())

/** What reached the channel. */
const channelOf = (limits: Partial<ChannelModule>, log: string[] = []): ChannelModule => ({
  say: (_: Conn, text: string) => void log.push(text),
  echo: (_: Conn, text: string) => text,
  leave: () => void log.push('left'),
  ...limits,
})
const appOf = (chat: ChannelModule, options: AppOptions = {}) =>
  createHandler({ routes: [], manifest: { islands: {}, loader: '' }, channels: { chat }, options })
type App = ReturnType<typeof appOf>

const contract = channel({ client: { say: s.string() } })
const env = { SESSION_SECRET: 'a-secret-of-at-least-32-characters!' }
const URL_OF = 'http://localhost/_fyrqo/ch/chat'
/** Asks for an SSE connection from `address`. */
const ask = (app: App, address?: string, headers: Record<string, string> = {}) =>
  app(new Request(URL_OF, { headers: { accept: 'text/event-stream', ...headers } }), {
    env,
    ...(address === undefined ? {} : { clientAddress: address }),
  })
/** One that is let in: `post` sends messages, and gives the frames that came for them. */
async function visit(app: App, address?: string, headers?: Record<string, string>) {
  const answer = await ask(app, address, headers)
  expect(answer.status).toBe(200)
  if (!answer.body) throw new Error('no stream')
  const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  const frames = async (count: number): Promise<string[]> => {
    while (text.split('\n\n').length <= count) text += (await reader.read()).value ?? ''
    const all = text.split('\n\n').map((line) => line.slice('data: '.length))
    text = ''
    return all.slice(0, -1)
  }
  const { id, token } = JSON.parse((await frames(1))[0] ?? '')
  return {
    post: async (messages: unknown[], count: number) => {
      const posted = await app(
        new Request(`${URL_OF}?sid=${id}`, {
          method: 'POST',
          headers: { 'x-fyrqo-channel-token': token },
          body: messages.map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join('\n'),
        }),
        // Whoever brings it: a message counts as that of the visitor who opened the connection.
        { clientAddress: '198.51.100.99' },
      )
      expect(posted.status).toBe(204)
      return count ? frames(count) : []
    },
    leave: async () => {
      await reader.cancel()
      await Bun.sleep(0)
    },
  }
}
const say = (d: string) => ({ t: 'emit', e: 'say', d })
const echo = (id: number, d = 'x') => ({ t: 'rpc', id, m: 'echo', d })
const refused = (retryAfter: number, id?: number) =>
  `{"t":"error",${id === undefined ? '' : `"id":${id},`}"problem":{"type":"about:blank","title":"Too Many Requests","status":429,"detail":"Too many messages","retryAfter":${retryAfter}}}`

test('a message past the limit does not reach its handler, and the window ends', async () => {
  const log: string[] = []
  const now = spyOn(Date, 'now').mockReturnValue(1_700_000_003_500)
  try {
    const app = appOf(channelOf({ rateLimit: { limit: 3, window: 10 } }, log))
    const a = await visit(app, '203.0.113.1')
    // The client's own pings don't count.
    expect(await a.post([say('1'), echo(1), { t: 'ping' }, { t: 'ping' }], 3)).toHaveLength(3)
    const b = await visit(app, '203.0.113.1')
    const long = { t: 'rpc', id: 4, m: 'echo', d: 'é'.repeat(40_000) }
    // One visitor, whatever connection it comes from. The unreadable and the unknown count too.
    expect(await b.post([say('2'), say('3'), echo(3), 'no JSON', long], 4)).toEqual([
      refused(7),
      refused(7, 3),
      refused(7),
      refused(7),
    ])
    expect(log).toEqual(['1', '2'])
    // Another one has a count of their own.
    const c = await visit(app, '203.0.113.2')
    expect(await c.post([echo(1)], 1)).toEqual(['{"t":"rpc","id":1,"d":"x"}'])
    // A new connection is no new window.
    await b.leave()
    const d = await visit(app, '203.0.113.1')
    expect(await d.post([echo(5)], 1)).toEqual([refused(7, 5)])
    now.mockReturnValue(1_700_000_010_000)
    expect(await d.post([echo(6)], 1)).toEqual(['{"t":"rpc","id":6,"d":"x"}'])
  } finally {
    now.mockRestore()
  }
})

const FULL =
  '{"type":"about:blank","title":"Too Many Requests","status":429,"detail":"Too many open connections","retryAfter":5}'

test('a connection past the limit is refused, and one that ends makes room', async () => {
  const app = appOf(channelOf({ connections: { limit: 2 } }))
  const [a] = [await visit(app, '203.0.113.1'), await visit(app, '203.0.113.1')]
  const answer = await ask(app, '203.0.113.1')
  expect([answer.status, answer.headers.get('retry-after'), await answer.text()]).toEqual([
    429,
    '5',
    FULL,
  ])
  expect(answer.headers.get('content-type')).toBe('application/problem+json')
  await visit(app, '203.0.113.2')
  await a.leave()
  await visit(app, '203.0.113.1')
  expect((await ask(app, '203.0.113.1')).status).toBe(429)
})

test('one that join refuses, or that comes while another waits for join, is counted right', async () => {
  let letIn = (): void => {}
  const waits = new Promise<void>((resolve) => {
    letIn = resolve
  })
  let refuse = true
  const join = async (): Promise<void> => {
    if (refuse) throw error(403)
    await waits
  }
  const app = appOf(channelOf({ connections: { limit: 1 }, join }))
  expect((await ask(app, '203.0.113.1')).status).toBe(403)
  expect((await ask(app, '203.0.113.1')).status).toBe(403)
  refuse = false
  const [first, second] = [ask(app, '203.0.113.1'), ask(app, '203.0.113.1')]
  expect((await second).status).toBe(429)
  letIn()
  expect((await first).status).toBe(200)
})

test('key: a network of IPv6 addresses, a session, everybody', async () => {
  const statuses = async (app: App, ...visitors: [string?, string?][]) => {
    const all: number[] = []
    for (const [address, cookie] of visitors)
      all.push((await ask(app, address, cookie ? { cookie } : {})).status)
    resetChannels()
    return all
  }
  const ip = appOf(channelOf({ connections: { limit: 1 } }))
  expect(
    await statuses(
      ip,
      ['2001:db8:1:2::1'],
      ['2001:db8:1:2:ffff::9'],
      ['2001:db8:1:3::1'],
      ['::ffff:203.0.113.1'],
      ['203.0.113.1'],
      // No address is known: they share one count.
      [],
      [],
    ),
  ).toEqual([200, 429, 200, 200, 429, 200, 429])
  const all = appOf(channelOf({ connections: { limit: 1, key: 'global' } }))
  expect(await statuses(all, ['203.0.113.1'], ['203.0.113.2'])).toEqual([200, 429])

  const chat = channelOf({ connections: { limit: 1, key: 'session' } })
  const app = createHandler({
    routes: [
      {
        id: 'in',
        pattern: '/in',
        layouts: [],
        endpoint: {
          GET: (ctx: { session: { set(k: string, v: string): void } }) => {
            ctx.session.set('user', 'ann')
            return new Response('')
          },
        },
      },
    ],
    manifest: { islands: {}, loader: '' },
    channels: { chat },
    options: { session: {} },
  })
  const signIn = async (): Promise<string> =>
    (await app(new Request('http://localhost/in'), { env })).headers
      .get('set-cookie')
      ?.split(';')[0] ?? ''
  const [ann, bob] = [await signIn(), await signIn()]
  expect(
    await statuses(
      app,
      ['203.0.113.1', ann],
      ['203.0.113.2', ann],
      ['203.0.113.1', bob],
      // Without a session the address counts.
      ['203.0.113.1'],
      ['203.0.113.1'],
    ),
  ).toEqual([200, 429, 200, 200, 429])
})

test('a handler may have such a name, and what is no limit stops the start', async () => {
  const seen: string[] = []
  const handlers: ChannelModule = {
    connections: (_: Conn, text: string) => void seen.push(text),
    rateLimit: (_: Conn, text: string) => text,
  }
  const a = await visit(appOf(handlers), '203.0.113.1')
  const call = { t: 'rpc', id: 1, m: 'rateLimit', d: 'b' }
  expect(await a.post([{ t: 'emit', e: 'connections', d: 'a' }, call], 1)).toEqual([
    '{"t":"rpc","id":1,"d":"b"}',
  ])
  expect(seen).toEqual(['a'])
  // The limit itself is no handler.
  const b = await visit(appOf(channelOf({ connections: { limit: 1 } })), '203.0.113.9')
  expect((await b.post([{ t: 'rpc', id: 2, m: 'connections' }], 1))[0]).toContain('Unknown call')

  const wrong: unknown[] = [
    null,
    5,
    {},
    { limit: '5', window: 1 },
    { limit: Number.NaN, window: 1 },
  ]
  for (const rateLimit of [
    ...wrong,
    { limit: 1 },
    { limit: 1, window: 0 },
    { limit: 1.5, window: 1 },
  ])
    expect(() => appOf(Object.assign(channelOf({}), { rateLimit }))).toThrow(
      '[fyrqo] channel chat: `rateLimit` is `{ limit: 30, window: 10 }`',
    )
  for (const connections of [...wrong, { limit: 0 }, { limit: 1, key: 'user' }])
    expect(() => appOf(Object.assign(channelOf({}), { connections }))).toThrow(
      '[fyrqo] channel chat: `connections` is `{ limit: 5 }`',
    )
})

test('connect(): a call past the limit rejects, and a connection past it opens once there is room', async () => {
  const chat = channelOf({ rateLimit: { limit: 1, window: 60 }, connections: { limit: 1 } })
  const app = appOf(chat)
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request, srv) =>
      app(request, { upgradeWebSocket: bunUpgrader(srv, request), clientAddress: '203.0.113.1' }),
    websocket: bunWebSocket,
  })
  try {
    const dial = () =>
      connect<typeof contract>('chat', {
        baseUrl: server.url.origin,
        reconnect: { min: 5, max: 20 },
      })
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 600 && !done(); i++) await Bun.sleep(5)
      expect(done()).toBe(true)
    }
    const a = dial()
    const errors: unknown[] = []
    a.onError((problem) => errors.push(problem))
    a.emit('say', 'hello')
    await until(() => a.state === 'open')
    const problem = {
      type: 'about:blank',
      title: 'Too Many Requests',
      status: 429,
      detail: 'Too many messages',
      retryAfter: expect.any(Number),
    }
    a.emit('say', 'again')
    await until(() => errors.length === 1)
    expect(errors).toEqual([problem])
    expect(a.state).toBe('open')

    const b = dial()
    await Bun.sleep(100)
    expect(b.state).toBe('connecting')
    a.close()
    await until(() => b.state === 'open')
    b.close()
  } finally {
    await server.stop(true)
  }
})

test('a session opened without a request has no visitor, and no limit', async () => {
  const mod = channelOf({ connections: { limit: 1 }, rateLimit: { limit: 0, window: 1 } })
  for (let i = 0; i < 3; i++)
    expect(await open('chat', mod, {}, new URL(URL_OF), undefined)).not.toBeInstanceOf(Response)
})
