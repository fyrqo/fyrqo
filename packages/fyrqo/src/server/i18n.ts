/**
 * Translation and reader preferences in the request handler (RFC 0007). The locale rules live in
 * `@fyrqo/i18n/resolve`, which the generated server entry passes in (`App.i18n`): apps without
 * `i18n` bundle none of it, and their pages are byte for byte what they were.
 */
import type * as Spec from '@fyrqo/spec'
import { escapeHtml } from './runtime.ts'

/** What `@fyrqo/i18n/resolve` gives the handler (passed in by the generated server entry). */
export interface I18nRuntime {
  resolveLocale(
    o: Spec.I18nOptions,
    req: {
      url: string
      cookie?: string | null
      acceptLanguage?: string | null
      userAgent?: string | null
    },
  ): {
    locale: string
    path: string
    redirect?: string
    status?: number
    notFound?: boolean
    vary?: string[]
  }
  linkOptions(o: Spec.I18nOptions): unknown
  localizeHref(o: never, href: string, target: string, current: string, protocol: string): string
  splitPrefix(o: never, path: string): [string | undefined, string]
}

/** Key of the request's locale state in the render scope (read by `fyrqo/i18n`). */
export const I18N_KEY = Symbol.for('fyrqo.i18n')
/** Key of the request's preference values in the render scope (read by `preference()`). */
export const PREFS_KEY = Symbol.for('fyrqo.prefs')

/** The request's locale, as rendering needs it. */
export interface RequestLocale {
  locale: string
  /** The path without its locale prefix (what routes match). */
  path: string
  vary?: string[]
}

/** `\x` escapes of a message with no slots, read as text (head strings). */
const unescapeMessage = (m: string): string => m.replace(/\\([\s\S])/g, '$1')
const escapeMessage = (t: string): string => t.replace(/[\\{<]/g, '\\$&')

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
 * Alternate links for every locale and `x-default`, the canonical link (unless the page set
 * one), and `og:locale`. Absolute with `site` (or the request's origin), root-relative when
 * prerendering without `site`.
 */
export function seoTags(
  o: Spec.I18nOptions,
  rt: I18nRuntime,
  page: { locale: string; path: string; search: string; origin: string | null; protocol: string },
  hasCanonical: boolean,
): string {
  const links = rt.linkOptions(o) as never
  const base = o.site?.replace(/\/$/, '') ?? page.origin ?? ''
  const params = new URLSearchParams(page.search)
  if (o.routing === 'query') params.delete(o.queryParam)
  const query = params.size > 0 ? `?${params}` : ''
  const href = (code: string): string => {
    const local = rt.localizeHref(links, page.path + query, code, page.locale, page.protocol)
    return /^https?:/.test(local) ? local : base + local
  }
  let h = ''
  for (const l of o.locales)
    h += `<link rel="alternate" hreflang="${escapeHtml(l.code)}" href="${escapeHtml(href(l.code))}">`
  h += `<link rel="alternate" hreflang="x-default" href="${escapeHtml(href(o.source))}">`
  if (!hasCanonical) h += `<link rel="canonical" href="${escapeHtml(href(page.locale))}">`
  const own = o.locales.find((l) => l.code === page.locale)
  if (own) h += `<meta property="og:locale" content="${escapeHtml(own.og)}">`
  for (const l of o.locales)
    if (l.code !== page.locale)
      h += `<meta property="og:locale:alternate" content="${escapeHtml(l.og)}">`
  return h
}

/** The values of declared preferences from their cookie (`name=value&…`), defaults for the rest. */
export function readPreferences(
  p: Spec.PreferencesOptions,
  cookieHeader: string | null,
): Record<string, string> {
  let raw = ''
  for (const part of (cookieHeader ?? '').split(';')) {
    const eq = part.indexOf('=')
    if (eq > 0 && part.slice(0, eq).trim() === p.cookie) raw = part.slice(eq + 1).trim()
  }
  let saved: URLSearchParams
  try {
    saved = new URLSearchParams(decodeURIComponent(raw))
  } catch {
    saved = new URLSearchParams()
  }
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
