import { slashHref, type TrailingSlash } from '#config/paths'
import { buildPath } from './match.ts'
import type { EndpointId, PageId, RouteParams, SearchInput, SearchValue } from './types.ts'

/** The query string and fragment of a link. */
export interface HrefOptions<R extends string = string> {
  /** Query parameters; arrays repeat the key, `undefined` and `null` are left out. */
  search?: SearchInput<R>
  /** The fragment, without `#`. */
  hash?: string
}

type Required<P> = { [K in keyof P]-?: undefined extends P[K] ? never : K }[keyof P]

/** `[]`/`[params?]` when the route has no required params, else `[params]`; then `[options?]`. */
export type HrefArgs<R extends string> = [keyof RouteParams<R>] extends [never]
  ? [params?: Record<string, never>, options?: HrefOptions<R>]
  : [Required<RouteParams<R>>] extends [never]
    ? [params?: RouteParams<R>, options?: HrefOptions<R>]
    : [params: RouteParams<R>, options?: HrefOptions<R>]

/** `?a=1&b=2` (`URLSearchParams` encoding), or `''` when nothing is set. */
export function searchString(search: Record<string, unknown> = {}): string {
  const qs = new URLSearchParams()
  for (const [key, value] of Object.entries(search)) {
    for (const v of Array.isArray(value) ? value : [value])
      if (v != null) qs.append(key, String(v as SearchValue))
  }
  const q = qs.toString()
  return q ? `?${q}` : ''
}

/**
 * A link to a route, checked by the compiler: `href('/blog/[slug]', { slug })` →
 * `/blog/hello`, or `/blog/hello/` with `app.trailingSlash: 'always'`. Unknown routes and missing or extra params are
 * type errors.
 */
export function href<R extends PageId | EndpointId>(route: R, ...args: HrefArgs<R>): string
export function href(
  route: string,
  params: Record<string, string | undefined> = {},
  options: { search?: Record<string, unknown>; hash?: string } = {},
  // `app.trailingSlash`, which the compiler adds to the calls of an app that has it (`slashedLinks`).
  slashes?: TrailingSlash,
): string {
  const path = slashHref(buildPath(route, params as Record<string, string>), slashes)
  const hash = options.hash ? `#${options.hash.replace(/^#/, '')}` : ''
  return `${path}${searchString(options.search)}${hash}`
}
