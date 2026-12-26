/**
 * `connect()` where there is no visitor. A server that renders an island opens nothing for it: the browser connects
 * once the island runs there. Server code that names a server (`baseUrl`) connects as a browser does.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { s } from '#openapi'
import type { LayoutModule, PageModule } from '#router'
import { createHandler } from '#server'
import { SSRNode } from '#server/runtime'
import { defineStore, useStore } from '#store'
import {
  type Connection,
  type ConnectOptions,
  channel,
  connect,
  webTransport,
} from '../../src/realtime/index.ts'
import { leavePage } from '../store/as-server.ts'

const chat = channel({
  client: { say: s.string() },
  server: { said: s.string() },
  rpc: { echo: { input: s.string(), output: s.string() } },
})
type Chat = typeof chat

const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket }
/** What was opened from here on, by URL. */
let opened: string[] = []
let back = () => {}
beforeEach(() => {
  back = leavePage()
  opened = []
  globalThis.fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      opened.push(String(input))
      return real.fetch(input, init)
    },
    { preconnect: real.fetch.preconnect },
  )
  globalThis.WebSocket = class extends real.WebSocket {
    constructor(url: string | URL) {
      opened.push(String(url))
      super(url)
    }
  }
})
afterEach(() => {
  Object.assign(globalThis, real)
  back()
})

/** All an island does with a connection, and what it can see of it. */
function use(c: Connection<Chat>): string {
  const seen: string[] = []
  const off = c.on('said', (text) => seen.push(text))
  c.onState((state) => seen.push(state))
  c.onError((problem) => seen.push(problem.title))
  c.emit('say', 'hello')
  const answered = () => seen.push('answered')
  // A call nobody catches: a rejection would end the process.
  void c.rpc.echo('a').then(answered)
  void c.call('echo', 'b').then(answered)
  off()
  const before = `${c.state} ${c.transport} ${c.id}`
  c.close()
  return [before, c.state, ...seen].join(' ')
}

const text = (html: string) => new SSRNode(html) as never

/** Renders a page whose island is `body`, inside `layout`: its status, and its HTML's text. */
async function render(body: PageModule['default'], layout?: LayoutModule): Promise<string> {
  const handler = createHandler({
    routes: [
      {
        id: '/',
        pattern: '/',
        page: { default: body },
        layouts: layout ? [layout] : [],
        error: {
          page: { default: (p) => text(`error ${p.status}`) },
          layouts: layout ? [layout] : [],
        },
      },
    ],
    manifest: { islands: {}, loader: '' },
    options: { renderTimeout: 1000 },
  })
  const res = await handler(new Request('http://localhost/', { headers: { accept: 'text/html' } }))
  return `${res.status} ${/<body>(.*)<\/body>/.exec(await res.text())?.[1]?.trim()}`
}

const IDLE = 'connecting null null closed'

const options: Record<string, ConnectOptions> = {
  "the page's own server": {},
  'another server': { baseUrl: 'http://127.0.0.1:9' },
  'SSE only': { transport: 'sse' },
  'SSE from another server': { transport: 'sse', baseUrl: 'http://127.0.0.1:9' },
  WebTransport: { transport: webTransport({ create: (url) => new WebTransport(url) }) },
}

for (const [where, how] of Object.entries(options))
  test(`an island that connects as it renders opens nothing on the server: ${where}`, async () => {
    expect(await render(() => text(use(connect<Chat>('chat', how))))).toBe(`200 ${IDLE}`)
    // An async component, after its first wait.
    const later = async () => {
      await Bun.sleep(1)
      return text(use(connect<Chat>('chat', how)))
    }
    expect(await render(later as never)).toBe(`200 ${IDLE}`)
    await Bun.sleep(20)
    expect(opened).toEqual([])
  })

test("a connection at the top of an island's file does nothing when a server loads and renders it", async () => {
  const shared = connect<Chat>('chat')
  expect([shared.state, shared.transport, shared.id]).toEqual(['connecting', null, null])
  expect(await render(() => text(use(shared)))).toBe(`200 ${IDLE}`)
  expect(opened).toEqual([])
  // Outside a render there is somebody to tell: server code that forgot the server's address.
  await expect(shared.call('echo', 'a')).rejects.toThrow('baseUrl')
})

test('an `app` store connects to another server, also when a page is the first to use it', async () => {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response('no', { status: 400 })),
    websocket: { open: (ws) => void ws.send('{"t":"hello","id":"a"}'), message() {} },
  })
  const news = defineStore(
    'render-news',
    () => ({ feed: connect<Chat>('chat', { baseUrl: `http://127.0.0.1:${server.port}` }) }),
    { scope: 'app' },
  )
  try {
    // The page's own connection opens nothing, before and after the store's.
    const page = () => {
      const [before, , after] = [use(connect('chat')), useStore(news), use(connect('chat'))]
      return text(`${before}, ${after}`)
    }
    expect(await render(page)).toBe(`200 ${IDLE}, ${IDLE}`)
    expect(opened).toHaveLength(1)
  } finally {
    useStore(news).feed.close()
    await server.stop(true)
  }
})

test("a loader calls a channel on another server, and an error page's loader does too", async () => {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response('no', { status: 400 })),
    websocket: {
      open: (ws) => void ws.send('{"t":"hello","id":"a"}'),
      message(ws, text) {
        const { t, id, d } = JSON.parse(String(text))
        if (t === 'rpc') ws.send(JSON.stringify({ t, id, d: `${d}!` }))
      },
    },
  })
  try {
    const layout: LayoutModule = {
      async loader() {
        const c = connect<Chat>('chat', { baseUrl: `http://127.0.0.1:${server.port}` })
        try {
          return await c.rpc.echo('news')
        } finally {
          c.close()
        }
      },
      default: ({ data, children }) => [text(`${data} `), children] as never,
    }
    expect(await render(() => text('page'), layout)).toBe('200 news! page')
    const broken = () => {
      throw new Error('this page fails, as the test wants')
    }
    expect(await render(broken, layout)).toBe('500 news! error 500')
    expect(opened).toHaveLength(3)
  } finally {
    await server.stop(true)
  }
})
