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
  /** By language: a page's pattern → the one with the names it has there (`i18n.translatePaths`). */
  pathTranslations: Record<string, Record<string, string>> | undefined
}

/** The folder, and what it is called in a language: the addresses of its pages tell. */
function namesOf(folder: string, pages: Record<string, string> = {}): string[] {
  const depth = folder.split('/').length
  const names = Object.entries(pages)
    .filter(([pattern]) => `${pattern}/`.startsWith(`${folder}/`))
    .map(([, name]) => name.split('/').slice(0, depth).join('/'))
  return [...new Set([folder, ...names])]
}

/** The source of the regex of what is inside a folder, whatever language its address is in. */
function insideOf(folder: string, i18n: Languages | undefined): string {
  if (!i18n) return folderRegex(folder).source
  // (Without the `^` that each starts with.)
  const inside = (names: string[]): string =>
    `(?:${names.map((name) => folderRegex(name).source.slice(1)).join('|')})`
  const translated = i18n.pathTranslations ?? {}
  if (!i18n.routing.startsWith('prefix'))
    return `^${inside([...new Set(i18n.locales.flatMap((code) => namesOf(folder, translated[code])))])}`
  const prefix = (codes: readonly string[]): string => `/(?:${codes.join('|')})(?=/|$)`
  // Languages that call it the same share an expression.
  const byName = new Map<string, string[]>()
  for (const code of i18n.locales) {
    const own = inside(namesOf(folder, translated[code]))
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
    const state: I18nState = { locale, catalog: i18n?.catalogs[locale], protocol: 'https:' }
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
