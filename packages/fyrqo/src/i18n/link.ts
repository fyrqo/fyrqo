/**
 * Links follow the current locale (RFC 0007 §5): a root-relative URL gets the locale's prefix,
 * domain or query parameter. The rules are in `@fyrqo/spec`'s locale vectors; the Rust runtime
 * (`fyrqo::i18n::localize`) applies the same ones.
 */
import { I18N_UNLOCALIZED } from '#config/defaults-i18n'
import { escapedPath, pathMatches } from '#config/paths'
import { compilePattern } from '#router/match'
import type { I18nOptions, I18nPage, I18nRouting } from '#spec'

declare const __FYRQO_I18N_PATHS__: boolean
declare const __FYRQO_I18N_PAGES__: boolean

/** What link localization needs from the `i18n` options. */
export interface LinkOptions {
  source: string
  /** Every locale code. */
  codes: readonly string[]
  pages?: readonly I18nPage[]
  pathTranslations?: I18nOptions['pathTranslations']
  routing: I18nRouting
  domains: Record<string, string>
  queryParam: string
  /** Path prefixes never localized besides Fyrqo's own: the app's API folders. */
  unlocalized?: readonly string[] | undefined
  /**
   * The pages whose address without a prefix opens in the reader's language (`neutralPages()`): a regular expression.
   * A link that names the source language needs its prefix there.
   */
  neutral?: string | undefined
}

interface PathTable {
  forward: [RegExp, string][]
  reverse: [RegExp, string][]
}

const pathTables = /* @__PURE__ */ new WeakMap<Record<string, string>, PathTable>()

/** Retain encoded params, optional and rest segments, and the request's trailing slash. */
export function routeSpelling(
  o: Pick<LinkOptions, 'pathTranslations'>,
  path: string,
  code: string,
  reverse = false,
): string {
  const pairs = o.pathTranslations?.[code]
  if (!pairs || typeof pairs !== 'object') return path
  let table = pathTables.get(pairs)
  if (!table) {
    table = { forward: [], reverse: [] }
    for (const [from, to] of Object.entries(pairs)) {
      table.forward.push([compilePattern(from).regex, to])
      table.reverse.push([compilePattern(to).regex, from])
    }
    pathTables.set(pairs, table)
  }
  // The patterns are escaped, as the path of a request is. A link is often written with its letters.
  const asked = escapedPath(path)
  for (const [pattern, target] of reverse ? table.reverse : table.forward) {
    const match = pattern.exec(asked)
    if (!match) continue
    let index = 0
    const result = target.replace(/\/\[[^/]+?\]+(?=\/|$)/g, () => {
      const value = match[++index]
      return value === undefined ? '' : '/' + value
    })
    return path.endsWith('/') && !result.endsWith('/') ? result + '/' : result
  }
  return path
}

// The same first-match policy drives links, request handling, language pickers and static output.
export function pagePolicy(o: Pick<LinkOptions, 'pages'>, path: string) {
  return o.pages?.find((p) => pathMatches(p.path, path, true))
}

/**
 * Whether a path keeps its URL in every locale: Fyrqo's own, the app's API folders (`prefixes`), and files, whose last
 * segment ends in an extension: letters and digits after the last dot, not digits alone. `/releases/1.2` and
 * `/blog/node.js-tips` are pages.
 */
export function unlocalized(path: string, prefixes: readonly string[] = []): boolean {
  return (
    /\.\d*[a-z]\w*$/i.test(path) ||
    [...I18N_UNLOCALIZED, ...prefixes].some((p) => path === p || path.startsWith(`${p}/`))
  )
}

/** The locale a path's first segment names (prefix routing) and the path without it. */
export function splitPrefix(o: LinkOptions, path: string): [string | undefined, string] {
  const [, first = ''] = path.split('/')
  return o.codes.includes(first) ? [first, path.slice(first.length + 1) || '/'] : [undefined, path]
}

/**
 * `href` in `target`, from a page in `current`. Only root-relative URLs change; external links, API routes, files and
 * URLs that already name a locale are left alone. `named`: the link says its language itself (`hreflang`).
 */
export function localizeHref(
  o: LinkOptions,
  href: string,
  target: string,
  current: string,
  protocol: string,
  named?: boolean,
): string {
  const path = /^\/(?![/\\])[^?#]*/.exec(href)?.[0]
  return !path || unlocalized(path, o.unlocalized)
    ? href
    : pageAddress(o, path, href.slice(path.length), target, current, protocol, named)
}

/** `localizeHref` for the `path` of a page, whatever it ends in. `rest`: the query and fragment after it. */
export function pageAddress(
  o: LinkOptions,
  path: string,
  rest: string,
  target: string,
  current: string,
  protocol: string,
  named?: boolean,
): string {
  if (typeof __FYRQO_I18N_PAGES__ === 'undefined' || __FYRQO_I18N_PAGES__) {
    const only = pagePolicy(o, path)?.locales
    if (only && !only.includes(target))
      target = only.includes(o.source)
        ? o.source
        : (o.codes.find((c) => only.includes(c)) ?? o.source)
  }
  const local =
    typeof __FYRQO_I18N_PATHS__ === 'undefined' || __FYRQO_I18N_PATHS__
      ? routeSpelling(o, path, target)
      : path
  switch (o.routing) {
    case 'prefix':
    case 'prefix-except-source':
      if (
        splitPrefix(o, path)[0] ||
        (target === o.source &&
          o.routing !== 'prefix' &&
          !(named && o.neutral && RegExp(o.neutral).test(path)))
      )
        break
      return `/${target}${local === '/' ? '' : local}${rest}`
    case 'domain': {
      if (target === current) return local + rest
      const host = Object.keys(o.domains).find((h) => o.domains[h] === target)
      if (!host) break
      return `${protocol}//${host}${local}${rest}`
    }
    case 'query': {
      const [query = ''] = rest.split('#')
      const params = new URLSearchParams(query)
      params.set(o.queryParam, target)
      return `${path}?${params}${rest.slice(query.length)}`
    }
  }
  return path + rest
}
