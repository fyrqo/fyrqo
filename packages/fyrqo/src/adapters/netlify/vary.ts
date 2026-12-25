/** What Netlify's cache is told of a copy that counts some query parameters only (`revalidate.query`). */
import { CACHE_GUARDED, CDN_NETLIFY_NO_QUERY, CDN_NETLIFY_VARY_HEADER } from '#config/defaults'

/** A name that `Netlify-Vary` can list as it is. */
const PLAIN = /^[\w.~-]+$/

/**
 * Whether Netlify reads the counted parameters of `search` as the app does: each is there once, and its name is written
 * without escapes. Of the others Netlify might store the copy under the key of another address.
 */
function plain(search: string, names: readonly string[]): boolean {
  const seen = new Set<string>()
  for (const [name] of new URLSearchParams(search)) {
    if (!names.includes(name)) continue
    if (seen.has(name)) return false
    seen.add(name)
  }
  const written = search
    .slice(1)
    .split('&')
    .map((pair) => pair.split('=', 1)[0] ?? '')
  return [...seen].every((name) => written.includes(name))
}

/**
 * The headers of a copy for the parameters `names`, of a request with the query `search`. A name that the header can't
 * list leaves Netlify's own rule: a copy for each query string.
 */
export function varyByQuery(names: readonly string[], search: string): [string, string][] {
  if (!names.every((name) => PLAIN.test(name))) return []
  if (!plain(search, names)) return [['cache-control', CACHE_GUARDED]]
  // A name that is listed twice counts once, as in the app's own copies.
  const list = [...new Set(names)].join('|')
  return [[CDN_NETLIFY_VARY_HEADER, `query=${list || CDN_NETLIFY_NO_QUERY}`]]
}
