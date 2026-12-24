/**
 * The three render options a page or a GET endpoint exports: `prerender` (made once, at build), `revalidate`
 * (cached, and refreshed) and `cache` (the `Cache-Control` sent). Each is a plain value or an object; the helpers
 * here turn them into what both runtimes act on, so the build and the TS server read them one way.
 */
import type { Params } from './types.ts'

/** `export const prerender`: `true`, or `{ entries }` naming a dynamic route's params. */
export type Prerender = boolean | { entries?: () => Params[] | Promise<Params[]> }

/** `export const revalidate` as an object. */
export interface RevalidateOptions {
  /** Seconds a copy is fresh; the first request after it refreshes it. */
  after?: number
  /** Seconds between refreshes on a timer, requests or not (servers that keep time; a build warning elsewhere). */
  every?: number
  /**
   * Seconds past `after` (or `every`) a stale copy may be served while a fresh one renders; `false`: never, the
   * request waits for the fresh one. Default `app.revalidate.stale`.
   */
  stale?: number | false
  /** Names `revalidateTag()` refreshes this route's copies by. */
  tags?: readonly string[]
  /**
   * The query parameters that make a copy of their own: `/news?page=2&utm_source=x` gets the copy of `/news?page=2`. The
   * render of a copy sees these alone in `ctx.url` and `ctx.search`. `[]`: one copy whatever the query. Without `query`
   * each query string has its own copy.
   */
  query?: readonly string[]
}

/** `export const revalidate`: seconds (the same as `{ after }`), or the object. */
export type Revalidate = number | RevalidateOptions

/** `export const cache` as an object: the directives of `Cache-Control`. */
export interface CacheDirectives {
  public?: boolean
  private?: boolean
  noStore?: boolean
  noCache?: boolean
  mustRevalidate?: boolean
  immutable?: boolean
  maxAge?: number
  sMaxAge?: number
  staleWhileRevalidate?: number
}

/** `export const cache`: the `Cache-Control` value, the directives as an object, or `false` (`no-store`). */
export type CacheHeader = string | false | CacheDirectives

/** The flags of `CacheDirectives`, in the order they are written. */
const FLAGS = [
  ['public', 'public'],
  ['private', 'private'],
  ['noStore', 'no-store'],
  ['noCache', 'no-cache'],
  ['mustRevalidate', 'must-revalidate'],
  ['immutable', 'immutable'],
] as const
/** The seconds of `CacheDirectives`. */
const SECONDS = [
  ['maxAge', 'max-age'],
  ['sMaxAge', 's-maxage'],
  ['staleWhileRevalidate', 'stale-while-revalidate'],
] as const

/** The `Cache-Control` value of `export const cache`, or `undefined` when it is not set. */
export function cacheControlOf(cache: CacheHeader | undefined): string | undefined {
  if (cache === undefined) return undefined
  if (cache === false) return 'no-store'
  if (typeof cache === 'string') return cache
  const out: string[] = []
  for (const [key, name] of FLAGS) if (cache[key]) out.push(name)
  for (const [key, name] of SECONDS) {
    const n = cache[key]
    if (n !== undefined) out.push(`${name}=${n}`)
  }
  return out.join(', ')
}

/** `export const cache` read from a literal (the Rust build): the value if it has that shape, else `undefined`. */
export function cacheHeaderOf(v: unknown): CacheHeader | undefined {
  if (typeof v === 'string' || v === false) return v
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const out: CacheDirectives = {}
  for (const [key, value] of Object.entries(v)) {
    if (value === undefined) continue
    const flag = FLAGS.find(([k]) => k === key)
    const seconds = SECONDS.find(([k]) => k === key)
    if (flag && typeof value === 'boolean') out[flag[0]] = value
    else if (seconds && typeof value === 'number') out[seconds[0]] = value
    else return undefined
  }
  return out
}

/** `export const revalidate` read from a literal (the Rust build), as its object; `undefined` if it isn't one. */
export function revalidateOf(v: unknown): RevalidateOptions | undefined {
  if (typeof v === 'number') return { after: v }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const out: RevalidateOptions = {}
  for (const [key, value] of Object.entries(v)) {
    if (value === undefined) continue
    if ((key === 'after' || key === 'every') && typeof value === 'number') out[key] = value
    else if (key === 'stale' && (typeof value === 'number' || value === false)) out.stale = value
    else if (
      (key === 'tags' || key === 'query') &&
      Array.isArray(value) &&
      value.every((t) => typeof t === 'string')
    )
      out[key] = value
    else return undefined
  }
  return out
}

/** A route's `revalidate`, resolved: how long a copy is fresh, how long stale, its timer and its tags. */
export interface RevalidateRule {
  /** Seconds a copy is fresh (`after`, else `every`); `Infinity` when neither is set (until invalidated). */
  fresh: number
  /** Seconds past `fresh` a stale copy may be served; 0 with `stale: false`. */
  stale: number
  /** Seconds between timed refreshes. */
  every?: number
  tags: readonly string[]
  /** The query parameters that make a copy of their own; all of them without it. */
  query?: readonly string[]
}

/** Resolves `export const revalidate` with the app's default `stale` (`app.revalidate.stale`). */
export function revalidateRule(
  revalidate: Revalidate | undefined,
  defaultStale: number | false,
): RevalidateRule | undefined {
  if (revalidate === undefined) return undefined
  const o: RevalidateOptions = typeof revalidate === 'number' ? { after: revalidate } : revalidate
  const stale = o.stale ?? defaultStale
  return {
    fresh: o.after ?? o.every ?? Number.POSITIVE_INFINITY,
    stale: stale === false ? 0 : stale,
    ...(o.every === undefined ? {} : { every: o.every }),
    tags: o.tags ?? [],
    ...(o.query === undefined ? {} : { query: o.query }),
  }
}

/** The `Cache-Control` a cached route sends when it sets no `cache`, so CDNs keep it by the same rules. */
export function derivedCacheControl(rule: RevalidateRule): string {
  if (rule.fresh === Number.POSITIVE_INFINITY) return 'public, max-age=0'
  const base = `public, max-age=0, s-maxage=${rule.fresh}`
  return rule.stale > 0 ? `${base}, stale-while-revalidate=${rule.stale}` : base
}

/** The `entries()` of `export const prerender = { entries }`. */
export function prerenderEntries(
  prerender: Prerender | undefined,
): (() => Params[] | Promise<Params[]>) | undefined {
  return typeof prerender === 'object' ? prerender.entries : undefined
}
