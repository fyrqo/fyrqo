/**
 * The app of `connections.test.ts`. Node runs this file with the server's options as its argument: it serves the app
 * and prints its port.
 */
import type { Conn } from '../../src/realtime/index.ts'
import { serveNode } from '../../src/serve/hosts/node.ts'
import type { AppLike } from '../../src/serve/types.ts'
import { createHandler } from '../../src/server/index.ts'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** What the app saw where no answer says it: `GET /log`. */
const log: string[] = []

/** Everything `body` still gives: its size, or why it ended early. */
async function rest(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> {
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return `${size} bytes`
      size += value.byteLength
    }
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

const decode = (bytes: ArrayBuffer | Uint8Array): string => new TextDecoder().decode(bytes)

/** The size of `/large`. */
export const LARGE = 30_000_000

/** Every way to read a request's body, which is `1234`: `POST /work?read=<name>`. */
export const WAYS: Record<string, (request: Request) => Promise<unknown>> = {
  arrayBuffer: async (request) => decode(await request.arrayBuffer()),
  blob: async (request) => (await request.blob()).text(),
  body: (request) => new Response(request.body).text(),
  bytes: async (request) => decode(await request.bytes()),
  clone: (request) => Promise.all([request.clone().text(), request.text()]),
  copy: (request) => new Request(request).text(),
  formData: async (request) => [...(await request.formData()).keys()][0],
  json: (request) => request.json(),
  text: (request) => request.text(),
}

/** Handlers of `held` that are at work, by their room: `GET /go?room=…` ends one. */
const held = new Map<string | null, () => void>()

/** One channel, `box`: calls that take their time, or for ever. */
const channels = createHandler({
  routes: [],
  manifest: { islands: {}, loader: '' },
  // More than the default, 64 KiB.
  options: { realtime: { maxMessageBytes: 100_000 } },
  channels: {
    box: {
      never: () => new Promise(() => {}),
      held: (conn: Conn) =>
        new Promise<void>((resolve) => held.set(conn.url.searchParams.get('room'), resolve)),
      slow: async (_: Conn, data: unknown) => {
        await sleep(50)
        return data
      },
      echo: (_: Conn, data: unknown) => data,
      leave: (conn: Conn) => void log.push(`${conn.url.searchParams.get('room')}: left`),
    },
  },
})

export const app: AppLike = async (request, platform) => {
  const url = new URL(request.url)
  if (url.pathname.startsWith('/_fyrqo/')) return channels(request, platform)
  const status = Number(url.searchParams.get('status') ?? 200)
  const id = url.searchParams.get('id')
  if (url.pathname === '/log') return Response.json(log)
  if (url.pathname === '/go') held.get(url.searchParams.get('room'))?.()
  const ms = Number(url.searchParams.get('ms'))
  // Works for a while, and reads the body before that (`read`), after it (`late`) or never.
  if (url.pathname === '/work') {
    if (id) request.signal.addEventListener('abort', () => log.push(`${id}: the visitor left`))
    try {
      const body = await WAYS[url.searchParams.get('read') ?? '']?.(request)
      await sleep(ms)
      const late = url.searchParams.has('late') ? (await request.text()).length : 0
      return new Response(`done ${body ?? late}`)
    } catch {
      return new Response(null, { status: 499 })
    }
  }
  // More than the buffers of a connection hold.
  if (url.pathname === '/large') {
    const large = new Uint8Array(LARGE)
    return new Response(large, { headers: { 'content-length': `${LARGE}` } })
  }
  // Two pieces with a silence between them.
  if (url.pathname === '/stream') {
    const pieces = ['first', 'last'].map((piece) => new TextEncoder().encode(piece))
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        controller.enqueue(pieces.shift())
        if (pieces.length === 0) controller.close()
        else await sleep(ms)
      },
    })
    return new Response(stream)
  }
  if (!request.body) return new Response('second')
  if (url.pathname === '/unread') return new Response(null, { status })
  // The visitor's upload, read to its end or to its failure.
  if (url.pathname === '/read') {
    try {
      return new Response(`${(await request.arrayBuffer()).byteLength}`)
    } catch (e) {
      const why = e === request.signal.reason ? "the signal's reason" : String(e)
      log.push(`${id}: ${why}, aborted: ${request.signal.aborted}`)
      return new Response(null, { status: 499 })
    }
  }
  const reader = request.body.getReader()
  if (url.pathname === '/late') {
    void sleep(50).then(async () => log.push(`${id}: ${await rest(reader)}`))
    return new Response(null, { status })
  }
  const first = await reader.read()
  if (url.pathname === '/cancel') await reader.cancel()
  // Reads on after the answer, not in one go.
  if (url.pathname === '/behind')
    void sleep(100).then(async () => {
      log.push(`${id}: ${first.value?.byteLength} + ${await rest(reader)}`)
    })
  return new Response(null, { status })
}

const options = process.argv[2]
if (options?.startsWith('{')) {
  const running = await serveNode(app, JSON.parse(options))
  console.log(`PORT ${running.port}`)
}
