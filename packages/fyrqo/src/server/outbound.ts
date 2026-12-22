/**
 * `fetch` in the app's server code (RFC 0025): the platform's own, within `server.fetch`, so a call one runtime
 * refuses the other refuses too. The build points the free `fetch` of the app's server modules here; the global is
 * left alone and read at each call, so a test's `mockFetch` still answers.
 *
 * What it adds to the platform's `fetch`, as the Rust runtime does: one timeout for the whole call (redirects and
 * the body included), redirects followed here (counted, each target checked against `allow`, `Authorization`,
 * `Cookie` and `Host` dropped on the way to another origin, as the Fetch standard and undici do), a cap on the
 * bytes `text()`, `json()`, `arrayBuffer()`, `bytes()` and `blob()` read, and a cap on the calls to one origin at a
 * time. Its errors are the same on every host: a `TypeError` (`fetch failed`, or which limit), or the `TimeoutError`
 * of `timeoutMs`. A call's turn at its origin ends when the answer's head arrives, as on the Rust runtime: code that
 * waits for several calls before reading any (`Promise.all`) never holds turns another request waits for.
 */
import * as d from '#config/defaults'
import type * as Spec from '#spec'

interface Limits {
  timeoutMs: number
  responseBytes: number
  redirects: number
  perHost: number
  allow: readonly string[] | undefined
}

let limits: Limits = limitsOf(undefined)

function limitsOf(o: Spec.FetchOptions | undefined): Limits {
  return {
    timeoutMs: o?.timeoutMs ?? d.FETCH_TIMEOUT,
    responseBytes: o?.responseBytes ?? d.FETCH_RESPONSE_BYTES,
    redirects: o?.redirects ?? d.FETCH_REDIRECTS,
    perHost: Math.max(1, o?.connectionsPerHost ?? d.FETCH_CONNECTIONS_PER_HOST),
    allow: o?.allow?.map((h) => h.toLowerCase()),
  }
}

/** Sets the limits of the app this bundle serves: `createHandler` calls it with `options.fetch`. */
export function configureFetch(options: Spec.FetchOptions | undefined): void {
  limits = limitsOf(options)
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
/** Not carried to another origin: credentials (Fetch) and what undici drops with them. */
const CROSS_ORIGIN_DROPPED = ['authorization', 'proxy-authorization', 'cookie', 'host']
/** Dropped with a body a redirect doesn't send again (Fetch's request-body-header names). */
const BODY_HEADERS = ['content-encoding', 'content-language', 'content-location', 'content-type']
/** The connection's own headers: the client sets them, never the call. */
const CONNECTION_HEADERS = [
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'content-length',
]
const FORBIDDEN_METHODS = new Set(['CONNECT', 'TRACE', 'TRACK'])

/** The calls in flight to each origin, and those waiting their turn. */
const origins = new Map<string, { active: number; waiting: (() => void)[] }>()

async function acquire(origin: string, max: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  let o = origins.get(origin)
  if (!o) {
    o = { active: 0, waiting: [] }
    origins.set(origin, o)
  }
  if (o.active < max) {
    o.active++
    return
  }
  const queue = o.waiting
  await new Promise<void>((resolve, reject) => {
    const go = (): void => {
      signal.removeEventListener('abort', stop)
      resolve()
    }
    const stop = (): void => {
      queue.splice(queue.indexOf(go), 1)
      reject(signal.reason)
    }
    queue.push(go)
    signal.addEventListener('abort', stop, { once: true })
  })
}

/** Ends a call's turn: the next waiting call takes it over. */
function release(origin: string): void {
  const o = origins.get(origin)
  if (!o) return
  const next = o.waiting.shift()
  if (next) next()
  else if (--o.active <= 0) origins.delete(origin)
}

/** Whether `allow` lets a call reach `url`: a host, a host and port, or `*.domain` for its subdomains. */
export function allowedHost(url: URL, allow: readonly string[] | undefined): boolean {
  if (!allow) return true
  const host = url.hostname.toLowerCase()
  const withPort = url.host.toLowerCase()
  return allow.some(
    (a) => a === host || a === withPort || (a.startsWith('*.') && host.endsWith(a.slice(1))),
  )
}

/** The target of one exchange: http or https, and a host `allow` lets through. */
function target(href: string, at: Limits): URL {
  const url = new URL(href)
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new TypeError(`fetch: ${url.protocol} URLs are not supported in server code`)
  if (!allowedHost(url, at.allow))
    throw new TypeError(`fetch: ${url.host} is not in server.fetch.allow`)
  return url
}

/** One call: its deadline, the caller's signal, and the origin whose turn it holds. */
class Call {
  readonly signal: AbortSignal
  private readonly timer: ReturnType<typeof setTimeout>
  private origin: string | undefined
  private ended = false
  constructor(
    timeoutMs: number,
    private readonly perHost: number,
    caller: AbortSignal | null,
  ) {
    const own = new AbortController()
    const reason = new DOMException(
      `fetch: no answer within ${timeoutMs} ms (server.fetch.timeoutMs)`,
      'TimeoutError',
    )
    this.timer = setTimeout(() => own.abort(reason), timeoutMs)
    // A call whose body is never read must not keep a process alive until its deadline (Node and Bun's timers).
    const t: unknown = this.timer
    if (typeof t === 'object' && t !== null && 'unref' in t && typeof t.unref === 'function')
      t.unref()
    this.signal = caller ? AbortSignal.any([caller, own.signal]) : own.signal
    this.signal.addEventListener('abort', () => this.end(), { once: true })
  }

  /**
   * One request and its response's head, in the origin's turn. `input` is the URL, or the caller's own request
   * when its body is a stream. Errors other than the signal's are `fetch failed`.
   */
  async exchange(url: URL, input: URL | Request, init: RequestInit): Promise<Response> {
    await acquire(url.origin, this.perHost, this.signal)
    this.origin = url.origin
    if (this.ended) {
      this.free()
      throw this.signal.reason
    }
    try {
      return await globalThis.fetch(input, { ...init, redirect: 'manual', signal: this.signal })
    } catch (e) {
      if (this.signal.aborted) throw this.signal.reason
      throw new TypeError('fetch failed', { cause: e })
    }
  }

  /** Lets the origin's turn go: the answer's head is here. */
  free(): void {
    if (this.origin === undefined) return
    release(this.origin)
    this.origin = undefined
  }

  end(): void {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.timer)
    this.free()
  }
}

