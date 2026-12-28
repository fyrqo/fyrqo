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
 *
 * The rest is the platform's: each option of the call goes to each of its requests, the standard's (`cache`,
 * `credentials`) and the host's own (`proxy`, `tls`, `dispatcher`, `cf`). `redirect: 'manual'` and `'error'` are one
 * request, which the platform answers.
 */
import * as d from '#config/defaults'
import { isForbiddenMethod } from '#config/http'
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
    perHost: (o?.connectionsPerHost ?? d.FETCH_CONNECTIONS_PER_HOST) || Number.POSITIVE_INFINITY,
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
/** The options a call's requests get from here; the others go to the platform as they are. */
const OWN_OPTIONS = ['method', 'headers', 'body', 'redirect', 'signal', 'integrity']
/** What a `Request` says of the way it is fetched. */
const REQUEST_OPTIONS = [
  'cache',
  'cf',
  'credentials',
  'keepalive',
  'mode',
  'referrer',
  'referrerPolicy',
]

/** The calls in flight to each origin, and those waiting their turn. */
const origins = new Map<string, { active: number; waiting: (() => void)[] }>()

async function acquire(origin: string, max: number, signal: AbortSignal): Promise<void> {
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

/** An address without a user name or a password, as Fetch wants it: Bun would send them, and Node's error names them. */
function addressOf(href: string): URL {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    // The message the Rust runtime gives, not the platform's own (Bun's names no URL).
    throw new TypeError(`fetch: ${href} is not a valid URL`)
  }
  if (url.username || url.password)
    throw new TypeError(
      'fetch: an address cannot have a user name or a password in it: send an `authorization` header',
    )
  return url
}

/** The target of one exchange: http or https, and a host `allow` lets through. */
function target(url: URL, at: Limits): URL {
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new TypeError(`fetch: ${url.protocol} URLs are not supported in server code`)
  if (!allowedHost(url, at.allow))
    throw new TypeError(`fetch: ${url.host} is not in server.fetch.allow`)
  return url
}

/** Sends one request, as the platform's `fetch` does. */
type Send = (input: URL | Request, init: RequestInit) => Promise<Response>
const platformSend: Send = (input, init) => globalThis.fetch(input, init)

/** Why `fetchPublic` sends a request nowhere: the call ends with this error as it is. */
export class RefusedAddress extends TypeError {}

/** One call: its deadline, the caller's signal, and the origin whose turn it holds. */
class Call {
  readonly signal: AbortSignal
  private readonly timer: ReturnType<typeof setTimeout>
  private origin: string | undefined
  private ended = false
  constructor(
    timeoutMs: number,
    private readonly perHost: number,
    private readonly caller: AbortSignal | null,
    private readonly send: Send,
  ) {
    const own = new AbortController()
    this.timer = setTimeout(() => {
      // Made now: with its stack it takes longer than all else that a call needs.
      const late = `fetch: no answer within ${timeoutMs} ms (server.fetch.timeoutMs)`
      own.abort(new DOMException(late, 'TimeoutError'))
      this.end()
    }, timeoutMs)
    // A call whose body is never read must not keep a process alive until its deadline (Node and Bun's timers).
    const t: unknown = this.timer
    if (typeof t === 'object' && t !== null && 'unref' in t && typeof t.unref === 'function')
      t.unref()
    this.signal = caller ? AbortSignal.any([caller, own.signal]) : own.signal
    if (caller) this.signal.addEventListener('abort', this.stop, { once: true })
  }

  /**
   * One request and its response's head, in the origin's turn. `input` is the URL, or the caller's own request.
   * Errors other than the signal's are `fetch failed`, the platform's as the cause.
   */
  async exchange(url: URL, input: URL | Request, init: RequestInit): Promise<Response> {
    this.signal.throwIfAborted()
    if (this.perHost < Number.POSITIVE_INFINITY) {
      await acquire(url.origin, this.perHost, this.signal)
      this.origin = url.origin
    }
    if (this.ended) {
      this.free()
      throw this.signal.reason
    }
    try {
      return await this.send(input, { ...init, signal: this.signal })
    } catch (e) {
      if (this.signal.aborted) throw this.signal.reason
      // Node's own error is this one already, its reason in `cause`.
      if (e instanceof RefusedAddress) throw e
      if (e instanceof TypeError && e.message === 'fetch failed') throw e
      throw new TypeError('fetch failed', { cause: e })
    }
  }

  /** Lets the origin's turn go: the answer's head is here. */
  free(): void {
    if (this.origin === undefined) return
    release(this.origin)
    this.origin = undefined
  }

  private readonly stop = (): void => this.end()

  end(): void {
    if (this.ended) return
    this.ended = true
    if (this.caller) this.signal.removeEventListener('abort', this.stop)
    clearTimeout(this.timer)
    this.free()
  }
}

