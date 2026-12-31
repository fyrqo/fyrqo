/** `sitemap.xml` of the pages that a build has written (RFC 0054). */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TrailingSlash } from '#config/paths'
import { escapeHtml } from '#config/text'
import { sitemap } from '#i18n/static'
import type { I18nOptions } from '#spec'
import { renderPath } from './paths.ts'

const FILE = 'sitemap.xml'

/** The options that name the site. */
export interface SiteOptions {
  site?: string
  i18n?: I18nOptions
}

/** Where a site runs whose pages have one address each: it has one language, or all of them at the same addresses. */
export const plainSite = ({ site, i18n }: SiteOptions): string | undefined =>
  i18n ? (i18n.routing === 'none' ? i18n.site : undefined) : site

/** Of the pages at `paths`. `excluded`: those with `noindex`, as `indexingReport` notes them. */
export function siteMap(
  options: SiteOptions,
  paths: readonly string[],
  excluded: ReadonlySet<string>,
  slashes?: TrailingSlash,
): string | undefined {
  const site = plainSite(options)
  if (site) return pagesSitemap(site, paths, excluded, slashes)
  return options.i18n && sitemap(options.i18n, paths, excluded, slashes)
}

function pagesSitemap(
  site: string,
  paths: readonly string[],
  excluded: ReadonlySet<string>,
  slashes?: TrailingSlash,
): string | undefined {
  // Of one page with several queries, the file is one.
  const pages = new Set(paths.map((path) => renderPath(path.split('?')[0] || '/', slashes)))
  const shown = [...pages].filter((path) => path.startsWith('/') && !excluded.has(path)).sort()
  if (shown.length === 0) return undefined
  const urls = shown.map((path) => `<url><loc>${escapeHtml(site + path)}</loc></url>\n`)
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('')}</urlset>\n`
}

/** Whether the app has a sitemap of its own: a file, or a route that would no longer be asked beside one. */
export const hasSitemap = (dir: string, routes: readonly { pattern: string }[]): boolean =>
  existsSync(join(dir, FILE)) || routes.some(({ pattern }) => pattern === `/${FILE}`)

/** Writes the sitemap of a site that has none of its own. Whether it did. */
export function writeSitemap(
  dir: string,
  routes: readonly { pattern: string }[],
  text: string | undefined,
): boolean {
  if (text === undefined || hasSitemap(dir, routes)) return false
  writeFileSync(join(dir, FILE), text)
  return true
}
