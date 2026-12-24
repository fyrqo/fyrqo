/** A visitor who leaves: what they sent is handled, `leave` runs once, and nobody waits for them. */
import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test'
import { REALTIME_CLOSE_TIMEOUT } from '#config/defaults'
import { s } from '#openapi'
import { bunUpgrader, bunWebSocket } from '#serve/bun'
import { createHandler } from '#server'
import {
  type ChannelModule,
  type Conn,
  channel,
  connect,
  Hub,
  resetChannels,
  serveChannel,
  type UpgradedSocket,
} from '../../src/realtime/index.ts'
import { open } from '../../src/realtime/server.ts'

const notes = channel({
  client: { save: s.string(), ask: s.string().optional() },
  server: { board: s.string() },
  rpc: {
    list: { input: s.string().optional(), output: s.unknown() },
    page: { input: s.integer().default(5), output: s.unknown() },
    refresh: { input: s.null(), output: s.unknown() },
  },
})

const until = async (done: () => boolean) => {
  for (let i = 0; i < 600 && !done(); i++) await Bun.sleep(5)
}

/** What the channel saw. */
let log: string[] = []
beforeEach(() => {
  log = []
})
afterEach(resetChannels)

function serve(mod: ChannelModule, realtime?: { maxQueuedBytes: number }) {
  const app = createHandler({
    routes: [],
    manifest: { islands: {}, loader: '' },
    ...(realtime ? { options: { realtime } } : {}),
    channels: { notes: mod },
  })
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request, srv) => app(request, { upgradeWebSocket: bunUpgrader(srv, request) }),
    websocket: bunWebSocket,
  })
  return { base: server.url.origin, [Symbol.asyncDispose]: () => server.stop(true) }
}

const slowly: ChannelModule = {
  contract: notes,
  async save(_conn: Conn, text: string) {
    await Bun.sleep(20)
    log.push(text)
  },
  leave: () => void log.push('left'),
}

for (const transport of ['websocket', 'sse'] as const) {
  test(`${transport}: what the server had when the client left is handled, then \`leave\` runs`, async () => {
    await using server = serve(slowly)
    const c = connect<typeof notes>('notes', { baseUrl: server.base, transport })
    await until(() => c.state === 'open')
    const drafts = ['draft 1', 'draft 2', 'draft 3', 'draft 4', 'draft 5']
    for (const draft of drafts) c.emit('save', draft)
    c.close()
    await until(() => log.includes('left'))
    expect(log).toEqual([...drafts, 'left'])
  })

  test(`${transport}: a visitor who leaves while \`join\` runs has left the app's own list, too`, async () => {
    const online = new Set<string>()
    let joining = 0
    await using server = serve({
      contract: notes,
      async join(conn: Conn) {
        online.add(conn.id)
        joining++
        await Bun.sleep(30)
        log.push('joined')
      },
      leave(conn: Conn) {
        online.delete(conn.id)
        log.push('left')
      },
    })
    const c = connect<typeof notes>('notes', { baseUrl: server.base, transport })
    await until(() => joining === 1)
    c.close()
    await until(() => log.includes('left'))
    await Bun.sleep(20)
    expect(log).toEqual(['joined', 'left'])
    expect(online.size).toBe(0)
  })

  test(`${transport}: one message larger than what may wait reaches a client that reads`, async () => {
    const board = 'x'.repeat(100_000)
    await using server = serve(
      {
        contract: notes,
        join: (conn: Conn) => conn.emit('board', board),
        list: (conn: Conn) => conn.emit('board', board),
      },
      { maxQueuedBytes: 1000 },
    )
    const c = connect<typeof notes>('notes', { baseUrl: server.base, transport })
    const got: number[] = []
    let opened = 0
    c.on('board', (text) => got.push(text.length))
    c.onState((state) => {
      if (state === 'open') opened++
    })
    await until(() => got.length === 1)
    await c.rpc.list(undefined)
    await until(() => got.length === 2)
    expect(got).toEqual([board.length, board.length])
    expect(opened).toBe(1)
    c.close()
  })

  test(`${transport}: an input that may be left out may be left out, a default is filled in, and \`null\` is nothing`, async () => {
    await using server = serve({
      contract: notes,
      ask: (_conn: Conn, question?: string) => void log.push(`asked ${question}`),
      list: (_conn: Conn, filter?: string) => `all of ${filter}`,
      page: (_conn: Conn, size: number) => size,
      refresh: (_conn: Conn, nothing: null) => nothing === null,
    })
    const c = connect<typeof notes>('notes', { baseUrl: server.base, transport })
    const errors: unknown[] = []
    c.onError((problem) => errors.push(problem))
    c.emit('ask', undefined)
    expect(await c.rpc.list(undefined)).toBe('all of undefined')
    expect(await c.call('page')).toBe(5)
    expect(await c.call('page', 7)).toBe(7)
    expect([await c.call('refresh'), await c.rpc.refresh(null)]).toEqual([true, true])
    await expect(c.call('page', 'seven')).rejects.toMatchObject({ problem: { status: 400 } })
    expect(log).toEqual(['asked undefined'])
    expect(errors).toEqual([])
    c.close()
  })
}

