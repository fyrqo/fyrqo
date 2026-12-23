import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CACHE_IMMUTABLE } from '#config/defaults'
import { ASSETS_PREFIX } from '#config/defaults-assets'
import { CLOUDFLARE_HEADER_RULES_MAX } from '#config/defaults-hosts'
import { type FileRule, pathMatches, resolveHeaders } from '#config/headers'
import { fileAddress, fileFor } from '#config/paths'
import type { HeadersContext } from './index.ts'

/** The rules for files a host serves itself: long-lived caching for hashed build files, then the build's. */
export function staticRules(ctx: HeadersContext): FileRule[] {
  return [
    {
      path: `${ctx.immutable?.prefix ?? ASSETS_PREFIX}*`,
      set: { 'Cache-Control': ctx.immutable?.cacheControl ?? CACHE_IMMUTABLE },
    },
    ...(ctx.headers ?? []),
  ]
}

/** Says so when `_headers` in `out` has more rules than Cloudflare reads: the last ones win, and those it skips. */
export function sayHeaderLimit(out: string, log: (message: string) => void): void {
  const lines = readFileSync(join(out, '_headers'), 'utf8').split('\n')
  const rules = lines.filter((line) => /^(?:\/|\w+:\/\/)/.test(line))
  const max = CLOUDFLARE_HEADER_RULES_MAX
  if (rules.length > max)
    log(
      `warning: _headers has ${rules.length} rules and Cloudflare reads the first ${max} of a file. It skips the rest, from ${rules[max]} on: name fewer paths in \`headers\` and \`rules\`, such as a folder of pages in place of each page.`,
    )
}

/** A removal a host cannot follow: the rule, the header as the rule names it, and the static URLs it is for. */
export interface Unremovable {
  path: string
  header: string
  urls: string[]
}

/**
 * The removals in the rules that leave a static file without a header the host adds to such files itself
 * (`hostAdds`, lower case). A host whose rules only set headers has no way to honour these: the file would keep
 * the host's value while the app's own responses lose the header. `urls` are the static files as they are served.
 */
export function unremovable(
  ctx: HeadersContext,
  urls: readonly string[],
  hostAdds: readonly string[],
): Unremovable[] {
  const rules = staticRules(ctx)
  const found = new Map<string, Unremovable>()
  for (const url of urls)
    for (const [name, value] of resolveHeaders(rules, url)) {
      if (value !== null || !hostAdds.includes(name)) continue
      // The rule that has the last word: the last one that matches and names the header.
      const names = (r: FileRule): string | undefined =>
        r.remove?.find((n) => n.toLowerCase() === name)
      const rule = rules.filter((r) => pathMatches(r.path, url, r.exact) && names(r)).at(-1)
      const header = rule && names(rule)
      if (!rule || !header) continue
      const key = `${rule.path}\n${name}`
      const entry = found.get(key) ?? { path: rule.path, header, urls: [] }
      entry.urls.push(url)
      found.set(key, entry)
    }
  return [...found.values()]
}

/**
 * A test for "a route can match a URL inside this folder" (`/brand`, for the route `/brand/profile` or
 * `/[team]/settings`). `patterns` are the app's route patterns, in every language. The folder's own URL with a slash
 * (`/brand/`) doesn't count: the server only redirects it to `/brand`.
 */
export function routesReach(patterns: readonly string[]): (folder: string) => boolean {
  const routes = patterns.map((pattern) => pattern.split('/').filter(Boolean))
  const reaches = (route: readonly string[], folder: readonly string[], r = 0, f = 0): boolean => {
    const segment = route[r]
    // Every folder of the path is matched: the route needs one more segment to be inside it.
    if (f === folder.length) return segment !== undefined
    if (segment === undefined) return false
    if (segment.startsWith('[...')) return true
    if (segment.startsWith('[['))
      return reaches(route, folder, r + 1, f + 1) || reaches(route, folder, r + 1, f)
    if (segment.startsWith('[')) return reaches(route, folder, r + 1, f + 1)
    return segment === folder[f] && reaches(route, folder, r + 1, f + 1)
  }
  return (url) => {
    const folder = url.split('/').filter(Boolean)
    return routes.some((route) => reaches(route, folder))
  }
}

/** The static files of a build as path rules, by the address a browser asks for them. */
export interface FileRules {
  /** One rule per file (`/favicon.svg`), and per folder that is static as a whole (`/images/*`). */
  files: string[]
  /** Folders a route reaches that are one rule all the same: listed file by file, `files` would pass `max`. */
  closed: string[]
}

/**
 * Path rules for the static files in `dir`. A folder is one rule (`/images/*`) unless it also holds URLs the
 * server answers: a prerendered page below it, or a URL `served` says a route can match. Such a folder's files
 * are listed one by one, so no rule takes a route's URL with it. Prerendered pages (`about.html`) and
 * `assetsPrefix`, the build's own folder, have their rules elsewhere and are left out.
 *
 * Hosts cap the number of rules. Over `max`, the folder `served` opened that costs the most rules becomes one
 * rule again (and is named in `closed`), until the files fit or no such folder is left.
 */
export function fileRules(
  dir: string,
  prerendered: readonly string[],
  assetsPrefix: string,
  served: (folder: string) => boolean = () => false,
  max = Number.POSITIVE_INFINITY,
): FileRules {
  const written = prerendered.map((page) => `/${fileFor(page)}`)
  const pages = new Set(written)
  const closed: string[] = []
  for (;;) {
    const files: string[] = []
    // The rules each folder opened for its routes costs: its own files and whole folders.
    const cost = new Map<string, number>()
    const walk = (folder: string, prefix: string, opened?: string): void => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const file = `${prefix}/${entry.name}`
        // `/.well-known/` is for what everybody may ask for (RFC 8615).
        if (/^[_.]/.test(entry.name) && file !== '/.well-known') continue
        const url = fileAddress(file)
        if (entry.isDirectory()) {
          if (`${url}/` === assetsPrefix) continue
          const reached = !closed.includes(url) && served(url)
          if (reached || written.some((page) => page.startsWith(`${file}/`))) {
            walk(join(folder, entry.name), file, reached ? url : opened)
            continue
          }
        } else if (pages.has(file)) continue
        files.push(entry.isDirectory() ? `${url}/*` : url)
        if (opened !== undefined) cost.set(opened, (cost.get(opened) ?? 0) + 1)
      }
    }
    walk(dir, '')
    const [worst] = [...cost].sort((a, b) => b[1] - a[1])
    if (files.length <= max || !worst) return { files, closed }
    closed.push(worst[0])
  }
}
