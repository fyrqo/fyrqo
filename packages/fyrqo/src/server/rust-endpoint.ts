/**
 * Rust endpoints (`#[fyrqo::api]`) on the TypeScript server, with the request they answer (RFC 0045 §8). The function
 * runs in an addon or a Wasm module, so the request goes there as JSON. What the function did to it comes back, and is
 * done here to the real one. `crates/fyrqo/src/endpoint.rs` is the other side.
 */
import type { RequestContext, Session } from '#router'
import { buffered } from '#router/codecs'
import { revalidatePath, revalidateTag } from './cache.ts'
import { field } from './platform.ts'
import { clientAddress, traceIdOf } from './request-context.ts'
import { error } from './responses.ts'
import { type Inner, innerOf, useInner } from './rust-request.ts'
import { nobodysSession, type SessionGiven } from './session.ts'
import { endSessions } from './session-owner.ts'

useInner()

/** What an object is that JSON has no form for: `a Map`. */
function kindOf(value: object): string {
  const name: unknown = Object.getPrototypeOf(value)?.constructor?.name
  return typeof name === 'string' && name ? `is of the class ${name}` : 'is no plain object'
}

/** The largest depth of a value that crosses: far more than data has, and less than either side can read. */
const MAX_DEPTH = 100

/**
 * Why a value cannot go to Rust as JSON, or `undefined` when it can: JSON would leave a function out, and make an empty
 * object of a `Map`. A value that says what its JSON is (`toJSON`, as a `Date` has) can.
 */
function notJson(value: unknown, depth = 0): string | undefined {
  switch (typeof value) {
    case 'string':
    case 'boolean':
    case 'undefined':
      return undefined
    case 'number':
      return Number.isFinite(value) ? undefined : `is ${value}`
    case 'object':
      break
    default:
      return `is a ${typeof value}`
  }
  if (value === null || typeof Reflect.get(value, 'toJSON') === 'function') return undefined
  if (depth > MAX_DEPTH) return `is nested deeper than ${MAX_DEPTH} levels`
  if (!Array.isArray(value)) {
    const proto: unknown = Object.getPrototypeOf(value)
    if (proto !== null && proto !== Object.prototype) return kindOf(value)
  }
  for (const [key, inner] of Object.entries(value)) {
    const why = notJson(inner, depth + 1)
    if (why) return depth === 0 ? `has \`${key}\`, which ${why},` : why
  }
  return undefined
}

/** `values` as they cross, and in `lost` what each of the others is: the function stops when it reads one. */
function crossing(
  values: Iterable<[string, unknown]>,
  holder: string,
  lost: Record<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of values) {
    const why = notJson(value)
    if (why) lost[`${holder}.${key}`] = why
    else out[key] = value
  }
  return out
}

/** What every context has. Anything more on one is a plugin's (`derive`). */
const OWN: ReadonlySet<string> = new Set([
  'request',
  'url',
  'path',
  'platform',
  'tls',
  'locals',
  'route',
  'params',
  'search',
  'audit',
  'defer',
  'setHeader',
  'kv',
  'db',
  'files',
  'kvs',
  'dbs',
  'jobs',
  'job',
  'channels',
  'locale',
  'cookies',
  'session',
  'requestId',
  'nonce',
])

/** The names a plugin gave the context, without reading any getter of it. */
const derivedOf = (ctx: object): [string, unknown][] =>
  Object.keys(ctx)
    .filter((key) => !OWN.has(key))
    .map((key) => [key, Reflect.get(ctx, key)])

/** The session's data, or why there is none. Not a use of it: that comes back with the calls. */
function sessionOf(ctx: RequestContext, inner?: Inner): SessionGiven | string | undefined {
  if (inner?.session) return inner.session.peek()
  // The render that everybody gets has a session of its own kind, whose text says so.
  const own = Object.getOwnPropertyDescriptor(ctx, 'session')
  return own?.value === nobodysSession ? NOBODYS : undefined
}
const NOBODYS = whyOf(() => nobodysSession.id)

