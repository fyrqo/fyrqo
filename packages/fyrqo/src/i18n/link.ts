/**
 * Links follow the current locale (RFC 0007 §5): a root-relative URL gets the locale's prefix,
 * domain or query parameter. The rules are in `@fyrqo/spec`'s locale vectors; the Rust runtime
 * (`fyrqo::i18n::localize`) applies the same ones.
 */
import { I18N_UNLOCALIZED } from '#config/defaults-i18n'
import { pathMatches } from '#config/paths'
import type { I18nPage, I18nRouting } from '#spec'

declare const __FYRQO_I18N_PAGES__: boolean

/** What link localization needs from the `i18n` options. */
export interface LinkOptions {
  source: string
  /** Every locale code. */
  codes: readonly string[]
  pages?: readonly I18nPage[]
  routing: I18nRouting
  domains: Record<string, string>
  queryParam: string
  /** Path prefixes never localized besides Fyrqo's own: the app's API folders. */
  unlocalized?: readonly string[] | undefined
}

// The same first-match policy drives links, request handling, language pickers and static output.
export function pagePolicy(o: Pick<LinkOptions, 'pages'>, path: string) {
  return o.pages?.find((p) => pathMatches(p.path, path, true))
}

const under = (path: string, p: string): boolean => path === p || path.startsWith(`${p}/`)

/**
 * Whether a path keeps its URL in every locale: Fyrqo's own, the app's API folders (`prefixes`), and files (a last
 * segment with an extension).
 */
export function unlocalized(path: string, prefixes: readonly string[] = []): boolean {
  for (const p of I18N_UNLOCALIZED) if (under(path, p)) return true
  for (const p of prefixes) if (under(path, p)) return true
  return path.slice(path.lastIndexOf('/')).includes('.')
}

/** The locale a path's first segment names (prefix routing) and the path without it. */
export function splitPrefix(o: LinkOptions, path: string): [string | undefined, string] {
  const end = path.indexOf('/', 1)
  const segment = path.slice(1, end < 0 ? undefined : end)
  return o.codes.includes(segment) ? [segment, end < 0 ? '/' : path.slice(end)] : [undefined, path]
}

/**
 * `href` in `target`, from a page in `current`. Only root-relative URLs change; external links,
 * API routes, files and URLs that already name a locale are left alone.
 */
export function localizeHref(
  o: LinkOptions,
  href: string,
  target: string,
  current: string,
  protocol: string,
): string {
  if (href[0] !== '/' || href[1] === '/' || href[1] === '\\') return href
  const cut = href.search(/[?#]/)
  const path = cut < 0 ? href : href.slice(0, cut)
  const rest = cut < 0 ? '' : href.slice(cut)
  if (unlocalized(path, o.unlocalized)) return href
  if (typeof __FYRQO_I18N_PAGES__ === 'undefined' || __FYRQO_I18N_PAGES__) {
    const only = pagePolicy(o, path)?.locales
    if (only && !only.includes(target))
      target = only.includes(o.source)
        ? o.source
        : (o.codes.find((c) => only.includes(c)) ?? o.source)
  }
  switch (o.routing) {
    case 'prefix':
    case 'prefix-except-source':
      if (splitPrefix(o, path)[0] || (o.routing !== 'prefix' && target === o.source)) return href
      return `/${target}${path === '/' ? '' : path}${rest}`
    case 'domain': {
      if (target === current) return href
      const host = Object.keys(o.domains).find((h) => o.domains[h] === target)
      return host ? `${protocol}//${host}${href}` : href
    }
    case 'query': {
      const h = rest.indexOf('#')
      const params = new URLSearchParams(h < 0 ? rest : rest.slice(0, h))
      params.set(o.queryParam, target)
      return `${path}?${params}${h < 0 ? '' : rest.slice(h)}`
    }
    default:
      return href
  }
}
