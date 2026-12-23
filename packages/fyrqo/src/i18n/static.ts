/**
 * Static output of a translated site (RFC 0007 §6), as strings the build and adapters write: the
 * `prefix` root page and `sitemap.xml` with every locale's alternates.
 */

import { builtAddress, fileFor, pathMatches, slashHref, type TrailingSlash } from '#config/paths'
import { escapeHtml } from '#config/text'
import type { I18nOptions } from '#spec'
import {
  besideSource,
  type LocaleManifest,
  linkOptions,
  localePage,
  pageAt,
  publishedLocales,
  type ResolveOptions,
  routeSpelling,
  splitPrefix,
  staticPages,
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
export function prefixRoot(
  i18n: I18nOptions,
  paths: readonly string[],
  slashes?: TrailingSlash,
): PrefixRoot | undefined {
  const languages = publishedLocales(i18n, '/')
  const target = (languages.find((l) => l.code === i18n.source) ?? languages[0])?.code
  if (!target || i18n.routing !== 'prefix' || !paths.includes(`/${target}`)) return undefined
  const to = slashHref(`/${target}`, slashes)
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
  slashes?: TrailingSlash,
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
    const page = localePage(i18n, base, '', '', 'https:', slashes)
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

/**
 * The addresses a host serves the files of the page at `path` at, in every language. A file beside the source's
 * (`about.es.html`) has two: some hosts take the `.html` off.
 */
export function pageAddresses(o: ResolveOptions, path: string): string[] {
  return staticPages(o, path).flatMap(({ url, file }) => {
    if (!besideSource(o)) return new URL(url, 'http://localhost').pathname
    const address = builtAddress(`/${file}`)
    return file === fileFor(path) ? path : [address, address.replace(/\.html$/, '')]
  })
}

const segments = (path: string): string[] => path.split('/').filter(Boolean)

/** `rule`, which names the page at `path`, as it names the page's `address`: `/docs/*` → `/es/documentacion/*`. */
function ruleAt(rule: string, path: string, address: string): string {
  const from = segments(path)
  const to = segments(address)
  const ahead = to.length - from.length
  const named = segments(rule).map((s, i) =>
    s.includes('*') || from[i] === to[i + ahead] ? s : (to[i + ahead] ?? s),
  )
  const pattern = `/${[...to.slice(0, ahead), ...named].join('/')}`
  return pathMatches(pattern, address) ? pattern : address
}

/**
 * The rules (of headers, of caching) for a host that serves the files itself. A rule names a page by its route path,
 * so it is followed by the same rule for the page's addresses in the other languages (`/docs` → `/es/documentacion`),
 * and never for the address of a page it does not name. `pages`: the prerendered pages, by route path or address.
 */
export function localizedRules<T extends { path: string }>(
  rules: readonly T[],
  o: ResolveOptions | undefined,
  pages: readonly string[],
): (T & { exact?: boolean })[] {
  if (!o) return [...rules]
  const files = [...new Set(pages.map((page) => pageAt(o, page).path))].flatMap((path) =>
    pageAddresses(o, path).map((address) => ({ path, address })),
  )
  return rules.flatMap((rule) => {
    const others = files.filter((f) => !pathMatches(rule.path, f.path)).map((f) => f.address)
    const all: (T & { exact?: boolean })[] = [rule]
    // Patterns that would take another page with them: tried once.
    const tooWide = new Set<string>()
    for (const { path, address } of files) {
      if (!pathMatches(rule.path, path)) continue
      if (all.some((r) => pathMatches(r.path, address, r.exact))) continue
      const pattern = ruleAt(rule.path, path, address)
      if (!tooWide.has(pattern) && others.some((other) => pathMatches(pattern, other)))
        tooWide.add(pattern)
      if (!tooWide.has(pattern)) all.push({ ...rule, path: pattern })
      else if (!others.includes(address)) all.push({ ...rule, path: address, exact: true })
    }
    return all
  })
}

/**
 * Route patterns with those of the other languages, as the server answers them: each locale's prefix, with and without
 * its translated segments.
 */
export function localizedPatterns(
  o: I18nOptions | undefined,
  patterns: readonly string[],
): string[] {
  if (!o || besideSource(o)) return [...patterns]
  const local = o.locales.flatMap(({ code }) => {
    const prefix = o.routing === 'domain' ? '' : `/${code}`
    return patterns
      .flatMap((pattern) => [pattern, o.pathTranslations?.[code]?.[pattern] ?? pattern])
      .map((path) => (prefix && path === '/' ? prefix : prefix + path))
  })
  return [...new Set([...patterns, ...local])]
}

/** Match the same file before and after the adapter normalizes the trailing slash. */
export function indexKey(code: string, path: string) {
  return code + ':' + path.replace(/\/+$/, '')
}
