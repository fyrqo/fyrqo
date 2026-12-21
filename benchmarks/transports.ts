/** Opt-in, single-flight transport measurements. See benchmarks/README.md for boundaries. */
import { contract, s, unaryRpc } from '../packages/fyrqo/src/openapi/index.ts'
import {
  acceptWebTransport,
  type Conn,
  connect,
  webTransport,
} from '../packages/fyrqo/src/realtime/index.ts'
import { serveBun } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { createHandler } from '../packages/fyrqo/src/server/handler.ts'

const samples = Number(process.argv[2] ?? 256)
const only = process.argv[3]
if (!Number.isSafeInteger(samples) || samples < 1 || samples > 10_000)
  throw new Error('Pass 1–10000 samples')
const rows: Record<string, number | string>[] = []
async function measure(transport: string, operation: () => Promise<void>) {
  await operation()
  const elapsed: number[] = []
  let rss = process.memoryUsage.rss()
  for (let i = 0; i < samples; i++) {
    const started = performance.now()
    await operation()
    elapsed.push(performance.now() - started)
    rss = Math.max(rss, process.memoryUsage.rss())
  }
  elapsed.sort((a, b) => a - b)
  const at = (q: number) => elapsed[Math.ceil(samples * q) - 1]
  rows.push({ transport, samples, p50Ms: at(0.5) ?? 0, p99Ms: at(0.99) ?? 0, rssBytes: rss })
}

const app = createHandler({
  routes: [],
  manifest: { islands: {}, loader: '' },
  options: { realtime: { transports: ['sse', 'websocket', 'webtransport'] } },
  channels: { echo: { echo: (_conn: Conn, input: unknown) => input } },
})
async function channel(kind: 'websocket' | 'sse' | 'webtransport') {
  const server =
    kind === 'webtransport'
      ? undefined
      : await serveBun(app, { port: 0, host: '127.0.0.1', shutdown: { signals: false } })
  const transport =
    kind === 'webtransport'
      ? webTransport({
          create(url) {
            const upstream = new TransformStream<Uint8Array, Uint8Array>()
            const downstream = new TransformStream<Uint8Array, Uint8Array>()
            const closed = acceptWebTransport(app, new Request(url), {
              readable: upstream.readable,
              writable: downstream.writable,
            })
            return {
              ready: Promise.resolve(),
              closed,
              close() {},
              createBidirectionalStream: async () => ({
                readable: downstream.readable,
                writable: upstream.writable,
              }),
            }
          },
        })
      : kind
  const client = connect<unknown>('echo', {
    baseUrl: server?.url.origin ?? 'https://example.org',
    transport,
    reconnect: false,
  })
  try {
    await measure(kind, async () => {
      if ((await client.call('echo', 'ok')) !== 'ok') throw new Error('Incorrect channel response')
    })
  } finally {
    client.close()
    await server?.stop()
  }
}

const schema = s.object({ value: s.string() })
const rpc = unaryRpc(
  contract({ method: 'POST', path: '/Echo/Send', body: schema, responses: { 200: schema } }),
)
const bodies = {
  json: new TextEncoder().encode('{"value":"ok"}'),
  proto: Uint8Array.of(10, 2, 111, 107),
  grpc: Uint8Array.of(0, 0, 0, 0, 4, 10, 2, 111, 107),
}
for (const kind of ['json', 'proto', 'grpc'] as const) {
  if (only && kind !== only) continue
  await measure(kind, async () => {
    const request = new Request('https://example.org/Echo/Send', {
      method: 'POST',
      body: bodies[kind],
      headers: { 'content-type': `application/${kind}`, 'connect-protocol-version': '1' },
    })
    const answer = await rpc.handle(request, (value) => value)
    const result = new Uint8Array(await answer.arrayBuffer())
    if (
      !answer.ok ||
      result.length !== bodies[kind].length ||
      result.some((b, i) => b !== bodies[kind][i])
    )
      throw new Error('Incorrect RPC response')
  })
}
for (const kind of ['websocket', 'sse', 'webtransport'] as const) {
  if (!only || kind === only) await channel(kind)
}
if (rows.length === 0) throw new Error('Unknown transport')
console.log(JSON.stringify(rows))
