/** Route matching shared with the starters. Keep this module standalone. */
/** A path in a rule: a base path, or `{ path, exact: true }` for that path alone. */
export type PathPattern = string | { path: string; exact?: boolean | undefined }

/** Which routes a deployment serves: `include` first (none: all), then `exclude`. */
export interface RouteLists {
  include?: readonly PathPattern[] | undefined
  exclude?: readonly PathPattern[] | undefined
}

/** Patterns as regexes, made once each: patterns come from the config, so there are as many as it has. */
const compiled = new Map<string, RegExp>()

/** True if `path` is the pattern's path or under it (see the module's comment); with `exact`, that path alone. */
export function pathMatches(pattern: string, path: string, exact = false): boolean {
  return pathExpression(pattern, exact).test(path)
}

/** The compiled path rule for serialized static detection. */
export function pathExpression(pattern: string, exact: boolean): RegExp {
  const key = exact ? '=' + pattern : pattern
  let re = compiled.get(key)
  if (!re) {
    // A whole star consumes a segment. Inside a segment it can also match an empty string.
    // A double star consumes any number of segments. The browser's store also uses this matcher.
    let end = pattern === '/*' ? 0 : pattern.length
    while (end && pattern[end - 1] === '/') end--
    const base = pattern
      .slice(0, end)
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\/\*\*?(?=\/|$)|\*/g, (m) =>
        m === '*' ? '[^/]*' : m === '/*' ? '/[^/]+' : '(/[^/]*)*',
      )
    re = new RegExp(`^${base}${exact ? '/?$' : '(/|$)'}`)
    compiled.set(key, re)
  }
  return re
}

/** A pattern's path and whether it is exact. */
export function patternOf(p: PathPattern): { path: string; exact: boolean } {
  return typeof p === 'string'
    ? { path: p, exact: false }
    : { path: p.path, exact: p.exact === true }
}

/** True if `path` matches one of `patterns`. */
export function matchesAny(patterns: readonly PathPattern[], path: string): boolean {
  return patterns.some((p) => {
    const { path: pattern, exact } = patternOf(p)
    return pathMatches(pattern, path, exact)
  })
}

/** True if the lists serve `path`: in `include` (when given), and not in `exclude`. */
export function served(lists: RouteLists | undefined, path: string): boolean {
  if (lists?.include && !matchesAny(lists.include, path)) return false
  return !(lists?.exclude && matchesAny(lists.exclude, path))
}
