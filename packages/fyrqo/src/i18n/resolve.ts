/**
 * Locale resolution (RFC 0007 §5), specified once: `packages/fyrqo/spec/fixtures/i18n.json`
 * holds the test vectors both runtimes are checked against (`fyrqo::i18n::resolve` in Rust).
 *
 * A URL that names a locale always wins. Detection applies only to neutral URLs.
 * Crawlers (a known bot, or no `Accept-Language`) are never redirected by header.
 */
import { PRERENDER_HEADER } from '#config/defaults'
import { I18N_CRAWLERS, I18N_NEUTRAL_PATHS, I18N_REDIRECT_STATUS } from '#config/defaults-i18n'
import { isCookieName, mediaType, negotiate, readCookie, varyWith } from '#config/http'
import {
  fileFor,
  pathExpression,
  pathMatches,
  readable,
  slashHref,
  type TrailingSlash,
} from '#config/paths'
import { compilePattern } from '#router/match'
import type { I18nCookie, I18nOptions, I18nPage, I18nRouting } from '#spec'
import {
  type LinkOptions,
  pageAddress,
  pagePolicy,
  routeSpelling,
  splitPrefix,
  unlocalized,
} from './link.ts'

export type { LinkOptions } from './link.ts'
export { localizeHref, pagePolicy, routeSpelling, splitPrefix, unlocalized } from './link.ts'

/** What resolution needs from the `i18n` options. */
export interface ResolveOptions {
  source: string
  locales: readonly { code: string }[]
  routing: I18nRouting
  domains?: Record<string, string>
  queryParam: string
  /** Path prefixes links never localize (the app's API folders, found by the build). */
  unlocalized?: readonly string[]
  detect: readonly ('url' | 'cookie' | 'header' | 'country')[]
  aliases?: Record<string, string>
  countries?: Record<string, string>
  /** Under prefix-except-source, the unprefixed paths that do not explicitly name the source. */
  neutralPaths?: readonly string[]
  /** Allow successful country matches to be remembered on document visits. */
  persistCountry?: boolean
  scripts?: Record<string, string>
  crossScript?: boolean
  pages?: readonly I18nPage[]
  pathTranslations?: I18nOptions['pathTranslations']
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
  /** Trusted host metadata, never a raw request header. */
  country?: string | null
}