/** A body that can be read once: the one of a `Request`, a stream or an async iterable. */
const ONCE = Symbol('once')
type Body = BodyInit | null | typeof ONCE

/** The body a 307 or 308 sends again: one the call gave as a value (Fetch: a body with a source). */
function source(input: RequestInfo | URL, init: RequestInit | undefined): Body {
  const body = init?.body ?? null
  if (body === null) return input instanceof Request && input.body ? ONCE : null
  return typeof body === 'object' && Symbol.asyncIterator in body ? ONCE : body
}

/**
 * The call's options for each of its requests. A `Request`, as the input or in place of the options, gives what it says
 * beyond a plain one: a platform refuses an option it doesn't have.
 */
function optionsOf(input: RequestInfo | URL, init: RequestInit | undefined): RequestInit {
  const out: RequestInit = {}
  for (const from of [input, init]) {
    if (from instanceof Request) {
      const plain = new Request(from.url)
      for (const name of REQUEST_OPTIONS) {
        const value: unknown = Reflect.get(from, name)
        if (value !== Reflect.get(plain, name)) Reflect.set(out, name, value)
      }
    } else if (from === init) Object.assign(out, init)
  }
  for (const name of OWN_OPTIONS) Reflect.deleteProperty(out, name)
  return out
}

/** The address a redirect names. A header shows its bytes one by one: those past ASCII are UTF-8. */
function locationOf(headers: Headers): string | null {
  const text = headers.get('location')
  if (text === null || !/[\x80-\xff]/.test(text)) return text
  try {
    const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return text
  }
}

/** The next request of a redirect (Fetch, HTTP-redirect fetch), or a `TypeError` where Fetch fails it. */
function follow(
  status: number,
  from: URL,
  location: string,
  method: string,
  headers: Headers,
  body: Body,
): { url: URL; method: string; headers: Headers; body: Body } {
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
  if (b === ONCE) throw new TypeError('fetch: a streamed body cannot be sent again on a redirect')
  if (url.origin !== from.origin) for (const h of CROSS_ORIGIN_DROPPED) next.delete(h)
  return { url, method: m, headers: next, body: b }
}

class OverLimit extends TypeError {}
const tooLarge = (max: number): TypeError =>
  new OverLimit(`fetch: the response is over ${max} bytes (server.fetch.responseBytes)`)

/** What a read that failed ends with: the call's own reason, a limit, or `fetch failed` with the platform's error. */
function failure(e: unknown, call: Call): unknown {
  if (call.signal.aborted) return call.signal.reason
  return e instanceof OverLimit ? e : new TypeError('fetch failed', { cause: e })
}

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
        throw failure(e, call)
      }),
    )
    if (bytes.byteLength > max) throw tooLarge(max)
    return bytes
  } finally {
    call.end()
  }
}

/** The length `res` states, when the platform decodes no coding: its own read is then bounded, and the quickest. */
function knownLength(res: Response): number | undefined {
  const length = Number(res.headers.get('content-length') ?? Number.NaN)
  return Number.isSafeInteger(length) && !res.headers.has('content-encoding') ? length : undefined
}

/** `res`'s body as text, within the same limits. */
async function readText(res: Response, max: number, call: Call): Promise<string> {
  const length = res.bodyUsed ? undefined : knownLength(res)
  if (length === undefined || length > max)
    return new TextDecoder().decode(await readBounded(res, max, call))
  try {
    const text = await Response.prototype.text.call(res)
    // An answer that was made, not received, may state another length. A character takes three bytes at most.
    if (text.length * 3 > max && new TextEncoder().encode(text).byteLength > max)
      throw tooLarge(max)
    return text
  } catch (e) {
    throw failure(e, call)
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
  const length = knownLength(res)
  if (length !== undefined) return readKnown(res, length, max, call)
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
        throw failure(e, call)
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
  const text = (): Promise<string> => readText(res, max, call)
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

/**
 * Fetch's integrity check, on the answer the call ends with: a platform would check a redirect's own body, or nothing
 * (Bun). The strongest algorithm named counts, and with none known there is nothing to check.
 */
async function intact(res: Response, integrity: string): Promise<Response> {
  const body = await res.arrayBuffer()
  const named = [...integrity.matchAll(/(?<=^|\s)sha(256|384|512)-([\w+/-]+)/gi)]
  const strongest = named
    .map((m) => m[1])
    .sort()
    .at(-1)
  if (strongest) {
    const digest = new Uint8Array(await crypto.subtle.digest(`SHA-${strongest}`, body))
    const hash = btoa(String.fromCharCode(...digest)).replace(/=+$/, '')
    // Written in base64 or base64url.
    const fits = named.some(
      ([, size, value]) =>
        size === strongest && value?.replaceAll('-', '+').replaceAll('_', '/') === hash,
    )
    if (!fits) throw new TypeError('fetch failed', { cause: new Error('integrity mismatch') })
  }
  const whole = new Response(body.byteLength > 0 ? body : null, res)
  for (const name of ['url', 'type', 'redirected'] as const)
    Object.defineProperty(whole, name, { value: res[name] })
  return whole
}

/** What a call without headers of its own sends. Never changed: a redirect gets a copy (`follow`). */
let standard: Headers | undefined

/** The call's own headers, not those of a `Request` made from it: they name the type of its body, whose boundary the
    next one's differs from. */
function headersOf(input: RequestInfo | URL, init: RequestInit | undefined, body: Body): Headers {
  const given = init?.headers ?? (input instanceof Request ? input.headers : undefined)
  if (!given && typeof body !== 'string') {
    standard ??= new Headers({ 'user-agent': d.FETCH_USER_AGENT })
    return standard
  }
  const headers = new Headers(given)
  for (const h of CONNECTION_HEADERS) headers.delete(h)
  // Fetch's type for a text body, which some platforms leave out.
  if (typeof body === 'string' && !headers.has('content-type'))
    headers.set('content-type', 'text/plain;charset=UTF-8')
  // One `User-Agent` on every runtime, unless the call sets its own.
  if (!headers.has('user-agent')) headers.set('user-agent', d.FETCH_USER_AGENT)
  return headers
}

/** The methods Fetch takes as they are written. */
const PLAIN_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])

