/**
 * Body codecs (RFC 0031 §6): more body types than the built-in JSON, form data, `text/*` and bytes. The app lists
 * them as `codecs` in `src/hooks.ts`; the server reads a request body by its `Content-Type` and writes the data an
 * endpoint returns (rather than a `Response`) by `Accept`. The server binds them to each endpoint's context here, so
 * `route()` reads its body with them without depending on the server.
 */
import { BODY_KEY } from '#config/keys-server'

/**
 * A body type: `type` is its media type (`application/msgpack`), matched without parameters and case aside.
 * `decode` turns a request body into the value `route()` validates; what it throws answers 400 with its message.
 * `encode` turns the data an endpoint returns into the response body.
 */
export interface Codec<T = unknown> {
  readonly type: string
  decode(body: Uint8Array): T | Promise<T>
  encode(data: T): string | Uint8Array | Promise<string | Uint8Array>
}

/** How a request body is read: its value, why it could not be decoded, or the answer for a type none reads. */
export type BodyRead = { value: unknown } | { issue: string } | { unsupported: Response }

/** The app's codecs for one request. */
export interface RequestCodecs {
  /** The body by its codec; `undefined` for the built-in types, which are read as they always were. */
  read(request: Request): Promise<BodyRead | undefined>
  /** The data an endpoint returned, as the response `Accept` asks for. */
  respond(data: unknown): Promise<Response>
}

type Reporter = (error: unknown, where: 'request' | 'stream') => void
const reporters = new WeakMap<Request, Reporter>()

/** Keep a transport's failures on the endpoint's own error path, including after headers. */
export function bindErrors(request: Request, report: Reporter): void {
  reporters.set(request, report)
}

/** Whom the request at work tells of its failures: found when a transport asks, as few endpoints have one. */
let atWork: (request: Request) => Reporter | undefined = () => undefined

/** The server's part of `reportError`: how it finds the request at work. */
export function reportsOf(find: typeof atWork): void {
  atWork = find
}

/** Report an unexpected failure without disclosing it to the caller. */
export function reportError(
  request: Request | undefined,
  error: unknown,
  where: 'request' | 'stream',
): void {
  const report = request && (reporters.get(request) ?? atWork(request))
  if (report) report(error, where)
  else console.error('[fyrqo] Transport failed:', error)
}

const bound = new WeakMap<object, RequestCodecs>()

/** Gives an endpoint's context the app's codecs (the server does, when the app has `codecs`). */
export function bindCodecs(ctx: object, codecs: RequestCodecs): void {
  bound.set(ctx, codecs)
}

/** The codecs bound to an endpoint's context, if the app has any. */
export const codecsOf = (ctx: object): RequestCodecs | undefined => bound.get(ctx)

// A response that depends on the request (a byte range or the next page URL). No global request state.
type Send = (request: Request) => Response | Promise<Response>
let senders: WeakMap<Response, Send> | undefined

/** Finish a response at dispatch, once the request is known. */
export function onRequest(response: Response, send: Send): Response {
  senders ??= new WeakMap()
  senders.set(response, send)
  return response
}

/** Resolve a request-dependent answer before running after hooks. */
export function answerFor(response: Response, request: Request): Response | Promise<Response> {
  const send = senders?.get(response)
  if (!send) return response
  senders?.delete(response)
  // It may fail long after this, where nobody can tell which request is at work.
  const report = reporters.has(request) ? undefined : atWork(request)
  if (report) bindErrors(request, report)
  return send(request)
}

/** The bodies of buffered responses: what an ETag is computed over. */
export const bodies = {
  get: (response: Whole): Whole[typeof BODY_KEY] => response[BODY_KEY],
  has: (response: Whole): boolean => response[BODY_KEY] !== undefined,
  set(response: Whole, body: string | Uint8Array): void {
    response[BODY_KEY] = body
  },
}
/**
 * On the answer itself: a map beside it would take longer than the rest of what an endpoint's answer passes here, and
 * the garbage collector looks through all of it. A built server has this module twice, in the app and around it.
 */
interface Whole extends Pick<Response, 'headers'> {
  [BODY_KEY]?: string | Uint8Array
}

/** Mark a response as buffered for conditional requests on either runtime. */
export function buffered(body: string | Uint8Array<ArrayBuffer>, init: ResponseInit): Response {
  const response = new Response(body, init)
  bodies.set(response, body)
  return response
}
