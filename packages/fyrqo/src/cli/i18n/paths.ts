import { unlocalized } from '#i18n/resolve'
import { byPrecedence } from '#router/match'
import { endpointPrefixes } from '#router/scan'
import { referencePages } from '../builtins.ts'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import type { Entry, Extraction, Routes } from './index.ts'
import { entryKey } from './po.ts'

export const validSegment = (slug: string): boolean => /^[\p{L}\p{M}\p{N}_~-]+$/u.test(slug)

/**
 * The addresses that are the same in every language: the folders that hold endpoints alone, wherever they are (`/api`,
 * `/v1`), the API's document and reference pages, and those the app names.
 */
export const unlocalizedPaths = (
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  routes: Parameters<typeof endpointPrefixes>[0],
): string[] => [...endpointPrefixes(routes), ...referencePages(config.api), ...i18n.unlocalized]

const keyOf = (msgid: string) => entryKey({ msgid, msgctxt: 'route' })

/** Append stable, contextual catalogue keys without disturbing compiled message indexes. */
export function addPathMessages(out: Extraction, paths: Routes) {
  const seen = new Set<string>()
  for (const [file, patterns] of paths)
    for (const path of patterns) {
      if (seen.has(path)) continue
      seen.add(path)
      for (const msgid of path.split('/')) {
        if (!msgid || msgid.startsWith('[')) continue
        const key = keyOf(msgid)
        const id = out.ids.get(key)
        const known = id === undefined ? undefined : out.messages[id]
        if (known) {
          if (known.routes && !known.routes.includes(path)) known.routes.push(path)
          continue
        }
        out.ids.set(key, out.messages.length)
        out.messages.push({
          key,
          msgid,
          context: 'route',
          notes: ['One URL segment. Keep names unique.'],
          references: [file + ':1'],
          routes: [path],
        })
      }
    }
}

/**
 * Validate once per build. Never let a translated label replace a URL delimiter, API or another route. The first
 * pattern that matches spells a path, in both directions, so they stand in the order the router tries them.
 */
export function translatedPatterns(
  i: ResolvedI18n,
  out: Extraction,
  catalogs: Record<string, (Entry | null)[]>,
  patterns: readonly string[],
  excluded: string[],
) {
  const byLocale: Record<string, Record<string, string>> = {}
  for (const locale of i.locales) {
    if (locale === i.source) continue
    const pairs: Record<string, string> = {}
    const occupied = new Set(patterns.map(shape))
    for (const route of [...patterns].sort(byPrecedence)) {
      if (unlocalized(example(route), excluded)) continue
      const result = route
        .split('/')
        .map((segment) => {
          if (!segment || segment.startsWith('[')) return segment
          const id = out.ids.get(keyOf(segment))
          const slug = id === undefined ? undefined : catalogs[locale]?.[id]
          if (!slug || slug === segment) return segment
          if (typeof slug !== 'string' || !validSegment(slug))
            throw new Error(
              `[fyrqo] i18n.translatePaths: invalid route segment for ${locale} ${route}.`,
            )
          return encodeURIComponent(slug)
        })
        .join('/')
      if (route === result) continue
      if (
        occupied.has(shape(result)) ||
        unlocalized(example(result), excluded) ||
        (i.routing.startsWith('prefix') && i.locales.includes(result.split('/')[1] ?? ''))
      )
        throw new Error(
          `[fyrqo] i18n.translatePaths: conflicting route ${result} for ${locale} ${route}.`,
        )
      occupied.add(shape(result))
      pairs[route] = result
    }
    if (Object.keys(pairs).length) byLocale[locale] = pairs
  }
  return Object.keys(byLocale).length ? byLocale : undefined
}

// An address of the pattern. The dots of `[...path]` are no file's.
const example = (path: string) => path.replace(/\[[^/]+\]/g, 'x')

// Parameter names are immaterial when looking for ambiguous URLs.
const shape = (path: string) => path.replace(/\[(?:\[|\.\.\.)?\w+\]?\]/g, '[]')
