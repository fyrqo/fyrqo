/**
 * Translation and reader preferences in the request handler (RFC 0007). The locale rules live in
 * `@fyrqo/i18n/resolve`, which the generated server entry passes in (`App.i18n`): apps without
 * `i18n` bundle none of it, and their pages are byte for byte what they were.
 */

import { readCookie } from '#config/http'
import { escapeMessage, unescapeMessage } from '#config/text'
import { localePage, routeSpelling } from '#i18n/resolve'
import type * as Spec from '#spec'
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
      country?: string | null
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
/** Key of the request's preference values in the render scope (read by `preference()`). */

/** The request's locale, as rendering needs it. */
export interface RequestLocale {
  locale: string
  /** The path without its locale prefix (what routes match). */
  path: string
  vary?: string[]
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
 * Alternate links for every locale and `x-default`, the canonical link (unless the page set
 * one), and `og:locale`. Absolute with `site` (or the request's origin), root-relative when
 * prerendering without `site`.
 */
export function seoTags(
  o: Spec.I18nOptions,
  page: { locale: string; path: string; search: string; origin: string | null; protocol: string },
  hasCanonical: boolean,
): string {
  const policy = localePage(
    o,
    routeSpelling(o, page.path, page.locale, true),
    page.origin ?? '',
    page.search,
    page.protocol,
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
