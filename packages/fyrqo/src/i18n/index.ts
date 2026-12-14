/**
 * `fyrqo/i18n`: the runtime of compiled messages (RFC 0007). The compiler turns each text into
 * `m(id, source, slots, tags)` (children) or `t(id, source, slots)` (attributes, strings); there
 * are no keys to write. On the server the locale comes from the request (the render scope); in
 * the browser from a signal, so islands re-render their text when it changes.
 */
import { I18N_KEY, SWAP_KEY } from '#config/keys'
import { currentScope, Signal } from '#core'
import type { I18nCookie, I18nRouting } from '#spec'
import { type LinkOptions, localizeHref } from './link.ts'
import { parts, plain, pluralCategories, pluralCategory, type Tag } from './message.ts'

export type { Tag } from './message.ts'

/** A locale and its own name (`Español`), for language pickers. */
export interface LocaleInfo {
  code: string
  name: string
  dir: 'ltr' | 'rtl'
}

/** What the build defines in server and client bundles: the `i18n` options the runtime needs. */
export interface I18nConfig {
  source: string
  locales: LocaleInfo[]
  routing: I18nRouting
  domains: Record<string, string>
  queryParam: string
  detect: ('url' | 'cookie' | 'header')[]
  cookie: I18nCookie | false
  switch: 'swap' | 'reload'
  /** Path prefixes links never localize (the app's API folders). */
  unlocalized: string[]
}

/** A translation: a message, or a plural's forms. */
export type Entry = string | string[]

/** The request's locale, in the render scope (set by the server for each request). */
export interface I18nState {
  locale: string
  /** Message id → translation (`null`: the source). */
  catalog: readonly (Entry | null)[] | undefined
  /** `http:` or `https:`, for links to another locale's domain. */
  protocol: string
  /** The app's link rules (the server's options, so links don't depend on the bundle's define). */
  links?: LinkOptions
}

/** Key of the request's `I18nState` in the render scope. */
export { I18N_KEY }

declare const __FYRQO_I18N__: I18nConfig | undefined
// Read once (a `typeof` check would repeat the defined object): undefined outside a translated build.
const config: I18nConfig | undefined = (() => {
  try {
    return __FYRQO_I18N__
  } catch {
    return undefined
  }
})()
const codes = config?.locales.map((l) => l.code) ?? []
const source = config?.source ?? ''
const links = config && { ...config, codes }

/** Every locale with its own name, in config order. */
export const locales: readonly LocaleInfo[] = config?.locales ?? []

const server = (): I18nState | undefined =>
  currentScope()?.data.get(I18N_KEY) as I18nState | undefined
const browser = typeof document !== 'undefined'

/** Catalog chunks register here (`/_fyrqo/i18n/<locale>/…`): locale → id → translation. */
const loaded = globalThis as { __fyrqo_i18n?: Record<string, Record<number, Entry>> }

let active: Signal<string> | undefined
const current = (): Signal<string> => {
  if (!active) {
    const lang = document.documentElement.lang
    active = new Signal(codes.includes(lang) ? lang : source)
  }
  return active
}

/** The current locale: the request's on the server, a signal in the browser. */
export function locale(): string {
  return server()?.locale ?? (browser ? current().value : source)
}

function entry(id: number): Entry | null | undefined {
  const s = server()
  if (s) return s.catalog?.[id]
  if (!browser) return undefined
  // Read first: the text depends on the locale even before any catalog has loaded.
  const l = locale()
  return loaded.__fyrqo_i18n?.[l]?.[id]
}

/** A message as children, in the current locale (compiled; not written by hand). */
export function m(
  id: number,
  src: string,
  slots?: Record<string, unknown>,
  tags?: Tag[],
): unknown[] {
  const e = entry(id)
  return parts(typeof e === 'string' ? e : src, slots, tags)
}

/** A message as a string (attributes, string literals), in the current locale (compiled). */
export function t(id: number, src: string, slots?: Record<string, unknown>): string {
  return plain(m(id, src, slots))
}

/**
 * The form for `n`, with `#` replaced by it: `plural(count, { one: '# item', other: '# items' })`.
 * Extracted as one message; the compiler adds its `id` (and `lang`, for code in another language).
 */
export function plural(
  n: number,
  forms: { [category: string]: string | undefined; other: string },
  id?: number,
  lang?: string,
): string {
  const e = id === undefined ? undefined : entry(id)
  const own = Array.isArray(e) ? locale() : lang || source || 'en'
  const cat = pluralCategory(own, n)
  const msg = Array.isArray(e)
    ? (e[pluralCategories(own).indexOf(cat)] ?? (e[e.length - 1] as string))
    : (forms[cat] ?? forms.other)
  return plain(parts(msg, undefined, undefined, String(n)))
}

/** A choice by value (`select(gender, { female: 'She replied', other: 'They replied' })`); each text is a message. */
export function select(
  value: unknown,
  forms: { [key: string]: string | undefined; other: string },
): string {
  return forms[String(value)] ?? forms.other
}

/** A link in the current locale, or in `target` (`<a hreflang>`): compiled for `href` and `action`. */
export function l(href: unknown, target?: unknown): unknown {
  const s = server()
  const o = s?.links ?? links
  if (typeof href !== 'string' || !o) return href
  const cur = locale()
  const to = typeof target === 'string' && o.codes.includes(target) ? target : cur
  const protocol = s?.protocol ?? (browser ? location.protocol : 'https:')
  return localizeHref(o, href, to, cur, protocol)
}

/** What the client router (or the swap) calls around a page swap: catalogs first, then the locale. */
export interface SwapHooks {
  prepare: (next: Document) => Promise<unknown> | undefined
  apply: (next: Document) => void
}

if (browser && config) {
  const hooks: SwapHooks = {
    // The islands' catalog chunks of the next page load before anything changes on screen.
    prepare: (next) =>
      next.documentElement.lang === locale()
        ? undefined
        : Promise.all(
            [...next.querySelectorAll<HTMLElement>('fyrqo-island[data-l]')].map(
              (el) => import(el.dataset.l as string),
            ),
          ),
    // In the same frame as the swap: islands re-render their text in the new locale.
    apply: (next) => {
      const lang = next.documentElement.lang
      if (codes.includes(lang)) current().value = lang
    },
  }
  ;(globalThis as Record<symbol, unknown>)[SWAP_KEY] = hooks
}

/**
 * Switches to `code` without a reload: keeps the choice (cookie), fetches this page in the new
 * locale, then swaps it in, islands' text included, in one frame. Falls back to a page load.
 * The switch itself loads on first use.
 */
export async function setLocale(code: string): Promise<void> {
  if (!config || !links || !codes.includes(code) || code === locale()) return
  return (await import('./swap.ts')).switchLocale(config, links, code, locale())
}

export type {
  TranslationBatch,
  TranslationProvider,
  TranslationRequest,
  TranslationResult,
  TranslationStore,
} from './ai.ts'
