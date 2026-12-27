/**
 * Reading what the host passed as the platform (`env`, `clientAddress`, `requestId`, `trace`…): its shape depends
 * on the host (Fyrqo's server, a Worker, a test), so every read goes through here, typed, without casts.
 */

import { isRecord } from '#config/guards'
import { PLAIN_KEY } from '#config/keys-server'
import type { TlsInfo, TlsPeer } from '#router'

/** A field of an object the host passed, or `undefined`. */
export function field(o: unknown, key: string): unknown {
  return isRecord(o) ? o[key] : undefined
}

/** The host's `env` bindings on a platform, or `undefined` when it has none. */
export function platformEnv(platform: unknown): Record<string, unknown> | undefined {
  // By its name, here and below: each request asks, and a look by a name that varies takes several times as long.
  const env = isRecord(platform) ? platform.env : undefined
  return isRecord(env) ? env : undefined
}

/**
 * What an app gets as `ctx.platform`. Fyrqo's server passes one that finds each part when it is read: the app's is an
 * object of its own fields, which it may copy or look through.
 */
export function platformForApp(platform: unknown): unknown {
  const plain: unknown = isRecord(platform) ? Reflect.get(platform, PLAIN_KEY) : undefined
  return typeof plain === 'function' ? Reflect.apply(plain, platform, []) : platform
}

/** Calls `failed` when `response` breaks half-way, on a host that can tell: Fyrqo's server on Bun, Node and Deno. */
export function watchBody(
  platform: unknown,
  response: Response,
  failed: (error: unknown) => void,
): void {
  const watch = field(platform, 'watchBody')
  if (typeof watch === 'function' && !fromJson(response) && response.body)
    watch(response.body, failed)
}

let jsonType: string | undefined

/**
 * Whether `Response.json()` made it, on Bun: the type it writes there is one that nobody else writes that way. Such an
 * answer is whole, and asking for its `body` would make a stream of it, which goes out slower.
 */
function fromJson(response: Response): boolean {
  jsonType ??= Response.json(null).headers.get('content-type') ?? ''
  return jsonType.includes(';charset=') && response.headers.get('content-type') === jsonType
}

const copies = new WeakSet<Request>()

/** Marks a request of the server's own for a page it keeps a copy of. */
export function forCopy(request: Request): Request {
  copies.add(request)
  return request
}

/**
 * Whether the answer is to be a whole page that everybody gets: the build writes a file (it says so in the platform it
 * passes, `prerender`), or the server a copy. Nothing in a request says it, so no visitor can.
 */
export const prerenders = (of: { request: Request; platform?: unknown }): boolean =>
  field(of.platform, 'prerender') === true || copies.has(of.request)

/** What a host's platform has for every request alike: `env`, `waitUntil`, Fyrqo's server's timer; Netlify's site. */
const HOST_FIELDS = ['env', 'host', 'timer', 'waitUntil', 'account', 'deploy', 'server', 'site']
/** The same of its execution context. A Worker's `props` and a Lambda's `identity` and `clientContext` are the caller's. */
const HOST_CONTEXT = [
  'waitUntil',
  'passThroughOnException',
  'exports',
  'functionName',
  'functionVersion',
  'invokedFunctionArn',
  'memoryLimitInMB',
  'getRemainingTimeInMillis',
]

/** The named fields of what the host passed, its functions still called on it. */
function picked(from: unknown, names: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const name of names) {
    const value = field(from, name)
    if (value !== undefined) out[name] = typeof value === 'function' ? value.bind(from) : value
  }
  return out
}

/** The platform of a render for everybody: the host's own part of it, nothing of the visitor who caused it. */
export function sharedPlatform(platform: unknown): Record<string, unknown> {
  const out = picked(platform, HOST_FIELDS)
  for (const name of ['ctx', 'context']) {
    const context = field(platform, name)
    if (isRecord(context)) out[name] = picked(context, HOST_CONTEXT)
  }
  return out
}

/** `ctx.tls` without a client certificate: one object for every such request. */
const NO_PEER: TlsInfo = Object.freeze({ peer: undefined })

/** Whether `v` is a `TlsPeer` as Fyrqo's server passes it. */
function isTlsPeer(v: unknown): v is TlsPeer {
  return (
    isRecord(v) &&
    typeof v.subject === 'string' &&
    Array.isArray(v.sans) &&
    v.sans.every((s) => typeof s === 'string') &&
    typeof v.fingerprint256 === 'string' &&
    typeof v.notAfter === 'string'
  )
}

/** `ctx.tls`: the verified client certificate Fyrqo's server passed (mutual TLS), else none. */
export function platformTls(platform: unknown): TlsInfo {
  const tls = isRecord(platform) ? platform.tls : undefined
  if (!isRecord(tls)) return NO_PEER
  const { peer } = tls
  return isTlsPeer(peer) ? { peer } : NO_PEER
}
