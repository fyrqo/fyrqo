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

/**
 * A path or a pattern as it reads: `/caf%C3%A9` is `/café`, `/users/%40me` is `/users/@me`, as a route gets its params.
 * `%25`, `%2F` and `%2A` stay, because `%`, `/` and `*` mean something else here.
 */
export function readable(path: string): string {
  if (!path.includes('%')) return path
  return path
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(
          segment.replace(
            /%(?:(2[5af])|(?![\da-f]{2}))/gi,
            (_, kept = '25') => `%25${String(kept).toUpperCase()}`,
          ),
        )
      } catch {
        return segment
      }
    })
    .join('/')
}

const reads = (pattern: string, path: string, exact: boolean): boolean =>
  pathExpression(readable(pattern), exact).test(path)

/** A path as an app reads its param that takes it for a file's: `a%2Fb`, `a\b` and `a//b` are `a/b`, `a%2F../b` is `b`. */
function asFile(path: string): string {
  const parts: string[] = []
  for (const part of path.split(/%2F|[\\/]/))
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  return `/${parts.join('/')}`
}

/**
 * True if `path` is the pattern's path or under it (see the module's comment); with `exact`, that path alone. However
 * the two are escaped; and what an app may read as a file's path (`asFile`) is under `/files/a` too: `/files//a`.
 */
export function pathMatches(pattern: string, path: string, exact = false): boolean {
  const asked = readable(path)
  return (
    reads(pattern, asked, exact) ||
    (/%2F|\\|\/\//.test(asked) && reads(pattern, asFile(asked), exact))
  )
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
  const { include, exclude } = lists ?? {}
  // `include` opens: an odd spelling brings nothing in that is not under one of its paths as it was asked for.
  if (include) {
    const asked = readable(path)
    const names = (p: PathPattern): boolean => {
      const { path: pattern, exact } = patternOf(p)
      return reads(pattern, asked, exact)
    }
    if (!include.some(names)) return false
  }
  return !(exclude && matchesAny(exclude, path))
}
