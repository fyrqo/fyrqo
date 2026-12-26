/**
 * The bodies of responses that JavaScript beside a Rust server makes. Bun knows whether a body is a text, and how long
 * it is, but tells only its own server: a `Response` made of a text has no `Content-Type` in its headers there, which
 * the standard gives it. So this process notes what a response is made of.
 */

/** Responses whose body is all there, and the files among them. */
const made = new WeakMap<object, Blob | true>()

const TEXT = 'text/plain;charset=UTF-8'

/** The global `Response`, whose instances are the same as before, and which notes what they are made of. */
const noting = (original: typeof Response): typeof Response =>
  new Proxy(original, {
    construct(target, args, as) {
      const response: unknown = Reflect.construct(target, args, as)
      if (!(response instanceof target)) throw new TypeError('Response makes responses')
      const body: unknown = args[0]
      if (body === undefined || body === null || body instanceof ReadableStream) return response
      made.set(response, body instanceof Blob ? body : true)
      if (typeof body === 'string' && !response.headers.has('content-type'))
        response.headers.set('content-type', TEXT)
      return response
    },
  })

/** Notes them from now on. The module that Bun starts with does it before it loads the app. */
export function noteResponses(): void {
  globalThis.Response = noting(Response)
}

/** What the body of `response` is made of, when all of it is there: a `Blob`, or something in memory. */
export const madeOf = (response: Response): Blob | true | undefined => made.get(response)
