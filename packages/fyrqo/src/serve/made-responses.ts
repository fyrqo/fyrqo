/** What a `Response` is made of, told where it is made: afterwards Bun does not say whether its body is a text. */

/**
 * Tells `tell` of every `Response` made from now on that has a body which is no stream. The instances are the same as
 * before. Called before the app's modules load: one of their classes may extend `Response`.
 */
export function onResponses(tell: (response: Response, body: unknown) => void): void {
  globalThis.Response = new Proxy(Response, {
    construct(target, args, as) {
      const response: unknown = Reflect.construct(target, args, as)
      if (!(response instanceof target)) throw new TypeError('Response makes responses')
      const body: unknown = args[0]
      if (body !== undefined && body !== null && !(body instanceof ReadableStream))
        tell(response, body)
      return response
    },
  })
}

/** Gives the answer made of a text the type that the standard gives it, unless it has one. */
export function typeText({ headers }: Response, body: unknown, type: string): void {
  if (!headers.has('content-type') && typeof body === 'string') headers.set('content-type', type)
}
