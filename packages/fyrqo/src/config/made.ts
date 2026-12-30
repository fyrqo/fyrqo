/**
 * What a `Response` is made of, noted on it where it is made. Afterwards nobody can tell: to ask for its `body` makes a
 * stream of a text, which then goes out several times slower, and Bun forgets that it was one.
 */
import { MADE_KEY } from './keys-server.ts'

/** The file or the text it is made of, or `true` for anything else that is all there: bytes, a form, nothing. */
type Made = Blob | string | true

/** The type the standard gives a text. */
const TEXT = 'text/plain;charset=UTF-8'

/** What a host does in another way than the standard class, or says of it. */
export interface HostResponses {
  /** The `Content-Type` of a text that has none, on a host that does not keep it in the headers. */
  typeOf?: ((text: string) => string | undefined) | undefined
  /** Makes one of a text, whose type is `type` where `init` names none, on a host that has a quicker way for it. */
  ofText?: (text: string, init: ResponseInit | undefined, type: string) => Response | undefined
}

/** For a process whose answers another server sends. */
export const standardText = (): string => TEXT

interface Noted extends Pick<Response, 'headers'> {
  [MADE_KEY]?: Made
}

/** What the body of `response` is made of, when all of it is there. A stream, and what `fetch` gave, say nothing. */
export const madeOf = (response: Noted): Made | undefined => response[MADE_KEY]

/** Notes on `to`, which has the body of `from`, what that is made of. */
export function sameBody(from: Noted, to: Noted): void {
  const of = madeOf(from)
  if (of) to[MADE_KEY] = of
}

/** A body that comes bit by bit: a stream, or (on Node and Bun) what a generator makes. */
const comesLater = (body: unknown): boolean =>
  typeof body === 'object' &&
  body !== null &&
  (body instanceof ReadableStream || Symbol.asyncIterator in body)

/**
 * Notes it from now on. Called before the app's modules load, since one of their classes may extend `Response`. The
 * instances are the host's own, as before. What it returns puts the host's own class back (a test does).
 */
export function noteResponses({ typeOf, ofText }: HostResponses = {}): () => void {
  const Native = globalThis.Response
  if (MADE_KEY in Native && !typeOf) return () => {}
  const note = <R extends Noted>(response: R, body: unknown, init?: unknown): R => {
    if (comesLater(body)) {
      // A copy: `new Response(response.body, response)`.
      if (init instanceof Native && init.body === body) sameBody(init, response)
      return response
    }
    response[MADE_KEY] = body instanceof Blob || (typeof body === 'string' && body) ? body : true
    if (typeOf && typeof body === 'string' && !response.headers.has('content-type')) {
      const type = typeOf(body)
      if (type) response.headers.set('content-type', type)
    }
    return response
  }
  // A function and no `Proxy`, which takes as long as the rest of a small answer.
  function Response(body?: BodyInit | null, init?: ResponseInit): unknown {
    if (new.target === undefined) throw new TypeError("Response is a class: call it with 'new'")
    if (new.target === Response) {
      const quick = ofText && typeof body === 'string' ? ofText(body, init, TEXT) : undefined
      return note(quick ?? new Native(body, init), body, init)
    }
    const own: unknown = Reflect.construct(Native, [body, init], new.target)
    return own instanceof Native ? note(own, body, init) : own
  }
  const json = (data: unknown, init?: ResponseInit) => {
    // Nothing for what JSON can't say (a function, `undefined`), which is the host's error to throw.
    const text: string | undefined = ofText && JSON.stringify(data)
    const quick = text === undefined ? undefined : ofText?.(text, init, 'application/json')
    return quick ? note(quick, text) : note(Native.json(data, init), null)
  }
  Object.setPrototypeOf(Response, Native)
  Object.defineProperties(Response, {
    prototype: { value: Native.prototype },
    // A build may write another one for the function.
    name: { value: 'Response', configurable: true },
    json: { value: json, writable: true, configurable: true },
    [MADE_KEY]: { value: true },
  })
  const before = Native.prototype.constructor
  const use = (value: unknown, maker: unknown): void => {
    const own = { writable: true, configurable: true }
    Object.defineProperty(Native.prototype, 'constructor', { ...own, value: maker })
    Object.defineProperty(globalThis, 'Response', { ...own, value })
  }
  use(Response, Response)
  return () => use(Native, before)
}
