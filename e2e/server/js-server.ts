/** The conformance app on @fyrqo/serve (run on Bun, or bundled for Node and Deno). */
import { serveChannel } from '../../packages/fyrqo/src/realtime/server.ts'
import { compressor, serve } from '../../packages/fyrqo/src/serve/index.ts'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** What `/order` has written: twice for each order, with time in between. */
const orders = { first: 0, second: 0 }

const app = async (
  request: Request,
  platform: {
    env: Record<string, unknown>
    clientAddress: string | undefined
    upgradeWebSocket?: never
    observe?: { route: boolean; timing: boolean }
  },
) => {
  const url = new URL(request.url)
  if (url.pathname.startsWith('/_fyrqo/ch/'))
    return serveChannel({
      name: 'echo',
      mod: { say: async (_conn: unknown, data: unknown) => data },
      request,
      url,
      locals: {},
      upgrade: platform.upgradeWebSocket,
      defaults: { heartbeat: 25_000, maxMessageBytes: 65_536, transports: ['websocket', 'sse'] },
    })
  switch (url.pathname) {
    case '/echo':
      return Response.json({ method: request.method, body: await request.text() })
    case '/stream': {
      let i = 0
      return new Response(
        new ReadableStream({
          async pull(c) {
            await sleep(60)
            c.enqueue(new TextEncoder().encode(`chunk${i}\n`))
            if (++i === 3) c.close()
          },
        }),
        { headers: { 'content-type': 'text/plain; charset=utf-8', 'x-accel-buffering': 'no' } },
      )
    }
    case '/slow':
      await sleep(400)
      return new Response('done')
    case '/order':
      orders.first++
      await sleep(300)
      orders.second++
      return new Response('ordered')
    case '/orders':
      return Response.json(orders)
    case '/cookies': {
      const h = new Headers()
      h.append('set-cookie', 'a=1')
      h.append('set-cookie', 'b=2')
      return new Response('c', { headers: h })
    }
    case '/big':
      return new Response('a'.repeat(4000), {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    case '/env':
      return Response.json({ include: platform.env.FYRQO_ROUTES_INCLUDE ?? null })
    case '/whoami':
      return Response.json({ url: request.url, ip: platform.clientAddress ?? null })
    // What a Fyrqo app tells the server it asks: its route, and its phases.
    case '/routed': {
      const headers = new Headers({ 'x-fyrqo-route': '/items/[id]' })
      if (platform.observe?.timing) headers.set('x-fyrqo-timing', 'handler;dur=1')
      return new Response('routed', { headers })
    }
    case '/panic':
      throw new Error('boom')
    default:
      return new Response('Not found', { status: 404 })
  }
}

const args = (globalThis as { Deno?: { args: string[] } }).Deno?.args ?? process.argv.slice(2)
const setting = (name: string): string | undefined =>
  (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env.get(name) ??
  process.env[name]
const dir = setting('CONFORMANCE_STATIC')
const running = await serve(
  app as never,
  {
    host: '127.0.0.1',
    // Compression and the static files' `ETag` are opt-in: the checks cover both.
    static: { dir: dir as string, etag: true },
    compression: true,
    // A server made by hand compresses with the compression() plugin's code it is given (the build passes it).
    compress: compressor,
    health: true,
    requestId: true,
    trustProxy: 1,
    forwardedHost: true,
    limits: { bodyBytes: 1000 },
    shutdown: { timeout: 3000 },
    metrics: true,
    logs: true,
    // The collector is the suite's (`OTEL_EXPORTER_OTLP_ENDPOINT`), and it is busy.
    telemetry: { batch: 10 },
    profile: true,
    env: { FYRQO_PROFILE_TOKEN: 'conformance-profile' },
    workers: 1,
    // What one of the checks runs the server with.
    ...JSON.parse(setting('CONFORMANCE_OPTIONS') ?? '{}'),
  },
  args,
)
console.log(`ready ${running.port}`)