export interface LocaleResolution {
  locale: string
  /** The winning detector, or fallback when none matched. */
  matched: 'url' | 'cookie' | 'country' | 'header' | 'fallback'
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

const linkTables = /* @__PURE__ */ new WeakMap<ResolveOptions, LinkOptions>()

/** The options link localization reads, from the resolution options: made once, for every request asks for them. */
export function linkOptions(o: ResolveOptions): LinkOptions {
  let links = linkTables.get(o)
  if (!links) {
    links = {
      source: o.source,
      codes: o.locales.map((l) => l.code),
      routing: o.routing,
      domains: o.domains ?? {},
      queryParam: o.queryParam,
      unlocalized: o.unlocalized ?? [],
      neutral: neutralPages(o),
      ...(o.pages ? { pages: o.pages } : {}),
      ...(o.pathTranslations ? { pathTranslations: o.pathTranslations } : {}),
    }
    linkTables.set(o, links)
  }
  return links
}

type NeutralOptions = Pick<ResolveOptions, 'routing' | 'detect' | 'neutralPaths'>

/**
 * The unprefixed pages that open in the reader's language, as a regular expression's source. Their address does not
 * name the source language, which has them under its prefix too (`/en`).
 */
export function neutralPages(o: NeutralOptions): string | undefined {
  if (o.routing !== 'prefix-except-source' || o.detect.every((d) => d === 'url')) return undefined
  return (o.neutralPaths ?? I18N_NEUTRAL_PATHS).map(pageExpression).join('|') || undefined
}

/**
 * A page's path as a regular expression's source: as a link may write it (`/café`, `/caf%c3%a9`) and as a browser asks
 * for it (`/caf%C3%A9`).
 */
export function pageExpression(path: string): string {
  const read = readable(path)
  const asked = encodeURI(read)
  const spellings = [read, asked, asked.replace(/%../g, (code) => code.toLowerCase())]
  return [...new Set(spellings)].map((p) => pathExpression(p, true).source).join('|')
}

/**
 * Whether the page at `path` opens in the reader's language: in the source language it is under a prefix as well.
 * However a browser or another site escapes its address (`/users/%40me`).
 */
function sourcePrefixed(o: ResolveOptions, path: string): boolean {
  const { neutral } = linkOptions(o)
  return neutral !== undefined && new RegExp(neutral).test(readable(path))
}

/** A known crawler, or a client that sends no `Accept-Language` (crawlers don't). */
export function isCrawler(
  userAgent: string | null | undefined,
  acceptLanguage: string | null | undefined,
  crawlers: readonly string[] = I18N_CRAWLERS,
): boolean {
  return !acceptLanguage || namesCrawler(userAgent ?? '', crawlers)
}

/** Whether a user agent has one of `crawlers` (lowercase) in it. */
export function namesCrawler(userAgent: string, crawlers: readonly string[]): boolean {
  const ua = userAgent.toLowerCase()
  return crawlers.some((s) => ua.includes(s))
}

/** The build's portable language policy, free of message text and server config. */
export type LocaleManifest = Omit<I18nOptions, 'catalogs' | 'script' | 'head'> & {
  /** Included page patterns only. Endpoints are handled by the origin. */
  routes?: readonly string[]
}

export type MatchOptions = Pick<ResolveOptions, 'scripts' | 'aliases' | 'crossScript'>

/** Match one language range. */
export function matchRange(tag: string, codes: readonly string[], policy: MatchOptions) {
  const key = tag.toLowerCase()
  if (!/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/.test(key)) return
  const exact = codes.find((c) => c.toLowerCase() === key)
  if (exact) return exact
  const alias = policy.aliases?.[key]
  if (alias && codes.includes(alias)) return alias
  const base = key.split('-')[0]
  function script(code: string) {
    const [, part] = code.split('-')
    const hints = policy.scripts
    if (hints?.[code]) return hints[code]?.toLowerCase()
    if (part?.length === 4) return part
    if (hints && base) return (hints[base + '-' + part] ?? hints[base])?.toLowerCase()
    try {
      return new Intl.Locale(code).maximize().script?.toLowerCase()
    } catch {
      return
    }
  }
  const wanted = script(key)
  let sibling: string | undefined
  for (const code of codes) {
    const candidate = code.toLowerCase()
    if (candidate.split('-')[0] !== base) continue
    if (!policy.crossScript && wanted !== script(candidate)) continue
    if (candidate === base) return code
    sibling ??= code
  }
  return sibling
}

/** Published languages in configuration order, independent of link exclusions. */
export function publishedLocales<T extends { code: string }>(
  o: Pick<ResolveOptions, 'pages'> & { locales: readonly T[] },
  path: string,
) {
  const only = pagePolicy(o, path)?.locales
  return only ? o.locales.filter((l) => only.includes(l.code)) : o.locales
}

/**
 * Canonical URLs and language alternatives for a neutral page, shared by HTML, sitemaps and build tools. `slashes`: the
 * app's `trailingSlash`, so that each link is an address that answers without a redirect.
 */
export function localePage(
  o: LocaleManifest,
  path: string,
  origin = '',
  search = '',
  protocol = 'https:',
  slashes?: TrailingSlash,
) {
  const policy = pagePolicy(o, path)
  const query = new URLSearchParams(search)
  if (o.routing === 'query') query.delete(o.queryParam)
  const rest = query.size ? '?' + query : ''
  const base = (o.site ?? origin).replace(/\/$/, '')
  const languages = publishedLocales(o, path).map((l) => {
    const scheme = o.site?.startsWith('https:') ? 'https:' : protocol
    // A page, whatever its address ends in or `unlocalized` says of links to it.
    const local = slashHref(pageAddress(linkOptions(o), path, rest, l.code, '', scheme), slashes)
    return {
      code: l.code,
      og: l.og,
      hreflang: l.hreflang ?? l.code,
      href: /^https?:/.test(local) ? local : base + local,
    }
  })
  const fallback = languages.find((l) => l.code === o.source) ?? languages[0]
  return {
    languages,
    index: policy?.index !== false,
    alternates: policy?.alternates !== false,
    defaultHref: fallback?.href,
  }
}

/** The configured locale that best fits an `Accept-Language` header (`es-AR` → `es`), if any. */
export function bestFit(
  header: string,
  codes: readonly string[],
  policy: MatchOptions = {},
): string | undefined {
  const ranges = header
    .split(',')
    .map((part, i) => {
      const [tag = '', ...params] = part.trim().split(';')
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='))
      return { tag: tag.trim().toLowerCase(), q: q ? Number(q.slice(2)) : 1, i }
    })
    .filter((r) => r.tag && r.tag !== '*' && r.q > 0 && r.q <= 1)
    .sort((a, b) => b.q - a.q || a.i - b.i)
  for (const { tag } of ranges) {
    const match = matchRange(tag, codes, policy)
    if (match) return match
  }
  return undefined
}

export { readCookie }

/** Which unprefixed pages may be negotiated, before imposing the route's language list. */
export function neutralPath(o: ResolveOptions, path: string): boolean {
  if (unlocalized(path, o.unlocalized)) return false
  return (
    o.routing === 'prefix' ||
    (o.routing === 'prefix-except-source' &&
      (o.neutralPaths ?? I18N_NEUTRAL_PATHS).some((pattern) => pathMatches(pattern, path, true)))
  )
}

/** The request's locale and the path its routes are matched against. */
export function resolveLocale(o: ResolveOptions, req: LocaleRequest): LocaleResolution {
  const url = new URL(req.url)
  let path = url.pathname
  const prefixed = o.routing === 'prefix' || o.routing === 'prefix-except-source'
  let named: string | undefined
  if (prefixed) {
    const [code, raw] = splitPrefix(linkOptions(o), path)
    if (code) {
      const stripped = routeSpelling(o, raw, code, true)
      const only = pagePolicy(o, stripped)?.locales
      if (only && !only.includes(code))
        return { locale: code, matched: 'url', path: stripped, notFound: true }
      // The source's own prefix is not its URL: send it to the canonical one, but where that one opens in the
      // reader's language. Leading slashes collapse to one: `/en//evil.example` must not send anyone to
      // the protocol-relative `//evil.example`.
      if (
        o.routing === 'prefix-except-source' &&
        code === o.source &&
        !sourcePrefixed(o, stripped)
      ) {
        const to = `/${stripped.replace(/^[/\\]+/, '')}${url.search}`
        return { locale: code, matched: 'url', path: stripped, redirect: to, status: 308 }
      }
      return { locale: code, matched: 'url', path: stripped }
    }
    const first = path.split('/')[1] ?? ''
    if (
      LOCALE_LIKE.test(first) &&
      o.locales.some(
        ({ code }) => code.split('-')[0]?.toLowerCase() === first.split('-')[0]?.toLowerCase(),
      )
    )
      return { locale: o.source, matched: 'url', path, notFound: true }
    if (o.routing === 'prefix-except-source' && !neutralPath(o, path)) named = o.source
  } else if (o.routing === 'domain') {
    named = o.domains?.[url.host] ?? o.domains?.[url.hostname]
    if (named) path = routeSpelling(o, path, named, true)
  } else if (o.routing === 'query') {
    const q = url.searchParams.get(o.queryParam)
    if (q !== null && o.locales.some((l) => l.code === q)) named = q
  }
  const codes = publishedLocales(o, path).map((l) => l.code)
  if (named)
    return codes.includes(named)
      ? { locale: named, matched: 'url', path }
      : { locale: named, matched: 'url', path, notFound: true }

  const crawler = isCrawler(req.userAgent, req.acceptLanguage, o.crawlers)
  const vary: string[] = []
  let detected: string | undefined
  let matched: LocaleResolution['matched'] = 'fallback'
  for (const d of o.detect) {
    if (detected) break
    if (d === 'cookie' && o.cookie) {
      vary.push('Cookie')
      const c = readCookie(req.cookie, o.cookie.name)
      if (c && codes.includes(c)) detected = c
    } else if (d === 'header') {
      vary.push('Accept-Language')
      if (!crawler && req.acceptLanguage) detected = bestFit(req.acceptLanguage, codes, o)
    } else if (d === 'country') {
      // Shared caches have no request header to key a trusted platform value on.
      vary.splice(0, vary.length, '*')
      const code = o.countries?.[req.country?.toUpperCase() ?? '']
      if (code && codes.includes(code) && !isCrawler(req.userAgent, '*', o.crawlers))
        detected = code
    }
    if (detected) matched = d
  }
  if (vary.includes('*')) vary.splice(0, vary.length, '*')
  const locale = detected ?? (codes.includes(o.source) ? o.source : (codes[0] ?? o.source))
  const out: LocaleResolution = { locale, matched, path }
  if (vary.length > 0) out.vary = vary
  if (o.routing === 'prefix' || (o.routing === 'prefix-except-source' && locale !== o.source)) {
    out.redirect = `/${locale}${path === '/' ? '' : routeSpelling(o, path, locale)}${url.search}`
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

/**
 * The files a prerendered page is written to, one per locale (RFC 0007 §6): `/es/pricing.html`
 * (prefix), `<host>/pricing.html` (domain), or `pricing.es.html` next to the source's (query and
 * none, which the head script opens). Where `/` opens in the reader's language, the source's page is at `/en` too.
 */
export function staticPages(o: ResolveOptions, path: string): StaticPage[] {
  const codes = publishedLocales(o, path).map((l) => l.code)
  const prefixed = (code: string): string =>
    `/${code}${path === '/' ? '' : routeSpelling(o, path, code)}`
  const beside = (code: string): string => fileFor(path).replace(/\.html$/, `.${code}.html`)
  switch (o.routing) {
    case 'prefix':
      return codes.map((c) => ({ url: prefixed(c), file: fileFor(prefixed(c)) }))
    case 'prefix-except-source':
      return codes.flatMap((c) => {
        const own = { url: prefixed(c), file: fileFor(prefixed(c)) }
        if (c !== o.source) return [own]
        const page = { url: path, file: fileFor(path) }
        return sourcePrefixed(o, path) ? [page, own] : [page]
      })
    case 'domain':
      return Object.entries(o.domains ?? {})
        .filter(([, code]) => codes.includes(code))
        .map(([host, code]) => {
          const local = routeSpelling(o, path, code)
          return { url: `http://${host}${local}`, file: `${host}/${fileFor(local)}` }
        })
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

/** Languages without an address of their own: a page's files are beside the source's (`about.es.html`). */
export const besideSource = (o: Pick<ResolveOptions, 'routing'>): boolean =>
  o.routing === 'query' || o.routing === 'none'

/**
 * The page whose prerendered file is at `address` (`staticPages` the other way round): its route path, and the locale
 * when the address names one (`/es/precios`, `/acme.es/precios`, `/pricing.es`).
 */
export function pageAt(o: ResolveOptions, address: string): { path: string; locale?: string } {
  if (besideSource(o)) {
    const code = address.slice(address.lastIndexOf('.') + 1)
    if (code === o.source || !o.locales.some((l) => l.code === code)) return { path: address }
    const path = address.slice(0, -code.length - 1)
    return { path: path === '/index' ? '/' : path, locale: code }
  }
  const end = address.indexOf('/', 1)
  const first = address.slice(1, end < 0 ? undefined : end)
  const locale = o.routing === 'domain' ? o.domains?.[first] : first
  if (!locale || !o.locales.some((l) => l.code === locale)) return { path: address }
  return { path: routeSpelling(o, end < 0 ? '/' : address.slice(end), locale, true), locale }
}

function acceptsPage(request: Request): boolean {
  const accept = request.headers.get('accept')
  return (
    !accept ||
    accept === '*/*' ||
    accept === 'text/html' ||
    negotiate(accept, ['text/html', 'application/json']) === 0
  )
}

/** Resolve only negotiated page requests. Explicit localized links and unpublished paths stay distinct. */
function edgePage(manifest: LocaleManifest) {
  const rules = manifest.routes?.map((path) => compilePattern(path).regex)
  return (request: Request, country?: string): LocaleResolution | undefined => {
    if (
      (request.method !== 'GET' && request.method !== 'HEAD') ||
      !manifest.routing.startsWith('prefix')
    )
      return
    if (!acceptsPage(request)) return
    const result = resolveLocale(manifest, {
      url: request.url,
      cookie: request.headers.get('cookie'),
      acceptLanguage: request.headers.get('accept-language'),
      userAgent: request.headers.get('user-agent'),
      country: country ?? null,
    })
    if (
      unlocalized(result.path, manifest.unlocalized) ||
      (rules && !rules.some((re) => re.test(result.path)))
    )
      return
    return result
  }
}

function edgeResponse(result: LocaleResolution): Response | undefined {
  if (result.notFound) return new Response(null, { status: 404 })
  if (!result.redirect || !result.status) return
  const headers = new Headers({ location: result.redirect, 'cache-control': 'no-store' })
  if (result.vary?.length) headers.set('vary', result.vary.join(', '))
  return new Response(null, { status: result.status, headers })
}

/** Create a read-only edge redirect helper. An undefined result forwards the request to the static host. */
export function localeRedirect(manifest: LocaleManifest) {
  const page = edgePage(manifest)
  return (request: Request, country?: string): Response | undefined => {
    const result = page(request, country)
    return result && edgeResponse(result)
  }
}

function visit(request: Request, o: ResolveOptions): boolean {
  const h = request.headers
  const dest = h.get('sec-fetch-dest')
  return (
    request.method === 'GET' &&
    (!dest || dest === 'document') &&
    acceptsPage(request) &&
    !h.has(PRERENDER_HEADER) &&
    !isCrawler(h.get('user-agent'), '*', o.crawlers) &&
    !['purpose', 'sec-purpose', 'x-moz'].some((k) => /prefetch|prerender/i.test(h.get(k) ?? ''))
  )
}

/** Apply the preference only to the final page response, outside application and shared response caches. */
export function localeResponse(
  o: ResolveOptions,
  request: Request,
  result: LocaleResolution,
  response: Response,
  allowCookie: boolean,
): Response {
  if (
    !(o.neutralPaths || o.persistCountry) ||
    !result.vary?.length ||
    result.notFound ||
    unlocalized(result.path, o.unlocalized) ||
    response.status === 101
  )
    return response
  const headers = new Headers(response.headers)
  headers.set('cache-control', 'private, no-store')
  if (result.vary.includes('*')) headers.set('vary', '*')
  else {
    for (const name of result.vary) {
      const vary = varyWith(headers.get('vary'), name)
      if (vary) headers.set('vary', vary)
    }
  }
  const cookie = o.cookie
  const success = result.redirect
    ? result.status === response.status && headers.get('location') === result.redirect
    : response.status === 200 && mediaType(headers.get('content-type')) === 'text/html'
  if (
    success &&
    result.matched === 'country' &&
    o.persistCountry &&
    cookie &&
    allowCookie &&
    visit(request, o) &&
    cookie.maxAge > 0 &&
    Number.isSafeInteger(cookie.maxAge) &&
    isCookieName(cookie.name) &&
    /^[\w-]+$/.test(result.locale)
  ) {
    const saved = readCookie(request.headers.get('cookie'), cookie.name)
    if (
      !o.locales.some(({ code }) => code === saved) &&
      !headers.getSetCookie().some((line) => line.startsWith(cookie.name + '='))
    ) {
      const secure = request.url.startsWith('https:') ? '; Secure' : ''
      headers.append(
        'set-cookie',
        `${cookie.name}=${result.locale}; Path=/; Max-Age=${cookie.maxAge}; SameSite=Lax${secure}`,
      )
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/** Forward non-redirects to the host and apply locale policy after a successful page response. */
export function localeHandler(manifest: LocaleManifest) {
  const page = edgePage(manifest)
  return async (
    request: Request,
    next: (request: Request) => Response | Promise<Response>,
    host?: { country?: string | undefined; allowLocaleCookie?: boolean | undefined },
  ): Promise<Response> => {
    const result = page(request, host?.country)
    if (!result) return next(request)
    const response = edgeResponse(result) ?? (await next(request))
    return localeResponse(manifest, request, result, response, host?.allowLocaleCookie !== false)
  }
}
