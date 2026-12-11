import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * A test for "a route can match a URL inside this folder" (`/brand`, for the route `/brand/profile` or
 * `/[team]/settings`). `patterns` are the app's route patterns; with `locales` in the URL (`/es/brand/profile`)
 * a folder under a locale's code is tried without it too. The folder's own URL with a slash (`/brand/`) doesn't
 * count: the server only redirects it to `/brand`.
 */
export function routesReach(
  patterns: readonly string[],
  locales: readonly string[] = [],
): (folder: string) => boolean {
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
    const paths = locales.includes(folder[0] ?? '') ? [folder, folder.slice(1)] : [folder]
    return paths.some((path) => routes.some((route) => reaches(route, path)))
  }
}

/** The static files of a build as path rules. */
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
  const pages = new Set(prerendered)
  const closed: string[] = []
  for (;;) {
    const files: string[] = []
    // The rules each folder opened for its routes costs: its own files and whole folders.
    const cost = new Map<string, number>()
    const walk = (folder: string, prefix: string, opened?: string): void => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue
        const url = `${prefix}/${entry.name}`
        if (entry.isDirectory()) {
          if (`${url}/` === assetsPrefix) continue
          const reached = !closed.includes(url) && served(url)
          if (reached || prerendered.some((p) => p.startsWith(`${url}/`))) {
            walk(join(folder, entry.name), url, reached ? url : opened)
            continue
          }
        } else if (
          entry.name.endsWith('.html') &&
          pages.has(url === '/index.html' ? '/' : url.slice(0, -5))
        )
          continue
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