/** Whether a call says no more than a method, headers, a text body and a signal: nothing a `Request` must check. */
function isPlain(input: RequestInfo | URL, init: RequestInit | undefined): boolean {
  if (input instanceof Request) return false
  if (!init) return true
  if (Object.getPrototypeOf(init) !== Object.prototype) return false
  for (const name of Object.keys(init)) {
    const value: unknown = Reflect.get(init, name)
    if (value === undefined || name === 'headers') continue
    if (name === 'method' && typeof value === 'string' && PLAIN_METHODS.has(value)) continue
    if (name === 'body' && (value === null || typeof value === 'string')) continue
    if (name === 'signal' && (value === null || value instanceof AbortSignal)) continue
    return false
  }
  return true
}

/** The method as Fetch normalizes it, refusing the ones it forbids. */
function methodOf(request: Request): string {
  const m = request.method
  if (isForbiddenMethod(m)) throw new TypeError(`fetch: ${m} is not allowed`)
  return m
}

/** `fetch` for the app's server code: the platform's, within `server.fetch` (see the module's comment). */
export const fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
  fetchWith(platformSend, input, init)

/** The same call with each of its requests sent by `send`. */
export async function fetchWith(
  send: Send,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const at = limits
  const address = addressOf(input instanceof Request ? input.url : String(input))
  // The platform checks the options here. This request itself goes out when its body is read once, and for a `Request`,
  // which may hold what cannot be read from it (Node's `dispatcher`).
  const plain = isPlain(input, init)
  const first = plain ? undefined : new Request(input, init)
  let method = first ? methodOf(first) : (init?.method ?? 'GET')
  let body = source(input, init)
  if (body !== null && (method === 'GET' || method === 'HEAD'))
    throw new TypeError(`fetch: a ${method} request cannot have a body`)
  let headers = headersOf(input, init, body)
  const options = first ? optionsOf(input, init) : {}
  const follows = !first || first.redirect === 'follow'
  options.redirect = follows ? 'manual' : first.redirect
  // Checked here, on the last answer (`intact`). Bun's `Request` forgets it.
  const integrity = first?.integrity || init?.integrity
  if (first?.integrity) options.integrity = ''
  const own = init?.signal
  const call = new Call(
    at.timeoutMs,
    at.perHost,
    own === undefined && input instanceof Request ? input.signal : (own ?? null),
    send,
  )
  try {
    let url = target(address, at)
    for (let hops = 0; ; hops++) {
      // A body that is read once goes in the caller's own request; a 307 or 308 then fails (`follow`).
      const res =
        body === ONCE || (first && hops === 0 && input instanceof Request && body === null)
          ? await call.exchange(url, first ?? url, { ...options, headers })
          : await call.exchange(url, url, { ...options, method, headers, body })
      // The answer is here: the origin's next call may go.
      call.free()
      const moved = follows && REDIRECT_STATUSES.has(res.status)
      const location = moved ? locationOf(res.headers) : null
      if (location === null) {
        const answer = bounded(res, hops > 0, call, at.responseBytes)
        return integrity ? await intact(answer, integrity) : answer
      }
      await res.body?.cancel().catch(() => {})
      if (hops >= at.redirects)
        throw new TypeError(`fetch: more than ${at.redirects} redirects (server.fetch.redirects)`)
      const next = follow(res.status, url, location, method, headers, body)
      // A socket is the first origin's (Bun).
      if (next.url.origin !== url.origin) Reflect.deleteProperty(options, 'unix')
      url = target(addressOf(next.url.href), at)
      ;({ method, headers, body } = next)
    }
  } catch (e) {
    call.end()
    throw e
  }
}
