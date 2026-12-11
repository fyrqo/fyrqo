/**
 * Locale resolution (RFC 0007 §5), specified once: `packages/fyrqo/spec/fixtures/i18n.json`
 * holds the test vectors both runtimes are checked against (`fyrqo::i18n::resolve` in Rust).
 *
 * A URL that names a locale always wins. Detection (cookie, then `Accept-Language`, in `detect`
 * order) only chooses where `/` sends someone, or the language on `query` / `none` routing.
 * Crawlers (a known bot, or no `Accept-Language`) are never redirected by header.
 */
import { I18N_CRAWLERS, I18N_REDIRECT_STATUS } from '#config/defaults'
import type { I18nCookie, I18nRouting } from '#spec'
import { type LinkOptions, splitPrefix } from './link.ts'

export type { LinkOptions } from './link.ts'
export { localizeHref, splitPrefix, unlocalized } from './link.ts'

/** What resolution needs from the `i18n` options. */
export interface ResolveOptions {
  source: string
  locales: readonly { code: string }[]
  routing: I18nRouting
  domains?: Record<string, string>
  queryParam: string
  detect: readonly ('url' | 'cookie' | 'header')[]
  cookie: I18nCookie | false
  /** User agents never redirected by `Accept-Language` (lowercase substrings). Default: `I18N_CRAWLERS`. */
  crawlers?: readonly string[]
  /** Status of the redirect to the detected locale. Default 302. */
  redirectStatus?: number
}

/** The request, as resolution reads it. */
export interface LocaleRequest {
  url: string
  cookie?: string | null
  acceptLanguage?: string | null
  userAgent?: string | null
}

export interface LocaleResolution {
  locale: string
  /** The path routes are matched against: the locale prefix removed. */
  path: string
  /** Where a page request goes instead (root-relative), with `status`. */
  redirect?: string
  status?: number
  /** A locale prefix that is not configured (`/es-xx/…`): 404, so it is not duplicate content. */
  notFound?: boolean
  /** Request headers the answer depends on (`Vary`). */
  vary?: string[]
}

/** `/es-xx`: a language with a region or script, which as a first segment means a locale. */
const LOCALE_LIKE = /^[a-z]{2,3}-[a-z0-9]{2,8}$/i

/** The options link localization reads, from the resolution options. */
export function linkOptions(o: ResolveOptions): LinkOptions {
  return {
    source: o.source,
    codes: o.locales.map((l) => l.code),
    routing: o.routing,
    domains: o.domains ?? {},
    queryParam: o.queryParam,
  }
}

/** A known crawler, or a client that sends no `Accept-Language` (crawlers don't). */
export function isCrawler(
  userAgent: string | null | undefined,
  acceptLanguage: string | null | undefined,
  crawlers: readonly string[] = I18N_CRAWLERS,
): boolean {
  if (!acceptLanguage) return true
  const ua = (userAgent ?? '').toLowerCase()
  return crawlers.some((s) => ua.includes(s))
}

/** The configured locale that best fits an `Accept-Language` header (`es-AR` → `es`), if any. */
export function bestFit(header: string, codes: readonly string[]): string | undefined {
  const ranges = header
    .split(',')
    .map((part, i) => {
      const [tag = '', ...params] = part.trim().split(';')
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
      return { tag: tag.trim().toLowerCase(), q: q ? Number(q.slice(2)) : 1, i }
    })
    .filter((r) => r.tag && r.tag !== '*' && r.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i)
  const lower = codes.map((c) => c.toLowerCase())
  const base = (tag: string): string => tag.split('-')[0] as string
  for (const { tag } of ranges) {
    const exact = lower.indexOf(tag)
    if (exact >= 0) return codes[exact]
    const language = lower.indexOf(base(tag))
    if (language >= 0) return codes[language]
    const sibling = lower.findIndex((c) => base(c) === base(tag))
    if (sibling >= 0) return codes[sibling]
  }
  return undefined
}

