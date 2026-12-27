/** The props of an island, which reach the browser as JSON in the page, and what `fyrqo dev` says of an island. */
import { ISLAND_PROPS_WARN_BYTES } from '#config/defaults'
import { isSignal, isThenable } from '#core'

/** An array or an object with fields of its own, not a date, an address or a file. */
export const isData = (v: object): boolean =>
  Array.isArray(v) || [Object.prototype, null].includes(Object.getPrototypeOf(v))

/** The JSON of an island's props. Its children are HTML in the page already: `children` stands for them. */
export function serializeProps(
  props: Record<string, unknown>,
  children: unknown,
  dev: boolean,
  name: string,
  propsWarn?: number,
): string {
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(props)) {
    if (key.startsWith('client:') || (key === 'url' && props['client:only'])) continue
    if (key === 'children') {
      if (!props['client:only']) out.children = children
      continue
    }
    let v = props[key]
    if (isSignal(v)) v = v.value
    if (typeof v === 'function') {
      if (dev)
        console.warn(
          `[fyrqo] island <${name}> prop "${key}" is not serializable and is dropped on the client`,
        )
      continue
    }
    const changed = dev ? changedIn(v, key) : undefined
    if (changed) console.warn(`[fyrqo] island <${name}>: ${changed}`)
    out[key] = v
  }
  try {
    const json = JSON.stringify(out)
    const large = dev ? largeProps(name, json, propsWarn) : undefined
    if (large) console.warn(large)
    return json
  } catch (e) {
    throw new Error(
      `[fyrqo] island <${name}>: its props must be JSON values to reach the browser (${e instanceof Error ? e.message : String(e)}). Pass strings, numbers, booleans, null, arrays and plain objects; convert BigInt, Map, Set and class instances, and break circular references.`,
    )
  }
}

/** The parts of a table or a select: the HTML parser lets no island stand around one. */
const PART =
  /^(?:\s|<!--[[\]{}]-->)*<(t(?:r|d|h|head|body|foot)|col(?:group)?|caption|opt(?:ion|group))(?=[\s>])/

/** The dev warning for an island whose HTML starts with such a part. */
export function warnOfPart(name: string, html: string): void {
  const part = PART.exec(html)?.[1]
  if (part)
    console.warn(
      `[fyrqo] island <${name}> draws <${part}>, and the browser takes it out of its place: an island has an element around it, which may not stand there. Make the whole ${part.startsWith('opt') ? 'select' : 'table'} the island.`,
    )
}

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

/** Children that show nothing: an island gets them as they are, so it can ask whether it has any. */
export const nothing = (v: unknown): boolean =>
  (!v && typeof v !== 'bigint') || v === true || (Array.isArray(v) && !v.length)
