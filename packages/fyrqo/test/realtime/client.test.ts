import { expect, test } from 'bun:test'
import { ChannelError, connect, type IpcTransport } from '../../src/realtime/client.ts'

const status = (e: unknown): number | undefined =>
  e instanceof ChannelError ? e.problem.status : undefined

/** The status a call failed with, or `ok` when it was answered. */
const outcome = (p: Promise<unknown>): Promise<number | 'ok' | undefined> =>
  p.then(
    () => 'ok' as const,
    (e: unknown) => status(e),
  )

/**
 * A WebSocket server that says hello `helloAfter` ms after each connection opens (or closes the first connection
 * before its hello, with `dropFirst`), answers every call, and records the calls it received.
 */
function lateHello(helloAfter: number, dropFirst = false) {
  const calls: { id: number; d: unknown }[] = []
  let connections = 0
  const server = Bun.serve<{ n: number }>({
    port: 0,
    hostname: '127.0.0.1',
    fetch(req, srv) {
      if (srv.upgrade(req, { data: { n: ++connections } })) return undefined
      return new Response('no', { status: 400 })
    },
    websocket: {
      open(ws) {
        setTimeout(() => {
          if (dropFirst && ws.data.n === 1) ws.close()
          else ws.send(`{"t":"hello","id":"c${ws.data.n}"}`)
        }, helloAfter)
      },
      message(ws, text) {
        const f = JSON.parse(String(text)) as { t: string; id: number; d: unknown }
        if (f.t !== 'rpc') return
        calls.push({ id: f.id, d: f.d })
        ws.send(JSON.stringify({ t: 'rpc', id: f.id, d: 'queued' }))
      },
    },
  })
  return { base: `http://127.0.0.1:${server.port}`, calls, stop: () => server.stop(true) }
}

test('a call that times out before the hello is never sent: a retry reaches the server once', async () => {
  const server = lateHello(180)
  try {
    const c = connect<never>('jobs', {
      baseUrl: server.base,
      transport: 'websocket',
      reconnect: false,
      timeout: 55,
    })
    expect(await outcome(c.call('enqueue', { job: 'invoice-1' }))).toBe(408)
    // The hello came: the call that expired is not sent after all.
    await Bun.sleep(250)
    expect(c.state).toBe('open')
    expect(server.calls).toEqual([])
    // The retry is the only one the server receives.
    expect(await c.call('enqueue', { job: 'invoice-1' })).toBe('queued')
    expect(server.calls).toEqual([{ id: 2, d: { job: 'invoice-1' } }])
    c.close()
  } finally {
    server.stop()
  }
})

test('a call made while connecting outlives a reconnect and is sent once, after the next hello', async () => {
  const server = lateHello(30, true)
  try {
    const c = connect<never>('jobs', {
      baseUrl: server.base,
      transport: 'websocket',
      reconnect: { min: 10, max: 10 },
      timeout: 2000,
    })
    // The first connection closes before its hello: the call never left, so it waits for the next one.
    expect(await c.call('enqueue', { job: 'invoice-2' })).toBe('queued')
    expect(server.calls).toEqual([{ id: 1, d: { job: 'invoice-2' } }])
    c.close()
  } finally {
    server.stop()
  }
})

test('close() fails the calls still waiting, and what never left is not sent', async () => {
  const sent: string[] = []
  let hello: () => void = () => {}
  const ipc: IpcTransport = {
    async open(_name, _url, onFrame) {
      hello = () => onFrame('{"t":"hello","id":"x"}')
      return { send: (t) => sent.push(t), close: () => {} }
    },
  }
  const c = connect<never>('jobs', { ipc, timeout: 1000 })
  const call = outcome(c.call('enqueue', 1))
  await Bun.sleep(0)
  c.close()
  expect(await call).toBe(503)
  hello()
  expect(sent).toEqual([])
})

