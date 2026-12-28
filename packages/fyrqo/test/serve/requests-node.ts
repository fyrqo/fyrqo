// Runs in real Node: what its server does with requests that Bun's `node:http` does not show.
import assert from 'node:assert/strict'
import { Agent, get, type IncomingMessage } from 'node:http'
import { serveNode } from '../../src/serve/hosts/node.ts'
import { createHandler, json } from '../../src/server/index.ts'
import { c, hole, props, ssr } from '../../src/server/runtime.ts'

const KEPT = 20_000
const left = new Map<string, Promise<unknown>>()
/** Something large that lives as long as its request. */
const load = (ctx: { locals: object }): void => {
  Object.assign(ctx.locals, { load: Array.from({ length: KEPT }, (_, i) => i) })
}
const aborted = (signal: AbortSignal): Promise<string> =>
  new Promise((done) => signal.addEventListener('abort', () => done(signal.reason.name)))

const List = (p: object) => ssr(`<b>${String(Reflect.get(p, 'of'))}</b>`)
const app = createHandler({
  routes: [
    {
      id: 'text',
      pattern: '/text',
      layouts: [],
      endpoint: {
        GET(ctx) {
          load(ctx)
          return json({ path: ctx.path, address: { ...ctx.platform }.clientAddress })
        },
      },
    },
    {
      id: 'page',
      pattern: '/page',
      layouts: [],
      page: {
        loader(ctx) {
          load(ctx)
          return ctx.locals
        },
        // As the compiler writes `<List of={data.load.slice(0, 2)} />`.
        default: ({ data }: { data: { load: number[] } }) =>
          ssr(hole(c(List, props('*of', { of: () => data.load.slice(0, 2) })))) as never,
      },
    },
    {
      id: 'small',
      pattern: '/small',
      layouts: [],
      endpoint: { GET: () => json(null) },
    },
    {
      id: 'large',
      pattern: '/large',
      layouts: [],
      endpoint: { GET: () => new Response('é'.repeat(1_000_000)) },
    },
    {
      id: 'wait',
      pattern: '/wait',
      layouts: [],
      endpoint: {
        async GET({ request }) {
          const copy = request.clone()
          const all = { request, copy, second: copy.clone(), made: new Request(copy) }
          for (const [name, { signal }] of Object.entries(all)) left.set(name, aborted(signal))
          await left.get('request')
          return json(null)
        },
      },
    },
  ],
  manifest: { islands: {}, loader: '' },
})
const server = await serveNode(app, { port: 0, host: '127.0.0.1', reserve: 0 })
const origin = new URL(server.url).origin
const agent = new Agent({ keepAlive: true, maxSockets: 1 })
const ask = (path: string): Promise<{ res: IncomingMessage; text: string }> =>
  new Promise((done, failed) => {
    get(`${origin}${path}`, { agent }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (piece: string) => {
        text += piece
      })
      res.on('end', () => done({ res, text }))
    }).on('error', failed)
  })

try {
  // An answer that is all there says how long it is, whatever its size.
  const small = await ask('/text')
  assert.equal(small.text, '{"path":"/text","address":"127.0.0.1"}')
  assert.equal(small.res.headers['content-length'], String(small.text.length))
  assert.equal(small.res.headers['transfer-encoding'], undefined)
  const large = await ask('/large')
  assert.equal(large.text.length, 1_000_000)
  assert.equal(large.res.headers['content-length'], '2000000')
  assert.match((await ask('/page')).text, /<b>0,1<\/b>/)

  // The quick garbage collection takes a request that is answered, and all that belongs to it.
  const { gc } = globalThis
  assert(gc, 'run with --expose-gc')
  /** The bytes that `times` answers leave behind. */
  const stay = async (path: string, times: number): Promise<number> => {
    for (let i = 0; i < 50; i++) await ask(path)
    gc()
    const before = process.memoryUsage().heapUsed
    for (let i = 0; i < times; i++) await ask(path)
    // Twice: what has just been made stays once.
    gc({ type: 'minor' })
    gc({ type: 'minor' })
    return process.memoryUsage().heapUsed - before
  }
  for (const path of ['/text', '/page']) {
    const bytes = await stay(path, 100)
    assert(bytes < 20 * KEPT * 8, `${path}: ${bytes} bytes stay of 100 requests`)
  }
  const bytes = await stay('/small', 3000)
  assert(bytes < 3000 * 900, `${bytes} bytes stay of 3,000 small requests`)

  // A visitor who leaves is heard in the request, its copies, and what is made of them.
  const leaving = get(`${origin}/wait`)
  leaving.on('error', () => {})
  while (left.size < 4) await new Promise((next) => setTimeout(next, 5))
  leaving.destroy()
  for (const [name, reason] of left) assert.equal(await reason, 'AbortError', name)
} finally {
  agent.destroy()
  await server.stop()
}
