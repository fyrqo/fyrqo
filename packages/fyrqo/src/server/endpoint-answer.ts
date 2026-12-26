/** What an endpoint returned: for the server's handler, and for a route in JavaScript beside a Rust server. */
import type { RequestContext } from '#router'

const named = (value: unknown): string => {
  if (value == null) return 'nothing'
  if (Array.isArray(value)) return 'an array'
  return typeof value === 'object' ? 'an object' : `a ${typeof value}`
}

/** Whether a handler returned a `Response`: the host's own, or that of a package with another `fetch`. */
export const isResponse = (value: unknown): value is Response =>
  value instanceof Response || Object.prototype.toString.call(value) === '[object Response]'

/** The error of an endpoint that returned data in an app without `codecs`. */
export const noResponse = (ctx: RequestContext, returned: unknown): TypeError =>
  new TypeError(
    `${ctx.request.method} ${ctx.route.id} returned ${named(returned)}, not a Response. For data, return json(data).`,
  )
