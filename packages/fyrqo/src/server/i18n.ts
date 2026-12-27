/**
 * Translation and reader preferences in the request handler (RFC 0007). The locale rules live in
 * `@fyrqo/i18n/resolve`, which the generated server entry passes in (`App.i18n`): apps without
 * `i18n` bundle none of it, and their pages are byte for byte what they were.
 */

import { PRERENDER_HEADER } from '#config/defaults'
import { I18N_REPORTS } from '#config/defaults-i18n'
import { readCookie } from '#config/http'
import { oneLine } from '#config/log'
import {
  canonicalPath,
  type PageFile,
  readable,
  type TrailingSlash,
  trailingSlash,
} from '#config/paths'
import { escapeMessage, isLanguage, unescapeMessage } from '#config/text'
import type { I18nState } from '#i18n'
import {
  besideSource,
  type LinkOptions,
  type LocaleResolution,
  localePage,
  type localeResponse,
  type localizeHref,
  type pageAt,
  type resolveLocale,
  routeSpelling,
  type splitPrefix,
} from '#i18n/resolve'
import type * as Spec from '#spec'
import type { App, HookContext } from './app-types.ts'
import { field } from './platform.ts'
import { escapeHtml, inIsland } from './runtime.ts'

/** What `@fyrqo/i18n/resolve` gives the handler (passed in by the generated server entry). */
export interface I18nRuntime {
  resolveLocale: typeof resolveLocale
  localeResponse: typeof localeResponse
  pageAt: typeof pageAt
  linkOptions(o: Spec.I18nOptions): LinkOptions
  localizeHref: typeof localizeHref
  splitPrefix: typeof splitPrefix
  routeSpelling: typeof routeSpelling
}

/** The request's locale, as rendering needs it. */
export interface RequestLocale {
  locale: string
  /** The path without its locale prefix (what routes match). */
  path: string
  vary?: string[]
}

/** `I18nState` with the catalog as the build's options type it. */
type RequestState = Omit<I18nState, 'catalog'> & { catalog: readonly unknown[] | undefined }

/** Texts that were reported: each once, and no more than a reader of the log can use. */
const reported = new Set<string>()

/** How `resolveMessage` finds a text of `i18n.content`. In dev and prerendering it says what stays untranslated. */
function finder(
  app: App,
  texts: Record<string, number>,
  request: Request,
): (key: string) => number | undefined {
  const report = app.options?.dev || request.headers.get(PRERENDER_HEADER) === '1'
  return (key) => {
    const id = Object.hasOwn(texts, key) ? texts[key] : undefined
    const text = unescapeMessage(key.slice(key.indexOf('\u0004') + 1))
    if (!report || !isLanguage(text) || reported.has(key) || reported.size >= I18N_REPORTS)
      return id
    if (id !== undefined && !inIsland()) return id
    reported.add(key)
    const said = oneLine(text)
    console.warn(
      id === undefined
        ? `[fyrqo] i18n: "${said}" has no catalog entry and stays as it is. resolveMessage(message(value)) finds the texts of the documents that i18n.content names, with the context they have there.`
        : `[fyrqo] i18n: "${said}" is looked up in an island. The browser has no catalog of i18n.content: give the island the translated text as a prop.`,
    )
    return id
  }
}

/**
 * What `fyrqo/i18n` reads for a request, under `I18N_KEY` in its scope: from the first hook on, so that `locale()` is
 * `ctx.locale` in all code of the request. Without `i18n` it is the app's one language.
 */
export function localeState(
  app: App,
  ctx: Pick<HookContext, 'locale' | 'url' | 'request'>,
): RequestState {
  const { locale, url } = ctx
  const o = app.options?.i18n
  if (!o || !app.i18n) return { locale, catalog: undefined, protocol: url.protocol }
  return {
    locale,
    catalog: o.catalogs[locale],
    ...(o.texts ? { find: finder(app, o.texts, ctx.request) } : {}),
    protocol: url.protocol,
    links: app.i18n.linkOptions(o),
  }
}

/**
 * The request's locale. One that sends something is answered where it was sent, in the language of that address:
 * a redirect to another one would lose what it sends. Only an address that names no language (`prefix` routing
 * without its prefix) is answered in the reader's.
 */
export function requestLocale(
  { o, rt }: { o: Spec.I18nOptions; rt: I18nRuntime },
  request: Request,
  url: URL,
  platform: unknown,
): LocaleResolution {
  const country = o.countries
    ? (field(platform, 'country') ?? field(field(platform, 'cf'), 'country'))
    : null
  const found = rt.resolveLocale(o, {
    url: url.href,
    cookie: request.headers.get('cookie'),
    acceptLanguage: request.headers.get('accept-language'),
    userAgent: request.headers.get('user-agent'),
    country: typeof country === 'string' ? country : null,
  })
  if (!found.redirect || request.method === 'GET' || request.method === 'HEAD') return found
  const { redirect: _to, status: _status, ...here } = found
  return o.routing === 'prefix' ? here : { locale: o.source, matched: 'url', path: found.path }
}

/**
 * Where a redirect within the app leads: to the page in the request's locale. A hook that knows its page as `/login`
 * alone sends the reader of `/es/login` there again, at every request: where that is the page asked for, the redirect
 * stays as the hook wrote it (`ofHook`). Its query does not count, for it can hold the address asked for.
 */
