import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { prefixRootPage, type StaticPage, sitemap, staticPages } from '@fyrqo/i18n/static'
import { buildPath, fileFor, type RouteDef } from '@fyrqo/router'
import type { I18nOptions } from '@fyrqo/spec'

interface ServerEntry {
  handler: (request: Request) => Promise<Response>
  routes: RouteDef[]
  options?: { i18n?: I18nOptions }
}

/** The files of a prerendered page: one per locale with `i18n`. */
export function pageFiles(i18n: I18nOptions | undefined, path: string): StaticPage[] {
  return i18n ? staticPages(i18n, path) : [{ url: path, file: fileFor(path) }]
}

/**
 * Renders pages that `export const prerender = true` to HTML files in `clientDir`, next to the
 * other static files: `/about` → `about.html`. Hosts serve them without running the server;
 * the server still renders them if a host doesn't. Pages with `revalidate` are left to ISR.
 * Returns the URL paths written.
 */
export async function prerenderPages(
  serverEntry: string,
  clientDir: string,
  log: (message: string) => void,
): Promise<string[]> {
  const { handler, routes, options } = (await import(
    `${serverEntry}?t=${Date.now()}`
  )) as ServerEntry
  const i18n = options?.i18n
  const paths: string[] = []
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
    if (!route.pattern.includes('[')) paths.push(route.pattern)
    else if (page.entries)
      for (const p of await page.entries()) paths.push(buildPath(route.pattern, p))
    else log(`prerender: skipped ${route.pattern}: a dynamic page needs \`entries()\``)
  }
  const written: string[] = []
  for (const path of paths) {
    // Translated: once per locale.
    for (const page of pageFiles(i18n, path)) {
      const url = page.url.startsWith('http') ? page.url : `http://localhost${page.url}`
      const res = await handler(
        new Request(url, {
          headers: { accept: 'text/html', 'x-fyrqo-prerender': '1', ...page.headers },
        }),
      )
      if (res.status !== 200) throw new Error(`Prerendering ${page.url} returned ${res.status}`)
      const file = join(clientDir, page.file)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, await res.text())
      if (page.url.startsWith('/') && page.file === fileFor(page.url.split('?')[0] as string))
        written.push(page.url)
    }
  }
  const n = paths.length
  if (n > 0)
    log(
      `prerendered ${n} page${n === 1 ? '' : 's'}${i18n ? ` in ${i18n.locales.length} locales` : ''}`,
    )
  return written
}

/** The `prefix` root page and the sitemap of a translated site, next to its pages. */
export function writeLocaleFiles(
  dir: string,
  i18n: I18nOptions,
  paths: readonly string[],
): { sitemap: boolean } {
  const root = prefixRootPage(i18n, paths)
  if (root) writeFileSync(join(dir, 'index.html'), root)
  // An app's own `public/sitemap.xml` wins.
  const map = existsSync(join(dir, 'sitemap.xml')) ? undefined : sitemap(i18n, paths)
  if (map) writeFileSync(join(dir, 'sitemap.xml'), map)
  return { sitemap: map !== undefined }
}

/** After prerendering (either runtime): the `prefix` root page and the sitemap. */
export function finishStatic(
  clientDir: string,
  serverDir: string,
  paths: string[],
  log: (m: string) => void,
): void {
  const file = join(serverDir, 'options.json')
  if (!existsSync(file)) return
  const { i18n } = JSON.parse(readFileSync(file, 'utf8')) as { i18n?: I18nOptions }
  if (!i18n) return
  if (writeLocaleFiles(clientDir, i18n, paths).sitemap)
    log('sitemap.xml with alternates in every locale')
  else if (!i18n.site && paths.length > 0)
    log('i18n: no `site`, so prerendered pages have root-relative alternate links and no sitemap')
}
