/**
 * What `fetchPublic` connects with: `node:http`, which Node, Bun and Deno have. A request goes to an address as a
 * number, so nobody looks the name up again. The name is there for TLS and for `Host` alone.
 */
import { isBodyless } from '#config/http'
import { ipBytes } from '#config/ip'
import { isPublicAddress } from './public-address.ts'

/** The parts of Node's modules used here: server code has no types of Node's own. */
interface Emitter {
  on(event: string, listener: (value: never) => void): unknown
  once(event: string, listener: (value: never) => void): unknown
}
interface Readable extends Emitter, AsyncIterable<Uint8Array> {
  read(size: number): Uint8Array | null
  unshift(chunk: Uint8Array): void
  resume(): void
  destroy(error?: unknown): void
}
interface Zlib {
  createGunzip(): unknown
  createInflate(): unknown
  createInflateRaw(): unknown
  createBrotliDecompress(): unknown
}
interface Dns {
  promises: { lookup(name: string, options: { all: true }): Promise<{ address: string }[]> }
}
/** The head of an answer, and its body to read. */
export interface Answer extends Readable {
  statusCode?: number
  statusMessage?: string
  rawHeaders: string[]
}
interface Outgoing extends Emitter {
  once(event: 'upgrade', listener: (head: unknown, socket: { destroy(): void }) => void): unknown
  once(event: string, listener: (value: never) => void): unknown
  end(body: Uint8Array): void
  destroy(): void
}
interface HttpModule {
  Agent: new (options: object) => unknown
  request(options: object): Outgoing
}
interface StreamModule {
  pipeline(from: Readable, to: unknown, done: () => void): Readable
}
interface Modules {
  'node:dns': Dns
  'node:http': HttpModule
  'node:https': HttpModule
  'node:stream': StreamModule
  'node:zlib': Zlib
}
interface Host {
  getBuiltinModule?<K extends keyof Modules>(id: K): Modules[K] | undefined
}

/** What a host gives to connect with. */
export interface Net {
  http: HttpModule
  https: HttpModule
  stream: StreamModule
  zlib: Zlib
  /** Every address of a name, asked for once. */
  lookup(name: string): Promise<string[]>
  /** For the tests alone, whose servers are on this machine: where to connect for an address that was checked. */
  dial?: (address: string, port: number) => { host: string; port: number; ca?: string }
}

/**
 * The first Deno whose `node:http` was seen to do all of this. In 2.2 a body that is let go ends the process, and one
 * that ignores `proxyEnv` would send the request to the environment's proxy.
 */
const DENO = [2, 9] as const

/** Whether this runtime's `node:http` holds what this module says. */
export function holds(version: string | undefined): boolean {
  if (version === undefined) return true
  const [major = 0, minor = 0] = version.split('.').map(Number)
  return major > DENO[0] || (major === DENO[0] && minor >= DENO[1])
}

/** Node's modules, or `undefined` where the host has none that hold. */
export function hostNet(): Net | undefined {
  if (!holds(Reflect.get(globalThis, 'Deno')?.version?.deno)) return undefined
  const host: Host | undefined = Reflect.get(globalThis, 'process')
  const dns = host?.getBuiltinModule?.('node:dns')
  const http = host?.getBuiltinModule?.('node:http')
  const https = host?.getBuiltinModule?.('node:https')
  const stream = host?.getBuiltinModule?.('node:stream')
  const zlib = host?.getBuiltinModule?.('node:zlib')
  if (!dns || !http || !https || !stream || !zlib) return undefined
  const lookup = async (name: string): Promise<string[]> =>
    (await dns.promises.lookup(name, { all: true })).map(({ address }) => address)
  return { http, https, stream, zlib, lookup }
}

/** The address that is the host of `url`, or `undefined` for a name. The URL parser has made one spelling of it. */
export function literalOf({ hostname }: URL): string | undefined {
  const text = hostname.startsWith('[') ? hostname.slice(1, -1) : hostname
  return ipBytes(text) ? text : undefined
}

/**
 * Whether what the URL says by itself may be public: its address is, or it has a name to look up that is not this
 * machine's own (RFC 6761).
 */
export function mayBePublic(url: URL): boolean {
  const literal = literalOf(url)
  if (literal !== undefined) return isPublicAddress(literal)
  return url.hostname !== '' && !/(?:^|\.)localhost\.?$/.test(url.hostname)
}

function headersOf(url: URL, request: Request, body: Uint8Array): Record<string, string> {
  const headers: Record<string, string> = { ...Object.fromEntries(request.headers) }
  headers.host = url.host
  headers.connection = 'close'
  if (body.byteLength > 0 || /^(?:POST|PUT|PATCH)$/.test(request.method))
    headers['content-length'] = String(body.byteLength)
  return headers
}

