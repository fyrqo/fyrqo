/** What an app says in its languages, for the compiler to Duoryn (`compiler/duoryn/speech.ts`). */

import { localize } from '#compiler'
import { type Language, SPEECH_MODULE, type Speech } from '#compiler/duoryn'
import { LANG } from '#config/defaults'
import { unescapeMessage } from '#config/text'
import { pluralCategories, pluralCategory } from '#i18n/message'
import { linkOptions, localizeHref } from '#i18n/resolve'
import type { App } from '#server'
import { translateHead } from '#server/i18n'
import type { I18nOptions } from '#spec'
import type { ResolvedConfig } from './config.ts'
import { extract, languageInfos, localizeOptions } from './i18n/index.ts'

/** Numbers behind a thousand have a form of their own only by their last three digits, and as millions. */
const NUMBERS = [
  ...Array.from({ length: 1000 }, (_, n) => n),
  ...Array.from({ length: 1000 }, (_, n) => 1000 + n),
  1_000_000,
]

const plurals = (language: string): ReturnType<Speech['plurals']> => {
  const categories = pluralCategories(language)
  const places = NUMBERS.map((n) => categories.indexOf(pluralCategory(language, n)))
  return { categories, digits: [...places, categories.length - 1].join('') }
}

/** A translation as the catalogs have it. */
const entryOf = (entry: unknown): string | string[] | undefined =>
  typeof entry === 'string' ? entry : Array.isArray(entry) ? entry.map(String) : undefined

/** Finds the texts of a file as the build of the browser does, and the deferred ones with their numbers. */
function localizer(
  config: ResolvedConfig,
  i18n: NonNullable<ResolvedConfig['i18n']>,
): Pick<Speech, 'localized' | 'messages'> {
  const extraction = extract(config, i18n)
  const options = localizeOptions(config, i18n, extraction)
  const messages = new Map(
    [...extraction.lookedUp].flatMap((key) => {
      const id = extraction.ids.get(key)
      const text = extraction.messages[id ?? -1]?.msgid
      return id === undefined || text === undefined ? [] : [[id, text] as const]
    }),
  )
  return {
    messages,
    localized: (file, text) => {
      const own = options(file)
      return own
        ? localize(text, file, { ...own, native: true, runtime: SPEECH_MODULE }).code
        : text
    },
  }
}

/** The languages of the app, whose built options are `o`. */
export function speechOf(
  config: ResolvedConfig,
  o: I18nOptions | undefined,
  manifest: Partial<App['manifest']> = {},
): Speech {
  const { i18n } = config
  if (!i18n || !o) {
    const lang = config.app?.lang ?? LANG
    return {
      languages: [{ code: lang, name: lang, dir: 'ltr' }],
      source: lang,
      translated: false,
      entry: () => undefined,
      messages: new Map(),
      texts: {},
      heads: new Map(),
      chunk: () => undefined,
      link: (href) => href,
      plurals,
    }
  }
  const links = linkOptions(o)
  const languages: readonly Language[] = languageInfos(i18n)
  const islands = Object.entries(manifest.islands ?? {})
  return {
    ...localizer(config, i18n),
    languages,
    source: o.source,
    translated: true,
    entry: (language, id) => entryOf(o.catalogs[language]?.[id]),
    heads: new Map(
      Object.keys(o.head ?? {}).map((key) => {
        const text = unescapeMessage(key)
        return [text, languages.map(({ code }) => translateHead(o, code, text))] as const
      }),
    ),
    chunk: (url, language) => {
      const id = islands.find(([, file]) => file === url)?.[0]
      return id === undefined ? undefined : manifest.i18n?.[id]?.[language]
    },
    texts: o.texts ?? {},
    behindProxy: o.routing === 'domain' && Boolean(config.server.trustProxy),
    link: (href, to, language, secure) => {
      const named = links.codes.find((code) => code === to)
      return localizeHref(
        links,
        href,
        named ?? language,
        language,
        secure ? 'https:' : 'http:',
        !!named,
      )
    },
    plurals,
  }
}