/** The body a 307 or 308 sends again: one the call gave as a value, not a stream (Fetch: a body with a source). */
function source(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): BodyInit | null | 'stream' {
  const body = init?.body
  if (body === undefined) return input instanceof Request && input.body ? 'stream' : null
  if (body === null) return null
  return body instanceof ReadableStream ? 'stream' : body
}

/** The next request of a redirect (Fetch, HTTP-redirect fetch), or a `TypeError` where Fetch fails it. */
function follow(
  status: number,
  from: URL,
  location: string,
  method: string,
  headers: Headers,
  body: BodyInit | null | 'stream',
): { url: URL; method: string; headers: Headers; body: BodyInit | null | 'stream' } {
  let url: URL
  try {
    url = new URL(location, from)
  } catch {
    throw new TypeError(`fetch: the redirect to ${location} is not a valid URL`)
  }
  const next = new Headers(headers)
  let m = method
  let b = body
  if (
    ((status === 301 || status === 302) && m === 'POST') ||
    (status === 303 && m !== 'GET' && m !== 'HEAD')
  ) {
    m = 'GET'
    b = null
    for (const h of BODY_HEADERS) next.delete(h)
  }
  if (b === 'stream')
    throw new TypeError('fetch: a streamed body cannot be sent again on a redirect')
  if (url.origin !== from.origin) for (const h of CROSS_ORIGIN_DROPPED) next.delete(h)
  return { url, method: m, headers: next, body: b }
}

const tooLarge = (max: number): TypeError =>
  new TypeError(`fetch: the response is over ${max} bytes (server.fetch.responseBytes)`)

/** `readBounded` for a body of a known `length`: refused before reading when over `max`. */
async function readKnown(
  res: Response,
  length: number,
  max: number,
  call: Call,
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    if (length > max) {
      await res.body?.cancel().catch(() => {})
      throw tooLarge(max)
    }
    const bytes = new Uint8Array(
      await Response.prototype.arrayBuffer.call(res).catch((e: unknown) => {
        throw call.signal.aborted ? call.signal.reason : new TypeError('fetch failed', { cause: e })
      }),
    )
    if (bytes.byteLength > max) throw tooLarge(max)
    return bytes
  } finally {
    call.end()
  }
}