/** A WebSocket of a host that hands on what it read at once, message and end together. */
function socketOf(mod: ChannelModule, hub: Hub, unsent = 0) {
  const listeners: { message?: (e: { data: unknown }) => void; close?: () => void } = {}
  const sent: string[] = []
  let code: number | undefined
  const socket: UpgradedSocket & { bufferedAmount: number } = {
    bufferedAmount: unsent,
    addEventListener: (type: string, fn: (e: { data: unknown }) => void) => {
      Object.assign(listeners, { [type]: fn })
    },
    send: (text) => sent.push(text),
    close: (c) => {
      code = c
    },
  }
  const url = new URL('http://x/_fyrqo/ch/notes')
  const opened = serveChannel({
    name: 'notes',
    mod,
    request: new Request(url, { headers: { upgrade: 'websocket' } }),
    url,
    locals: {},
    hub,
    defaults: { heartbeat: 60_000, maxMessageBytes: 1024, transports: ['websocket'] },
    upgrade: () => ({ socket, response: new Response() }),
  })
  return {
    opened,
    sent,
    socket,
    code: () => code,
    message: (data: unknown) => listeners.message?.({ data: JSON.stringify(data) }),
    close: () => listeners.close?.(),
  }
}

test('a message that arrives together with the end of its connection is handled', async () => {
  const hub = new Hub()
  const client = socketOf(slowly, hub)
  await client.opened
  client.message({ t: 'emit', e: 'save', d: 'the last word' })
  client.close()
  await until(() => log.includes('left'))
  expect(log).toEqual(['the last word', 'left'])
  expect(hub.sessions.size).toBe(0)
})

test('a handler that never ends keeps nobody online for ever', async () => {
  const warned = spyOn(console, 'warn').mockImplementation(() => {})
  const hub = new Hub()
  const client = socketOf(
    { ask: () => new Promise(() => {}), leave: () => void log.push('left') },
    hub,
  )
  await client.opened
  jest.useFakeTimers()
  try {
    const settled = async () => {
      for (let i = 0; i < 50; i++) await Promise.resolve()
    }
    client.message({ t: 'emit', e: 'ask' })
    client.message({ t: 'emit', e: 'ask' })
    client.close()
    await settled()
    // It took the first message, and has as long again for it.
    jest.advanceTimersByTime(REALTIME_CLOSE_TIMEOUT - 1)
    await settled()
    expect([log, hub.sessions.size]).toEqual([[], 1])
    jest.advanceTimersByTime(1)
    await settled()
    jest.advanceTimersByTime(REALTIME_CLOSE_TIMEOUT)
    await settled()
    expect([log, hub.sessions.size]).toEqual([['left'], 0])
    expect(String(warned.mock.calls)).toContain('1 messages of a client that left were let go')
  } finally {
    jest.useRealTimers()
    warned.mockRestore()
  }
})

test('a visitor whom `join` refuses after they left has not been there', async () => {
  const hub = new Hub()
  const abort = new AbortController()
  const url = new URL('http://x/_fyrqo/ch/notes')
  const answer = open(
    'notes',
    {
      async join() {
        await Bun.sleep(5)
        throw Object.assign(new Error('no'), { status: 403, message: 'no' })
      },
      leave: () => void log.push('left'),
    },
    {},
    url,
    undefined,
    hub,
    { signal: abort.signal },
  )
  abort.abort()
  expect(hub.sessions.size).toBe(0)
  expect(await answer).toMatchObject({ status: 403 })
  expect(log).toEqual([])
})

test('a client for which too much waits is let go, and the log says so once', async () => {
  const warned = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const hub = new Hub()
    const mod: ChannelModule = { leave: () => void log.push('left') }
    for (let i = 0; i < 2; i++) {
      const client = socketOf(mod, hub, 2 ** 20 + 1)
      await client.opened
      await until(() => client.code() !== undefined)
      expect([client.code(), client.sent]).toEqual([1013, []])
    }
    expect(log).toEqual(['left', 'left'])
    expect(hub.sessions.size).toBe(0)
    expect(warned.mock.calls).toHaveLength(1)
    expect(String(warned.mock.calls[0])).toContain('realtime.maxQueuedBytes')
  } finally {
    warned.mockRestore()
  }
})