/** A cookie's value from a `Cookie` header. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0 || part.slice(0, eq).trim() !== name) continue
    try {
      return decodeURIComponent(part.slice(eq + 1).trim())
    } catch {
      return undefined
    }
  }
  return undefined
}

/** The request's locale and the path its routes are matched against. */
export function resolveLocale(o: ResolveOptions, req: LocaleRequest): LocaleResolution {
  const codes = o.locales.map((l) => l.code)
  const url = new URL(req.url)
  const path = url.pathname
  const prefixed = o.routing === 'prefix' || o.routing === 'prefix-except-source'
  let named: string | undefined
  if (prefixed) {
    const [code, stripped] = splitPrefix(linkOptions(o), path)
    if (code) {
      // The source's own prefix is not its URL: send it to the canonical one.
      // Leading slashes collapse to one: `/en//evil.example` must not send anyone to
      // the protocol-relative `//evil.example`.
      if (o.routing === 'prefix-except-source' && code === o.source) {
        const to = `/${stripped.replace(/^[/\\]+/, '')}${url.search}`
        return { locale: code, path: stripped, redirect: to, status: 308 }
      }
      return { locale: code, path: stripped }
    }
    const first = path.split('/')[1] ?? ''
    if (LOCALE_LIKE.test(first)) return { locale: o.source, path, notFound: true }
    if (o.routing === 'prefix-except-source' && path !== '/') named = o.source
  } else if (o.routing === 'domain') {
    named = o.domains?.[url.host] ?? o.domains?.[url.hostname]
  } else if (o.routing === 'query') {
    const q = url.searchParams.get(o.queryParam)
    if (q !== null && codes.includes(q)) named = q
  }
  if (named) return { locale: named, path }

  const crawler = isCrawler(req.userAgent, req.acceptLanguage, o.crawlers)
  const vary: string[] = []
  let detected: string | undefined
  for (const d of o.detect) {
    if (detected) break
    if (d === 'cookie' && o.cookie) {
      vary.push('Cookie')
      const c = readCookie(req.cookie, o.cookie.name)
      if (c && codes.includes(c)) detected = c
    } else if (d === 'header') {
      vary.push('Accept-Language')
      if (!crawler && req.acceptLanguage) detected = bestFit(req.acceptLanguage, codes)
    }
  }
  const locale = detected ?? o.source
  const out: LocaleResolution = { locale, path }
  if (vary.length > 0) out.vary = vary
  if (o.routing === 'prefix' || (o.routing === 'prefix-except-source' && locale !== o.source)) {
    out.redirect = `/${locale}${path === '/' ? '' : path}${url.search}`
    out.status = o.redirectStatus ?? I18N_REDIRECT_STATUS
  }
  return out
}

/** A prerendered file of a page in one locale: the request that renders it and where it goes. */
export interface StaticPage {
  /** Root-relative, or absolute for `domain` routing. */
  url: string
  /** Relative to the static output. */
  file: string
  /** Request headers that pick the locale (`none` routing). */
  headers?: Record<string, string>
}

const fileFor = (path: string): string => (path === '/' ? 'index.html' : `${path.slice(1)}.html`)

/**
 * The files a prerendered page is written to, one per locale (RFC 0007 §6): `/es/pricing.html`
 * (prefix), `<host>/pricing.html` (domain), or `pricing.es.html` next to the source's (query and
 * none, which the head script opens).
 */
export function staticPages(o: ResolveOptions, path: string): StaticPage[] {
  const codes = o.locales.map((l) => l.code)
  const prefixed = (code: string): string => `/${code}${path === '/' ? '' : path}`
  const beside = (code: string): string => fileFor(path).replace(/\.html$/, `.${code}.html`)
  switch (o.routing) {
    case 'prefix':
      return codes.map((c) => ({ url: prefixed(c), file: fileFor(prefixed(c)) }))
    case 'prefix-except-source':
      return codes.map((c) =>
        c === o.source
          ? { url: path, file: fileFor(path) }
          : { url: prefixed(c), file: fileFor(prefixed(c)) },
      )
    case 'domain':
      return Object.entries(o.domains ?? {}).map(([host]) => ({
        url: `http://${host}${path}`,
        file: `${host}/${fileFor(path)}`,
      }))
    case 'query':
      return codes.map((c) =>
        c === o.source
          ? { url: path, file: fileFor(path) }
          : { url: `${path}?${new URLSearchParams({ [o.queryParam]: c })}`, file: beside(c) },
      )
    case 'none': {
      const out: StaticPage[] = [{ url: path, file: fileFor(path) }]
      for (const c of codes) {
        if (c === o.source) continue
        if (o.cookie && o.detect.includes('cookie'))
          out.push({ url: path, file: beside(c), headers: { cookie: `${o.cookie.name}=${c}` } })
        else if (o.detect.includes('header'))
          out.push({ url: path, file: beside(c), headers: { 'accept-language': c } })
      }
      return out
    }
  }
}
