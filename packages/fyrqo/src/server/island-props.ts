/** What `fyrqo dev` says of the props of an island: they reach the browser as JSON in the page. */
import { ISLAND_PROPS_WARN_BYTES } from '#config/defaults'
import { isThenable } from '#core'

/** What JSON.stringify changes in a prop without a word (dev only): the first such value inside, with its path. */
export function changedIn(
  v: unknown,
  path: string,
  seen: Set<object> = new Set(),
): string | undefined {
  if (typeof v === 'function')
    return `${path} is a function, which JSON leaves out, so it is undefined on the client. Pass data (an id) and import the function in the island.`
  if (v instanceof Map || v instanceof Set)
    return `${path} is a ${v.constructor.name}: it arrives as {} on the client. Pass an array or a plain object.`
  if (v instanceof Date)
    return `${path} is a Date: it arrives as a string on the client. Pass \`date.toISOString()\`, and make a Date of it in the island where one is needed.`
  if (isThenable(v))
    return `${path} is a promise: it arrives as {} on the client. Wait for it in the loader, or show it with <Await> outside of the island.`
  // The `url` of a page, or one passed on with that name, is a URL in the browser too (`data-u`).
  if (v instanceof URL && path !== 'url')
    return `${path} is a URL: it arrives as text on the client. Only a prop named \`url\` stays a URL: rename it, or make a URL of the text in the island.`
  if (v === null || typeof v !== 'object' || seen.has(v) || seen.size > 2000) return undefined
  seen.add(v)
  if (typeof (v as { toJSON?: unknown }).toJSON === 'function') return undefined
  for (const [k, x] of Object.entries(v)) {
    const found = changedIn(x, Array.isArray(v) ? `${path}[${k}]` : `${path}.${k}`, seen)
    if (found) return found
  }
  return undefined
}

/**
 * The dev warning for an island whose props are large: they are JSON in the HTML of every page that renders it.
 * The Rust runtime warns with the same words.
 */
export function largeProps(
  name: string,
  json: string,
  limit: number = ISLAND_PROPS_WARN_BYTES,
): string | undefined {
  // `0` turns the warning off. UTF-8 takes at most 3 bytes per UTF-16 unit: most props are ruled out unencoded.
  if (limit === 0 || json.length * 3 <= limit) return undefined
  const bytes = new TextEncoder().encode(json).length
  if (bytes <= limit) return undefined
  return `[fyrqo] island <${name}>: its props are ${Math.round(bytes / 1024)} KB of JSON in the HTML of every page that renders it (the warning starts at ${Math.round(limit / 1024)} KB, \`app.islands.propsWarn\`). Pass the island only what it shows, or let it fetch the rest from an endpoint.`
}