/** Sends one request to one address, and gives the head of its answer. */
export function exchange(
  net: Net,
  address: string,
  request: Request,
  body: Uint8Array,
  signal: AbortSignal,
): Promise<Answer> {
  const url = new URL(request.url)
  const secure = url.protocol === 'https:'
  const at = Number(url.port) || (secure ? 443 : 80)
  const { host, port, ca } = net.dial?.(address, at) ?? { host: address, port: at }
  const module = secure ? net.https : net.http
  // `proxyEnv`: Node and Deno can take a proxy from the environment, which looks the name up itself. Here it is empty.
  const agent = new module.Agent({ keepAlive: false, proxyEnv: {} })
  const options = {
    host,
    port,
    agent,
    method: request.method,
    path: url.pathname + url.search,
    headers: headersOf(url, request, body),
    // Without a name (an address in the URL) the certificate has to be for the address.
    ...(secure && { servername: literalOf(url) ? '' : url.hostname.replace(/\.$/, '') }),
    ...(ca && { ca }),
  }
  return new Promise((resolve, reject) => {
    const sent = module.request(options)
    let answer: Answer | undefined
    const stop = (): void => {
      reject(signal.reason)
      if (answer) answer.destroy(signal.reason)
      else sent.destroy()
    }
    signal.addEventListener('abort', stop, { once: true })
    // Kept for what goes wrong later too: where the body is read, it says so.
    sent.on('error', (e) => reject(e))
    // A 101 that nobody asked for is no answer, and the connection speaks no HTTP any more.
    const switched = (connection: { destroy(): void }): void => {
      connection.destroy()
      reject(new Error('the server switched to another protocol (101)'))
    }
    sent.once('response', (head: Answer) => {
      head.on('error', () => {})
      // Without the headers of a switch it comes as an answer.
      if (head.statusCode === 101) return switched(sent)
      answer = head
      resolve(head)
    })
    sent.once('upgrade', (_, socket) => switched(socket))
    sent.once('close', () => reject(new Error('the connection closed before the answer')))
    sent.end(body)
  })
}

/** Whether a `deflate` body has the zlib header that it should have: some servers send none, and every browser reads it. */
async function hasZlibHeader(answer: Answer): Promise<boolean> {
  await new Promise<void>((go) => {
    for (const event of ['readable', 'end', 'error', 'close']) answer.once(event, () => go())
  })
  const first = answer.read(1)
  if (!first) return true
  answer.unshift(first)
  return ((first[0] ?? 0) & 0x0f) === 8
}

/** The body without the coding it was sent in, as `fetch` gives it. Another coding is left as it is. */
async function decoded({ zlib, stream }: Net, answer: Answer, coding?: string): Promise<Readable> {
  let decoder: unknown
  if (coding === 'gzip' || coding === 'x-gzip') decoder = zlib.createGunzip()
  else if (coding === 'br') decoder = zlib.createBrotliDecompress()
  else if (coding === 'deflate')
    decoder = (await hasZlibHeader(answer)) ? zlib.createInflate() : zlib.createInflateRaw()
  // An error of either ends both, and shows where the body is read.
  return decoder ? stream.pipeline(answer, decoder, () => {}) : answer
}

/** `body` for a `Response`. Not Node's `toWeb`: with that of Deno 2.2, a body that is let go can end the process. */
function streamOf(body: Readable): ReadableStream<Uint8Array> {
  const chunks = body[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(to) {
      const { done, value } = await chunks.next()
      if (done) to.close()
      else to.enqueue(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))
    },
    cancel: () => body.destroy(),
  })
}

/** The answer as a `Response`, as the platform's `fetch` would give it. One that is no answer ends its connection. */
export async function responseOf(net: Net, answer: Answer, request: Request): Promise<Response> {
  try {
    return await made(net, answer, request)
  } catch (e) {
    answer.destroy()
    throw e
  }
}

async function made(net: Net, answer: Answer, request: Request): Promise<Response> {
  const { statusCode: status = 0, statusMessage: statusText = '', rawHeaders } = answer
  const headers = new Headers()
  for (let i = 0; i + 1 < rawHeaders.length; i += 2)
    headers.append(rawHeaders[i] ?? '', rawHeaders[i + 1] ?? '')
  let body: ReadableStream | null = null
  if (request.method === 'HEAD' || isBodyless(status)) answer.destroy()
  else {
    const coding = headers.get('content-encoding')?.trim().toLowerCase()
    body = streamOf(await decoded(net, answer, coding))
  }
  const response = new Response(body, { status, statusText, headers })
  const url = new URL(request.url)
  url.hash = ''
  Object.defineProperty(response, 'url', { value: url.href })
  return response
}