export function redirectTo(
  { o, rt }: { o: Spec.I18nOptions; rt: I18nRuntime },
  location: string,
  { request, locale, url }: { request: Request; locale: string; url: URL },
  ofHook: boolean,
  slashes: TrailingSlash,
): string {
  const to = rt.localizeHref(rt.linkOptions(o), location, locale, locale, url.protocol)
  if (!ofHook || (request.method !== 'GET' && request.method !== 'HEAD')) return to
  const path = (address: string) => readable(canonicalPath(address.split(/[?#]/)[0] ?? '', slashes))
  return path(to) === path(url.pathname) ? location : to
}

/**
 * What a server needs to know of the prerendered page at `address` before it sends a file. Where an address names no
 * language, it is the request that says which one: the same rules as for a rendered page. `null`: the app answers, with
 * a redirect to the page in the reader's language or with a page the build did not write.
 */
export function pageFile(
  i18n: { o: Spec.I18nOptions; rt: I18nRuntime },
  request: Request,
  address: string,
  platform: unknown,
): PageFile | null {
  const { o, rt } = i18n
  const { path, locale } = rt.pageAt(o, address)
  const url = new URL(request.url)
  const beside = besideSource(o)
  // The address names the language, or its host does. `/about.html` names a file, and no other address stands for it.
  if (locale || o.routing === 'domain' || (!beside && url.pathname.endsWith('.html')))
    return { path }
  url.pathname = path
  const found = requestLocale(i18n, request, url, platform)
  // The app also keeps the language a country suggests in a cookie.
  const suggested = o.persistCountry && found.matched === 'country'
  if (found.redirect || (beside && found.notFound) || suggested) return null
  return {
    path,
    ...(found.locale === o.source ? {} : { locale: found.locale }),
    ...(found.vary ? { vary: found.vary, noStore: !!(o.neutralPaths || o.persistCountry) } : {}),
  }
}

/** A `head` string in the request's locale (by its text, as extracted). */
export function translateHead(o: Spec.I18nOptions, locale: string, text: string): string {
  const id = o.head?.[escapeMessage(text)]
  if (id === undefined) return text
  const entry = (o.catalogs[locale] as unknown[] | undefined)?.[id]
  return typeof entry === 'string' ? unescapeMessage(entry) : text
}

/** `lang` and `dir` of `<html>`. */
export function htmlLang(o: Spec.I18nOptions, locale: string): string {
  const l = o.locales.find((x) => x.code === locale)
  return `lang="${escapeHtml(locale)}"${l?.dir === 'rtl' ? ' dir="rtl"' : ' dir="ltr"'}`
}

/**
 * The attribute of `<html>` that says which page a prerendered file is, by the page's address. The languages of a page
 * can be files beside one another: the head script (`o.script`) and the client router read it to find the reader's.
 */
export function pageMark(path: string, mode: TrailingSlash): string {
  const slash = trailingSlash(path, mode)
  return ` data-fyrqo-page="${escapeHtml(slash && 'redirect' in slash ? slash.redirect : path)}"`
}

/**
 * Alternate links for every locale and `x-default`, the canonical link (unless the page set
 * one), and `og:locale`. Absolute with `site` (or the request's origin), root-relative when
 * prerendering without `site`.
 */
export function seoTags(
  o: Spec.I18nOptions,
  page: {
    locale: string
    path: string
    search: string
    origin: string | null
    protocol: string
    slashes: TrailingSlash
  },
  hasCanonical: boolean,
): string {
  const policy = localePage(
    o,
    routeSpelling(o, page.path, page.locale, true),
    page.origin ?? '',
    page.search,
    page.protocol,
    page.slashes,
  )
  const alternatives = policy.alternates ? policy.languages : []
  let h = policy.index ? '' : '<meta name="robots" content="noindex">'
  for (const l of alternatives)
    h += `<link rel="alternate" hreflang="${escapeHtml(l.hreflang)}" href="${escapeHtml(l.href)}">`
  if (policy.alternates && policy.defaultHref)
    h += `<link rel="alternate" hreflang="x-default" href="${escapeHtml(policy.defaultHref)}">`
  const own = policy.languages.find((l) => l.code === page.locale)
  if (own) {
    if (!hasCanonical) h += `<link rel="canonical" href="${escapeHtml(own.href)}">`
    h += `<meta property="og:locale" content="${escapeHtml(own.og)}">`
  }
  const seen = new Set([own?.og.toLowerCase()])
  for (const l of alternatives) {
    const key = l.og.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    h += `<meta property="og:locale:alternate" content="${escapeHtml(l.og)}">`
  }
  return h
}

/** The values of declared preferences from their cookie (`name=value&…`), defaults for the rest. */
export function readPreferences(
  p: Spec.PreferencesOptions,
  cookieHeader: string | null,
): Record<string, string> {
  const saved = new URLSearchParams(readCookie(cookieHeader, p.cookie) ?? '')
  const out: Record<string, string> = {}
  for (const d of p.declared ?? []) {
    const v = saved.get(d.name)
    out[d.name] = v !== null && d.values.includes(v) ? v : d.default
  }
  return out
}

/** The preference attributes of `<html>`, with their leading spaces. */
export function preferenceAttrs(
  p: Spec.PreferencesOptions,
  values: Record<string, string>,
): string {
  let out = ''
  for (const d of p.declared ?? [])
    out += ` ${d.attribute}="${escapeHtml(values[d.name] ?? d.default)}"`
  return out
}