type Ended = [why: string, code: number, end: (c: ReturnType<typeof socketOf>, hub: Hub) => void]
test.each<Ended>([
  [
    'sends more than may wait',
    1008,
    (c) => {
      for (const d of ['x'.repeat(2 ** 20), 'more']) c.message({ t: 'emit', e: 'save', d })
    },
  ],
  [
    'reads less than comes',
    1013,
    (c, hub) => {
      c.socket.bufferedAmount = 2 ** 20 + 1
      hub.toAll({ t: 'emit', e: 'board', d: 'news' })
    },
  ],
])(
  'a client that %s is let go with %i, and `leave` waits for the handler that works',
  async (_, code, end) => {
    const warned = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const hub = new Hub()
      const client = socketOf(slowly, hub)
      await client.opened
      client.message({ t: 'emit', e: 'save', d: 'a draft' })
      // The handler has begun.
      await Bun.sleep(1)
      end(client, hub)
      expect([client.code(), hub.sessions.size]).toEqual([code, 0])
      // Its socket tells of the end, too.
      client.close()
      await until(() => log.length > 1)
      await Bun.sleep(5)
      expect(log).toEqual(['a draft', 'left'])
    } finally {
      warned.mockRestore()
    }
  },
)

test('a ping is answered while a handler works', async () => {
  const hub = new Hub()
  const client = socketOf({ ask: () => new Promise(() => {}) }, hub)
  await client.opened
  client.message({ t: 'emit', e: 'ask' })
  client.message({ t: 'ping' })
  await Bun.sleep(1)
  expect(client.sent.at(-1)).toBe('{"t":"pong"}')
})

test('who comes right after a visitor left does not meet them', async () => {
  const hub = new Hub()
  const url = new URL('http://x/_fyrqo/ch/notes')
  const { body } = await serveChannel({
    name: 'notes',
    mod: { join: (conn: Conn) => conn.join('lobby') },
    request: new Request(url),
    url,
    locals: {},
    hub,
    defaults: { heartbeat: 60_000, maxMessageBytes: 1024, transports: ['sse'] },
  })
  expect([hub.sessions.size, hub.presence('lobby').length]).toEqual([1, 1])
  // Not waited for: the next request may be read from its connection in the same turn.
  void body?.cancel()
  expect([hub.sessions.size, hub.presence('lobby').length]).toEqual([0, 0])
})

test('a room hears what was sent to it first, and then who turned out to be gone', async () => {
  const hub = new Hub()
  const mod: ChannelModule = {
    join: (conn: Conn) => conn.join('lobby'),
    say: (conn: Conn, text: string) => conn.to('lobby').emit('said', text),
    leave: (conn: Conn) => conn.to('lobby').emit('there', conn.presence('lobby').length),
  }
  const enter = async () => {
    const client = socketOf(mod, hub)
    await client.opened
    return client
  }
  const [one, gone, goneToo, last] = [await enter(), await enter(), await enter(), await enter()]
  // Their connections have died, and the server hears of it when it sends something.
  for (const { socket } of [gone, goneToo])
    socket.send = () => {
      throw new Error('The socket is not open')
    }
  one.message({ t: 'emit', e: 'say', d: 'hello' })
  await until(() => last.sent.length === 4)
  for (const { sent } of [one, last])
    expect(sent.slice(1)).toEqual([
      '{"t":"emit","e":"said","d":"hello"}',
      '{"t":"emit","e":"there","d":2}',
      '{"t":"emit","e":"there","d":2}',
    ])
})

test('an SSE stream tells how often it says something', async () => {
  const url = new URL('http://x/_fyrqo/ch/notes')
  const answer = (request: Request, transports: readonly string[]) =>
    serveChannel({
      name: 'notes',
      mod: {},
      request,
      url,
      locals: {},
      options: { heartbeat: 20 },
      defaults: { heartbeat: 60_000, maxMessageBytes: 1024, transports },
    })
  const { body } = await answer(new Request(url), ['sse'])
  if (!body) throw new Error('no stream')
  const reader = body.pipeThrough(new TextDecoderStream()).getReader()
  const hello = JSON.parse(String((await reader.read()).value).slice(6))
  expect(hello).toMatchObject({ t: 'hello', heartbeat: 20 })
  expect((await reader.read()).value).toBe(': ping\n\n')
  await reader.cancel()
})