function whyOf(read: () => unknown): string {
  try {
    return String(read())
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

/** The request as Rust gets it. */
function given(ctx: RequestContext): Record<string, unknown> {
  const inner = innerOf(ctx)
  const { request, platform } = ctx
  const lost: Record<string, string> = {}
  const country = field(platform, 'country') ?? field(field(platform, 'cf'), 'country')
  return {
    method: request.method,
    url: ctx.url.href,
    path: Reflect.get(ctx, 'path'),
    headers: [...request.headers],
    params: ctx.params,
    locals: crossing(Object.entries(ctx.locals), 'ctx.locals', lost),
    derived: crossing(derivedOf(ctx), 'ctx', lost),
    lost,
    route: ctx.route.id,
    locale: ctx.locale,
    requestId: ctx.requestId,
    nonce: ctx.nonce,
    client: clientAddress(request, platform),
    trace: traceIdOf(platform),
    country: typeof country === 'string' ? country : undefined,
    peer: ctx.tls.peer,
    cookies: inner?.headers.getSetCookie(),
    session: sessionOf(ctx, inner),
  }
}

/** A `Response` the function gave as its `Err`. */
interface GivenResponse {
  status: number
  headers: [string, string][]
  body: string | null
  /** The body has a character for each byte. */
  binary?: true
  buffered?: true
}
type Thrown = { response: GivenResponse } | { status?: number; message: string }

/** What the function did: `[what, …]`. */
type Call =
  | ['cookies' | 'session']
  | ['regenerate', options?: Parameters<Session['regenerate']>[0]]
  | ['destroy', options?: Parameters<Session['destroy']>[0]]
  | ['endSessions', owner: string]
  | ['header', name: string, value: string]
  | ['local', name: string, value?: unknown]
  | ['set', key: string, value: unknown]
  | ['delete', key: string]
  | ['revalidatePath' | 'revalidateTag', name: string]
  | ['audit', event: string, details: Record<string, unknown>]

/** What the crate's side answers. */
export interface RustReply {
  calls?: Call[]
  value?: unknown
  thrown?: Thrown
}

/** Does to the request what the function did to its copy of it. */
async function perform(ctx: RequestContext, calls: readonly Call[]): Promise<void> {
  for (const call of calls)
    switch (call[0]) {
      case 'cookies':
        // The function read a cookie that the visitor sent: the answer is theirs.
        ctx.cookies.getAll()
        break
      case 'session':
        void ctx.session
        break
      case 'regenerate':
        await ctx.session.regenerate(call[1])
        break
      case 'destroy':
        ctx.session.destroy(call[1])
        break
      case 'endSessions':
        await endSessions(ctx, call[1])
        break
      case 'header':
        ctx.setHeader(call[1], call[2])
        break
      case 'local':
        if (call.length === 3) Reflect.set(ctx.locals, call[1], call[2])
        else Reflect.deleteProperty(ctx.locals, call[1])
        break
      case 'set':
        ctx.session.set(call[1], call[2])
        break
      case 'delete':
        ctx.session.delete(call[1])
        break
      case 'revalidatePath':
        await revalidatePath(call[1])
        break
      case 'revalidateTag':
        await revalidateTag(call[1])
        break
      case 'audit':
        ctx.audit(call[1], call[2])
    }
}

/** The body as bytes: `Response` gives a text a `Content-Type` that the function did not. */
const bytesOf = ({ body, binary }: GivenResponse): Uint8Array<ArrayBuffer> =>
  binary
    ? Uint8Array.from(body ?? '', (char) => char.charCodeAt(0))
    : new TextEncoder().encode(body ?? '')

function thrownBy(thrown: Thrown): unknown {
  if (!('response' in thrown)) {
    const { status, message } = thrown
    return status === undefined ? new Error(message) : error(status, message)
  }
  const { response } = thrown
  const { status, headers } = response
  if (response.body === null) return new Response(null, { status, headers })
  const body = bytesOf(response)
  return response.buffered
    ? buffered(body, { status, headers })
    : new Response(body, { status, headers })
}

/**
 * Calls the endpoint `name` of a crate for the request of `ctx`. `call` reaches the crate. `takes`: the function takes
 * the request (`ctx: &fyrqo::Ctx`); else nothing of it is sent. An answer it gave as its `Err` is thrown, as
 * `error()` and `redirect()` are. The text of any other `Err` is an `Error`'s: for the log.
 */
export async function callRustEndpoint(
  call: (name: string, args: unknown[]) => Promise<RustReply>,
  name: string,
  takes: boolean,
  ctx: RequestContext,
  args: unknown[],
): Promise<unknown> {
  const { calls, value, thrown } = await call(name, [takes ? given(ctx) : null, ...args])
  // Also before an error: the Rust server keeps what a function did before it failed.
  if (calls) await perform(ctx, calls)
  if (thrown) throw thrownBy(thrown)
  return value
}
