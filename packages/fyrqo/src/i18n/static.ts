/**
 * Static output of a translated site (RFC 0007 §6), as strings the build and adapters write: the
 * `prefix` root page and `sitemap.xml` with every locale's alternates.
 */

import { escapeHtml } from '#config/text'
import type { I18nOptions } from '#spec'
import {
  type LocaleManifest,
  linkOptions,
  localePage,
  publishedLocales,
  routeSpelling,
  splitPrefix,
} from './resolve.ts'

export { type StaticPage, staticPages } from './resolve.ts'

/** Keep catalog contents and inline scripts out of deployment manifests and edge bundles. */
export function localeManifest(options: I18nOptions, routes: readonly string[]): LocaleManifest {
  const { catalogs: _, script: __, head: ___, ...policy } = options
  return { ...policy, routes }
}

/** The same Worker source for the optional standalone entry and a static adapter bundle. */
export function workerSource(manifest: LocaleManifest, runtime: string): string {
  return `import { localeHandler } from ${JSON.stringify(runtime)}
const handle = localeHandler(${JSON.stringify(manifest)})
type Host = {
  ASSETS: { fetch(request: Request): Promise<Response> }
  allowLocaleCookie?: (request: Request) => boolean
}
export default {
  fetch(request: Request & { cf?: { country?: string } }, env: Host) {
    return handle(request, (input) => env.ASSETS.fetch(input), {
      country: request.cf?.country, allowLocaleCookie: env.allowLocaleCookie?.(request),
    })
  },
}
`
}

/** The page a build writes at `/` with `prefix` routing: its file, its content, and its name in a clash report. */
export interface PrefixRoot {
  file: string
  owner: string
  html: string
}

/**
 * `prefix` routing: `/` names no locale. On a static host it opens the source's page (the server
 * redirects by the reader's language instead). `paths`: the root-relative pages written. Known before a page is
 * rendered, so a build reserves the file with its other output and never finds another one there afterwards.
 */
export function prefixRoot(i18n: I18nOptions, paths: readonly string[]): PrefixRoot | undefined {
  const languages = publishedLocales(i18n, '/')
  const target = (languages.find((l) => l.code === i18n.source) ?? languages[0])?.code
  if (!target) return undefined
  const to = `/${target}`
  if (i18n.routing !== 'prefix' || !paths.includes(to)) return undefined
  return {
    file: 'index.html',
    owner: `the page that opens ${to} from / (i18n routing 'prefix')`,
    html: `<!doctype html><html lang="${target}"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to}"><link rel="canonical" href="${to}"><title>${to}</title></head><body><a href="${to}">${to}</a></body></html>`,
  }
}

/** XML text and attributes escape as HTML's do. */
const xml = escapeHtml

/**
 * `sitemap.xml` of the prerendered pages, each with its `xhtml:link` alternates in every locale.
 * Needs `site` (sitemaps hold absolute URLs); none for `none` routing (one URL, many languages).
 */
export function sitemap(
  i18n: I18nOptions,
  paths: readonly string[],
  excluded?: ReadonlySet<string>,
): string | undefined {
  const site = i18n.site
  if (!site || i18n.routing === 'none') return undefined
  const links = linkOptions(i18n)
  const bases = [
    ...new Set(
      paths.map((p) => {
        const path = p.split('?')[0] ?? '/'
        if (!i18n.routing.startsWith('prefix')) return path
        const [code, raw] = splitPrefix(links, path)
        return code ? routeSpelling(i18n, raw, code, true) : raw
      }),
    ),
  ].sort()
  if (bases.length === 0) return undefined
  let out =
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
  let any = false
  for (const base of bases) {
    const page = localePage(i18n, base)
    if (!page.index) continue
    const visible = page.languages.filter((l) => !excluded?.has(indexKey(l.code, base)))
    const first = visible.find((l) => l.code === i18n.source) ?? visible[0]
    if (!first) continue
    any = true
    let links = ''
    if (page.alternates) {
      for (const l of visible)
        links += `<xhtml:link rel="alternate" hreflang="${xml(l.hreflang)}" href="${xml(l.href)}"/>`
      links += `<xhtml:link rel="alternate" hreflang="x-default" href="${xml(first.href)}"/>`
    }
    for (const l of visible) out += `<url><loc>${xml(l.href)}</loc>${links}</url>\n`
  }
  return any ? `${out}</urlset>\n` : undefined
}

/** Match the same file before and after the adapter normalizes the trailing slash. */
export function indexKey(code: string, path: string) {
  return code + ':' + path.replace(/\/+$/, '')
}
