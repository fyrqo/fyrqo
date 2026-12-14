import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { checkOutputFiles, renderNative } from '#adapters/utils'
import { PRERENDER_HEADER } from '#config/defaults'
import { type PrefixRoot, prefixRoot, type StaticPage, sitemap, staticPages } from '#i18n/static'
import { buildPath, fileFor, type RouteDef } from '#router'
import type { I18nOptions } from '#spec'

interface ServerEntry {
  handler: (request: Request) => Promise<Response>
  routes: RouteDef[]
  options?: { i18n?: I18nOptions }
}

/** The files of a prerendered page: one per locale with `i18n`. */
export function pageFiles(i18n: I18nOptions | undefined, path: string): StaticPage[] {
  return i18n ? staticPages(i18n, path) : [{ url: path, file: fileFor(path) }]
}

/** A page to prerender: its URL path, and the route it comes from. */
export interface PrerenderPage {
  path: string
  route: string
}

/**
 * The pages of the routes that `export const prerender = true`: a static pattern as it is, a
 * dynamic one once per `entries()` item. Both runtimes prerender this list. Pages with an
 * `action` or `revalidate` are left to the server.
 */
export async function prerenderList(
  routes: readonly RouteDef[],
  log: (message: string) => void,
): Promise<PrerenderPage[]> {
  const pages: PrerenderPage[] = []
  for (const route of routes) {
    const page = route.page
    if (!page?.prerender) continue
    if (page.action) {
      log(
        `prerender: ${route.pattern} has an \`action\` (form posts need the server), so it isn't prerendered`,
      )
      continue
    }
    if (page.revalidate !== undefined) {
      log(`prerender: ${route.pattern} has \`revalidate\`, so it's regenerated at runtime instead`)
      continue
    }
    if (!route.pattern.includes('[')) pages.push({ path: route.pattern, route: route.pattern })
    else if (page.entries)
      for (const p of await page.entries())
        pages.push({ path: buildPath(route.pattern, p), route: route.pattern })
    else log(`prerender: skipped ${route.pattern}: a dynamic page needs \`entries()\``)
  }
  return pages
}

/** The Rust build's binary: it renders the pages instead of the TS handler. */
export interface NativeRenderer {
  binary: string
  /** The build's `outDir` (`FYRQO_DIST`). */
  outDir: string
}

/**
 * Renders pages that `export const prerender = true` to HTML files in `clientDir`, next to the
 * other static files: `/about` → `about.html`. Hosts serve them without running the server;
 * the server still renders them if a host doesn't. Pages with `revalidate` are left to ISR.
 * `native`: the Rust build renders the same pages with its binary. Returns the URL paths written.
 */
export async function prerenderPages(
  serverEntry: string,
  clientDir: string,
  log: (message: string) => void,
  native?: NativeRenderer,
): Promise<string[]> {
  const { handler, routes, options } = (await import(
    `${serverEntry}?t=${Date.now()}`
  )) as ServerEntry
  const i18n = options?.i18n
  const pages = await prerenderList(routes, log)
  const paths = pages.map((p) => p.path)
  // Translated: once per locale.
  const files = pages.flatMap((p) =>
    pageFiles(i18n, p.path).map((f) => ({
      ...f,
      owner: f.url === p.route ? p.route : `${p.route} (${f.url})`,
    })),
  )
  const written = files
    .filter((p) => p.url.startsWith('/') && p.file === fileFor(p.url.split('?')[0] as string))
    .map((p) => p.url)
  // A file of the build's own, planned with the pages: nothing of the app's is replaced by it unseen.
  const root = i18n && prefixRoot(i18n, written)
  // Before writing anything: a file two routes (or a route and `public/`) would both write.
  checkOutputFiles(root ? [...files, root] : files, clientDir)
  if (native)
    await renderNative(
      native.binary,
      native.outDir,
      clientDir,
      files.map((f) => ({
        path: f.url,
        file: f.file,
        page: true,
        ...(f.headers ? { headers: f.headers } : {}),
      })),
    )
  else
    for (const page of files) {
      const url = page.url.startsWith('http') ? page.url : `http://localhost${page.url}`
      const res = await handler(
        new Request(url, {
          headers: { accept: 'text/html', [PRERENDER_HEADER]: '1', ...page.headers },
        }),
      )
      if (res.status !== 200) throw new Error(`Prerendering ${page.url} returned ${res.status}`)
      const file = join(clientDir, page.file)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, await res.text())
    }
  const n = paths.length
  if (n > 0)
    log(
      `prerendered ${n} page${n === 1 ? '' : 's'}${i18n ? ` in ${i18n.locales.length} locales` : ''}${native ? ' (Rust)' : ''}`,
    )
  if (i18n) {
    // The sitemap lists route paths: domain pages have absolute URLs and host folders instead.
    if (writeLocaleFiles(clientDir, i18n, root, paths).sitemap)
      log('sitemap.xml with alternates in every locale')
    else if (!i18n.site && n > 0)
      log('i18n: no `site`, so prerendered pages have root-relative alternate links and no sitemap')
  }
  return written
}

/**
 * The `prefix` root page and the sitemap of a translated site, next to its pages. `root`: the root page the
 * build planned, if any; `paths`: the route paths prerendered, before localizing.
 */
export function writeLocaleFiles(
  dir: string,
  i18n: I18nOptions,
  root: PrefixRoot | undefined,
  paths: readonly string[],
): { sitemap: boolean } {
  if (root) writeFileSync(join(dir, root.file), root.html)
  // An app's own `public/sitemap.xml` wins.
  const map = existsSync(join(dir, 'sitemap.xml')) ? undefined : sitemap(i18n, paths)
  if (map) writeFileSync(join(dir, 'sitemap.xml'), map)
  return { sitemap: map !== undefined }
}
