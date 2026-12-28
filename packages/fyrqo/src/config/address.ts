/**
 * The path of a request's address. `URL` reads it right, and takes longer for it than routing takes: most addresses are
 * plain, and say their path as they are.
 */

/**
 * The origin of the last plain address, as `URL` writes it: nearly every request to a server has the same. One with a
 * comma is none: that is how two `Host` lines may look.
 */
let known = ''

const isOrigin = (text: string): boolean => {
  try {
    return !text.includes(',') && new URL(text).origin === text
  } catch {
    return false
  }
}

/** What `URL` leaves as it is: no escape, no empty segment, and none that begins with a dot. */
const PLAIN = /^\/(?:[\w~-][\w.~-]*\/)*(?:[\w~-][\w.~-]*)?$/

/** The last address and its path: a server, its files and its app ask for the same one in a row. */
let last = ''
let lastPath: string | undefined

/** The path of `href` where `URL` would say the same; `undefined`: ask `URL`, which also says when it is no address. */
export function plainPath(href: string): string | undefined {
  if (href !== last) {
    lastPath = read(href)
    last = href
  }
  return lastPath
}

function read(href: string): string | undefined {
  const at = href.indexOf('/', 8)
  if (at < 0) return undefined
  if (at !== known.length || !href.startsWith(known)) {
    const origin = href.slice(0, at)
    if (!isOrigin(origin)) return undefined
    known = origin
  }
  const query = href.indexOf('?', at)
  const path = query < 0 ? href.slice(at) : href.slice(at, query)
  return PLAIN.test(path) ? path : undefined
}

/** What `URL` leaves as it is in a query: it writes blanks, controls, quotes, `#`, `<`, `>` and all past ASCII anew. */
const PLAIN_QUERY = /^[\w!$%&()*+,\-./:;=?@[\\\]^`{|}~]*$/

/** Whether `URL` would write `href` as it is. */
export function isPlain(href: string): boolean {
  if (plainPath(href) === undefined) return false
  const query = href.indexOf('?')
  return query < 0 || PLAIN_QUERY.test(href.slice(query))
}

/** The path of the address `href`, as `URL` reads it. */
export const pathnameOf = (href: string): string => plainPath(href) ?? new URL(href).pathname