test('a call sent before the link is lost fails, and is not sent again on the next connection', async () => {
  const sent: string[] = []
  const ends: (() => void)[] = []
  const ipc: IpcTransport = {
    async open(_name, _url, onFrame, onClose) {
      ends.push(onClose)
      onFrame(`{"t":"hello","id":"x${ends.length}"}`)
      return { send: (t) => sent.push(t), close: () => {} }
    },
  }
  const c = connect<never>('jobs', { ipc, reconnect: { min: 5, max: 5 }, timeout: 1000 })
  await Bun.sleep(0)
  const call = outcome(c.call('enqueue', 1))
  expect(sent).toEqual(['{"t":"rpc","id":1,"m":"enqueue","d":1}'])
  ends[0]?.()
  // Its outcome is unknown: the caller decides whether to retry.
  expect(await call).toBe(503)
  await Bun.sleep(20)
  expect([c.state, c.id]).toEqual(['open', 'x2'])
  expect(sent.length).toBe(1)
  c.close()
})

/** An IPC transport whose `open()` resolves after `openAfter` ms and whose hello comes after `helloAfter` ms. */
function ipcLink(openAfter: number, helloAfter: number | 'sync') {
  const sent: string[] = []
  let deliver: (text: string) => void = () => {}
  const ipc: IpcTransport = {
    async open(_name, _url, onFrame) {
      deliver = onFrame
      if (helloAfter === 'sync') onFrame('{"t":"hello","id":"x"}')
      else setTimeout(() => onFrame('{"t":"hello","id":"x"}'), helloAfter)
      await Bun.sleep(openAfter)
      return { send: (t) => sent.push(t), close: () => {} }
    },
  }
  /** Answers every call sent so far. */
  const answer = (): void => {
    for (const t of sent) {
      const f = JSON.parse(t) as { id: number; d: unknown }
      deliver(JSON.stringify({ t: 'rpc', id: f.id, d: f.d }))
    }
  }
  return { ipc, sent, answer }
}

for (const [order, openAfter, helloAfter] of [
  ['the link opens, then the hello comes', 0, 20],
  ['the hello comes, then the link opens', 20, 0],
  ['the hello comes during open()', 0, 'sync'],
] as const)
  test(`IPC: the first call is sent once both have happened, whichever comes first (${order})`, async () => {
    const link = ipcLink(openAfter, helloAfter)
    const c = connect<never>('notes', { ipc: link.ipc, timeout: 200 })
    const first = c.call('addNote', 'first')
    await Bun.sleep(40)
    expect(link.sent).toEqual(['{"t":"rpc","id":1,"m":"addNote","d":"first"}'])
    const second = c.call('addNote', 'second')
    link.answer()
    expect([await first, await second]).toEqual(['first', 'second'])
    c.close()
  })

test('IPC: a call that expires while the link is set up is never sent', async () => {
  const link = ipcLink(0, 40)
  const c = connect<never>('notes', { ipc: link.ipc, timeout: 10 })
  expect(await outcome(c.call('addNote', 'late'))).toBe(408)
  await Bun.sleep(60)
  expect(c.state).toBe('open')
  expect(link.sent).toEqual([])
  c.close()
})

test('a refused SSE post reports the failure and the next automatic connection can upgrade', async () => {
  let attempts = 0
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request, srv) {
      if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
        if (++attempts > 1 && srv.upgrade(request)) return
        return new Response(null, { status: 426 })
      }
      if (request.method === 'POST') return new Response(null, { status: 404 })
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode('data: {"t":"hello","id":"s","token":"test"}\n\n'),
            )
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    },
    websocket: {
      open(ws) {
        ws.send('{"t":"hello","id":"ws"}')
      },
      message() {},
    },
  })
  const client = connect<never>('feed', {
    baseUrl: server.url.origin,
    reconnect: { min: 5, max: 10 },
    timeout: 2000,
  })
  const errors: number[] = []
  client.onError((e) => errors.push(e.status))
  try {
    expect(await outcome(client.call('send', 1))).toBe(503)
    for (let i = 0; i < 100 && client.id !== 'ws'; i++) await Bun.sleep(10)
    expect(errors).toEqual([404])
    expect(client.transport).toBe('websocket')
    expect(client.id).toBe('ws')
  } finally {
    client.close()
    await server.stop(true)
  }
})