/** Reads `res`'s body into memory, at most `max` bytes, within the call's deadline. */
async function readBounded(
  res: Response,
  max: number,
  call: Call,
): Promise<Uint8Array<ArrayBuffer>> {
  if (res.bodyUsed) throw new TypeError('fetch: the body has already been read')
  // A length known up front (and no coding the platform decodes): the platform's own read, at its speed.
  const length = Number(res.headers.get('content-length') ?? Number.NaN)
  if (Number.isSafeInteger(length) && !res.headers.has('content-encoding'))
    return readKnown(res, length, max, call)
  const body = res.body
  if (!body) {
    call.end()
    return new Uint8Array(0)
  }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const step = await reader.read().catch((e: unknown) => {
        throw call.signal.aborted ? call.signal.reason : new TypeError('fetch failed', { cause: e })
      })
      if (step.done) break
      size += step.value.byteLength
      if (size > max) {
        await reader.cancel().catch(() => {})
        throw tooLarge(max)
      }
      chunks.push(step.value)
    }
  } finally {
    call.end()
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

/** The response, with its body read within `responseBytes`, and `redirected` as Fetch has it. */
function bounded(res: Response, redirected: boolean, call: Call, max: number): Response {
  if (redirected) Object.defineProperty(res, 'redirected', { value: true })
  if (!res.body) call.end()
  const bytes = (): Promise<Uint8Array<ArrayBuffer>> => readBounded(res, max, call)
  const text = async (): Promise<string> => new TextDecoder().decode(await bytes())
  const own = (name: string, value: () => Promise<unknown>): void => {
    Object.defineProperty(res, name, { value, configurable: true })
  }
  own('bytes', bytes)
  own('arrayBuffer', async () => (await bytes()).buffer)
  own('text', text)
  own('json', async (): Promise<unknown> => JSON.parse(await text()))
  own(
    'blob',
    async () => new Blob([await bytes()], { type: res.headers.get('content-type') ?? '' }),
  )
  return res
}

/** The method as Fetch normalizes it, refusing the ones it forbids. */
function methodOf(request: Request): string {
  const m = request.method
  if (FORBIDDEN_METHODS.has(m.toUpperCase())) throw new TypeError(`fetch: ${m} is not allowed`)
  return m
}

/** `fetch` for the app's server code: the platform's, within `server.fetch` (see the module's comment). */
export async function fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const at = limits
  const href = input instanceof Request ? input.url : String(input)
  // The message the Rust runtime gives, not the platform's own (Bun's names no URL).
  if (!URL.canParse(href)) throw new TypeError(`fetch: ${href} is not a valid URL`)
  const first = new Request(input, init)
  let method = methodOf(first)
  let body = source(input, init)
  if (body !== null && (method === 'GET' || method === 'HEAD'))
    throw new TypeError(`fetch: a ${method} request cannot have a body`)
  let headers = new Headers(first.headers)
  for (const h of CONNECTION_HEADERS) headers.delete(h)
  // Fetch's type for a text body, which some platforms leave out.
  if (typeof body === 'string' && !headers.has('content-type'))
    headers.set('content-type', 'text/plain;charset=UTF-8')
  // One `User-Agent` on every runtime, unless the call sets its own.
  if (!headers.has('user-agent')) headers.set('user-agent', d.FETCH_USER_AGENT)
  const call = new Call(
    at.timeoutMs,
    at.perHost,
    init?.signal ?? (input instanceof Request ? input.signal : null),
  )
  try {
    let url = target(first.url, at)
    for (let hops = 0; ; hops++) {
      // A streamed body goes once, in the caller's own request; a 307 or 308 then fails (`follow`).
      const res =
        body === 'stream'
          ? await call.exchange(url, first, { headers })
          : await call.exchange(url, url, { method, headers, body })
      // The answer is here: the origin's next call may go.
      call.free()
      const location = res.headers.get('location')
      if (!REDIRECT_STATUSES.has(res.status) || location === null)
        return bounded(res, hops > 0, call, at.responseBytes)
      await res.body?.cancel().catch(() => {})
      if (hops >= at.redirects)
        throw new TypeError(`fetch: more than ${at.redirects} redirects (server.fetch.redirects)`)
      const next = follow(res.status, url, location, method, headers, body)
      url = target(next.url.href, at)
      ;({ method, headers, body } = next)
    }
  } catch (e) {
    call.end()
    throw e
  }
}
