/** The `+loading` pages of an app, as its client router reads them: it carries no rules of patterns or languages. */

import { I18N_KEY, STATE_KEY } from '#config/keys'
import type { I18nState } from '#i18n'
import { folderRegex, type LoadingPage } from '#router/match'
import type { ResolvedI18n } from './config.ts'

/** `renderLoading` of the server's entry: every page as HTML, the deepest folder first. `data`: what its scope has. */
export type RenderLoading = (
  data?: Iterable<readonly [unknown, unknown]>,
) => { pattern: string; html: string }[]

interface Languages extends Pick<ResolvedI18n, 'source' | 'locales' | 'routing'> {
  /** By language: a message's id → its translation. */
  catalogs: Record<string, I18nState['catalog']>
  /** `i18n.content`: a message's key → its id. */
  texts?: Readonly<Record<string, number>> | undefined
  /** The pattern of every page. */
  patterns: readonly string[]
  /** By language: a page's pattern → the one with the names it has there (`i18n.translatePaths`). */
  pathTranslations: Record<string, Record<string, string>> | undefined
}

/**
 * The folder, and what it is called in these languages: the addresses of its pages tell. A language can call another
 * folder by one of these names. Then the name is not this one's there: it would show the wrong page. The source
 * language calls each folder by its own.
 */
function namesOf(folder: string, codes: readonly string[], i18n: Languages): string[] {
  const depth = folder.split('/').length
  const start = (path: string): string => path.split('/').slice(0, depth).join('/')
  const names = new Set([folder])
  const others = new Set<string>()
  for (const page of i18n.patterns) {
    const whose = start(page) === folder ? names : others
    for (const code of codes) whose.add(start(i18n.pathTranslations?.[code]?.[page] ?? page))
  }
  const own = codes.includes(i18n.source) ? folder : undefined
  return [...names].filter((name) => name === own || !others.has(name))
}

/** The source of the regex of what is inside a folder, whatever language its address is in. */
function insideOf(folder: string, i18n: Languages | undefined): string {
  if (!i18n) return folderRegex(folder).source
  // (Without the `^` that each starts with.)
  const inside = (names: string[]): string =>
    `(?:${names.map((name) => folderRegex(name).source.slice(1)).join('|')})`
  if (!i18n.routing.startsWith('prefix')) return `^${inside(namesOf(folder, i18n.locales, i18n))}`
  const prefix = (codes: readonly string[]): string => `/(?:${codes.join('|')})(?=/|$)`
  // Languages that call it the same share an expression.
  const byName = new Map<string, string[]>()
  for (const code of i18n.locales) {
    const names = namesOf(folder, [code], i18n)
    // (An expression of no name at all would be for every address.)
    if (names.length === 0) continue
    const own = inside(names)
    byName.set(own, [...(byName.get(own) ?? []), code])
  }
  const named = [...byName].map(([own, codes]) => prefix(codes) + own)
  return `^(?:${[...named, `(?!${prefix(i18n.locales)})${inside([folder])}`].join('|')})`
}

/** Every `+loading` page, with the paths it is for and what it says in each language of the app. */
export function loadingPages(render: RenderLoading, i18n: Languages | undefined): LoadingPage[] {
  const pages: LoadingPage[] = render().map(({ pattern, html }) => ({
    test: insideOf(pattern, i18n),
    html,
  }))
  for (const locale of i18n?.locales ?? []) {
    const state: I18nState = {
      locale,
      catalog: i18n?.catalogs[locale],
      find: (key) => i18n?.texts?.[key],
      protocol: 'https:',
    }
    // (`STATE_KEY` marks a render, also for a component that goes on after an `await`: its effects do not run.)
    const said = render([
      [I18N_KEY, state],
      [STATE_KEY, new Map()],
    ])
    for (const [at, { html }] of said.entries()) {
      const page = pages[at]
      if (page && page.html !== html) page.in = { ...page.in, [locale]: html }
    }
  }
  return pages
}
