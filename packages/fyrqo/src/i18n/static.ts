/**
 * Static output of a translated site (RFC 0007 §6), as strings the build and adapters write: the
 * `prefix` root page and `sitemap.xml` with every locale's alternates.
 */
import type { I18nOptions } from '#spec'
import { linkOptions, localizeHref, splitPrefix } from './resolve.ts'

export { type StaticPage, staticPages } from './resolve.ts'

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
  const to = `/${i18n.source}`
  if (i18n.routing !== 'prefix' || !paths.includes(to)) return undefined
  return {
    file: 'index.html',
    owner: `the page that opens ${to} from / (i18n routing 'prefix')`,
    html: `<!doctype html><html lang="${i18n.source}"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${to}"><link rel="canonical" href="${to}"><title>${to}</title></head><body><a href="${to}">${to}</a></body></html>`,
  }
}

const xml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * `sitemap.xml` of the prerendered pages, each with its `xhtml:link` alternates in every locale.
 * Needs `site` (sitemaps hold absolute URLs); none for `none` routing (one URL, many languages).
 */
export function sitemap(i18n: I18nOptions, paths: readonly string[]): string | undefined {
  const site = i18n.site
  if (!site || i18n.routing === 'none') return undefined
  const links = linkOptions(i18n)
  const bases = [
    ...new Set(paths.map((p) => splitPrefix(links, p.split('?')[0] as string)[1])),
  ].sort()
  if (bases.length === 0) return undefined
  const url = (path: string, code: string): string => {
    // From the source's site: other locales' domains become absolute.
    const href = localizeHref(links, path, code, i18n.source, 'https:')
    return href.startsWith('http') ? href : `${site}${href}`
  }
  let out =
    '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n'
  for (const base of bases)
    for (const l of i18n.locales) {
      out += `<url><loc>${xml(url(base, l.code))}</loc>`
      for (const a of i18n.locales)
        out += `<xhtml:link rel="alternate" hreflang="${xml(a.code)}" href="${xml(url(base, a.code))}"/>`
      out += `<xhtml:link rel="alternate" hreflang="x-default" href="${xml(url(base, i18n.source))}"/></url>\n`
    }
  return `${out}</urlset>\n`
}
