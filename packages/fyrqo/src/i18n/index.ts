/**
 * `fyrqo/i18n`: the runtime of compiled messages (RFC 0007). The compiler turns each text into
 * `m(id, source, slots, tags)` (children) or `t(id, source, slots)` (attributes, strings); there
 * are no keys to write. On the server the locale comes from the request (the render scope); in
 * the browser from a signal, so islands re-render their text when it changes.
 */
import { I18N_KEY, SWAP_KEY } from '#config/keys'
import { escapeMessage } from '#config/text'
import { currentScope, Signal } from '#core'
import type { I18nCookie, I18nPage, I18nRouting } from '#spec'
import { type LinkOptions, localizeHref, pagePolicy, routeSpelling, splitPrefix } from './link.ts'
import { parts, plain, pluralCategories, pluralCategory, type Tag } from './message.ts'

export type { Tag } from './message.ts'
export { translate, translationStore } from './queue.ts'
/** A locale and its own name (`Español`), for language pickers. */
export interface LocaleInfo {
  code: string
  name: string
  dir: 'ltr' | 'rtl'
  script?: string
  formatLocale?: string
  pluralLocale?: string
}

/** What the build defines in server and client bundles: the `i18n` options the runtime needs. */
export interface I18nConfig {
  source: string
  locales: LocaleInfo[]
  pages?: I18nPage[]
  pathTranslations?: LinkOptions['pathTranslations']
  routing: I18nRouting
  domains: Record<string, string>
  queryParam: string
  /** Only where a page has one address for all its languages. */
  detect?: ('url' | 'cookie' | 'header' | 'country')[]
  cookie: I18nCookie | false
  switch: 'swap' | 'reload'
  /** Path prefixes links never localize (the app's API folders). */
  unlocalized: string[]
  /** The pages that open in the reader's language (`LinkOptions.neutral`). */
  neutral?: string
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

declare const __FYRQO_I18N_PATHS__: boolean
declare const __FYRQO_I18N_PAGES__: boolean
/** A page has one address for all its languages (`query` and `none` routing). */
declare const __FYRQO_I18N_ONE_ADDRESS__: boolean
declare const __FYRQO_I18N__: I18nConfig | undefined
// Read once (a `typeof` check would repeat the defined object): undefined outside a translated build.
const config: I18nConfig | undefined = (() => {
  try {
    return __FYRQO_I18N__
  } catch {
    return undefined
  }
})()

/** Every locale with its own name, in config order. */
export const locales: readonly LocaleInfo[] = config?.locales ?? []
const codes = locales.map((l) => l.code)
const source = config?.source ?? ''
const links = config && { ...config, codes }

const server = (): I18nState | undefined =>
  currentScope()?.data.get(I18N_KEY) as I18nState | undefined
const browser = typeof document !== 'undefined'

/** Catalog chunks register here (`/_fyrqo/i18n/<locale>/…`): locale → id → translation. */
const loaded = globalThis as { __fyrqo_i18n?: Record<string, Record<number, Entry>> }

let active: Signal<string> | undefined
const current = (): Signal<string> => {
  active ??= new Signal(
    codes.includes(document.documentElement.lang) ? document.documentElement.lang : source,
  )
  return active
}

/** The current locale: the request's on the server, a signal in the browser. */
export function locale(): string {
  return server()?.locale ?? (browser ? current().value : source)
}

function entry(id: number): Entry | null | undefined {
  const s = server()
  if (s) return s.catalog?.[id]
  // Read first: the text depends on the locale even before any catalog has loaded.
  const l = locale()
  return loaded.__fyrqo_i18n?.[l]?.[id]
}

/** Plain static data. The compiler supplies the compact id, never a request's translation. */
export interface DeferredMessage {
  readonly key: string
  readonly source: string
  readonly id?: number
}

/** A per-locale dictionary from `fyrqo i18n export --locale <code>` for offline indexing. */
export interface MessageCatalog {
  locale: string
  messages: Readonly<Record<string, Entry>>
}

/** Declare a literal in static data. Call `resolveMessage` while rendering or with an explicit catalog. */
export function message(text: string, context?: string): DeferredMessage {
  const source = escapeMessage(text)
  return { source, key: context ? `${context}\u0004${source}` : source }
}

/** Resolve in the current render scope, or independently against one exported catalog. */
export function resolveMessage(value: DeferredMessage, catalog?: MessageCatalog): string {
  if (!catalog && value.id !== undefined) return t(value.id, value.source)
  const text =
    catalog && Object.hasOwn(catalog.messages, value.key) ? catalog.messages[value.key] : undefined
  return plain(parts(typeof text === 'string' ? text : value.source))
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
 * The form for `n`, with `#` replaced by it: `plural(count, { one: '# item', other: '# items' })`. Extracted as one
 * message. The compiler writes the forms as message texts and adds the `id`, `lang` for code in another language and
 * `slots` for the other values in them. Forms without an `id` are plain text.
 */
export function plural(
  n: number,
  forms: { [category: string]: string | undefined; other: string },
  id?: number,
  lang?: string,
  slots?: Record<string, unknown>,
): string {
  const e = entry(id ?? -1)
  const code = Array.isArray(e) ? locale() : lang || source || 'en'
  const own = locales.find((l) => l.code === code)?.pluralLocale ?? code
  const cat = pluralCategory(own, n)
  const msg = Array.isArray(e)
    ? (e[pluralCategories(own).indexOf(cat)] ?? (e[e.length - 1] as string))
    : (forms[cat] ?? forms.other)
  return id === undefined
    ? msg.split('#').join(`${n}`)
    : plain(parts(msg, slots, undefined, `${n}`))
}

/** A choice by value (`select(gender, { female: 'She replied', other: 'They replied' })`); each text is a message. */
export function select(
  value: unknown,
  forms: { [key: string]: string | undefined; other: string },
): string {
  const key = String(value)
  return Object.hasOwn(forms, key) ? (forms[key] ?? forms.other) : forms.other
}

/** A link in the current locale, or in `target` (`<a hreflang>`): compiled for `href` and `action`. */
export function l(href: unknown, target?: unknown): unknown {
  const s = server()
  const o = s?.links ?? links
  if (typeof href !== 'string' || !o) return href
  const cur = locale()
  const named = o.codes.find((code) => code === target)
  const protocol = s?.protocol ?? (browser ? location.protocol : 'https:')
  return localizeHref(o, href, named ?? cur, cur, protocol, !!named)
}

/** What the client router (or the swap) calls around a page swap: catalogs first, then the locale. */
export interface SwapHooks {
  prepare: (next: Document, url: URL) => Promise<unknown> | undefined
  apply: (next: Document) => void
}

/**
 * The file of a prerendered page in the reader's language, if `next` is in another: where all languages share one
 * address, a host without a server answers with the file named after the page, and a page fetched ahead can be from
 * before a switch. As the head script chooses: the language `url` names, the saved one, then the one on screen.
 */
function readersFile(
  o: I18nConfig,
  next: Document,
  url: URL,
): [address: string, code: string] | undefined {
  const { lang, dataset } = next.documentElement
  const page = dataset.fyrqoPage
  if (!page) return
  const published = localesFor(page).map((l) => l.code)
  const saved =
    o.cookie && o.detect?.find((d) => d === 'cookie' || d === 'header') === 'cookie'
      ? `${o.cookie.name}=`
      : undefined
  const code = [
    o.routing === 'query' && url.searchParams.get(o.queryParam),
    saved &&
      document.cookie
        .split('; ')
        .find((c) => c.startsWith(saved))
        ?.slice(saved.length),
    locale(),
  ].find((c) => c && published.includes(c))
  if (!code || code === lang) return
  return [code === o.source ? page : `${page.replace(/\/$/, '') || '/index'}.${code}.html`, code]
}

if (browser && links) {
  const hooks: SwapHooks & { path: (pathname: string) => string } = {
    path: (path) => {
      if (!links.routing.startsWith('prefix')) return path
      const [code, bare] = splitPrefix(links, path)
      return (typeof __FYRQO_I18N_PATHS__ === 'undefined' || __FYRQO_I18N_PATHS__) && code
        ? routeSpelling(links, bare, code, true)
        : bare
    },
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
  if (typeof __FYRQO_I18N_ONE_ADDRESS__ === 'undefined' || __FYRQO_I18N_ONE_ADDRESS__) {
    const { prepare } = hooks
    hooks.prepare = (next, url) => {
      const file = readersFile(links, next, url)
      return file
        ? import('./files.ts').then((f) => f.openFile(next, ...file)).then(() => prepare(next, url))
        : prepare(next, url)
    }
  }
  ;(globalThis as Record<symbol, unknown>)[SWAP_KEY] = hooks
}

/**
 * Switches to `code` without a reload: keeps the choice (cookie), fetches this page in the new
 * locale, then swaps it in, islands' text included, in one frame. Falls back to a page load.
 * The switch itself loads on first use.
 */
export function setLocale(code: string): Promise<void> {
  return changeLocale(code, true)
}

/** Remember an explicit choice, including the current locale, without navigating. */
export function rememberLocale(code: string): void {
  if (codes.includes(code)) writePreference(code)
}

/** Clear the locale cookie so the next neutral request uses automatic detection. */
export function clearLocale(): void {
  writePreference('')
}

function writePreference(code: string) {
  const c = links?.cookie
  if (browser && c)
    // biome-ignore lint/suspicious/noDocumentCookie: functional preference read on the next request
    document.cookie = `${c.name}=${code};path=/;max-age=${code ? c.maxAge : -1};samesite=lax`
}

/** Navigate without persisting a choice. With URL-less routing the cookie selects the response. */
export function navigateLocale(code: string): Promise<void> {
  return changeLocale(code, false)
}

async function changeLocale(code: string, remember: boolean) {
  if (!browser || !links || !codes.includes(code)) return
  if (typeof __FYRQO_I18N_PAGES__ === 'undefined' || __FYRQO_I18N_PAGES__) {
    if (links.pages && !localesFor(location.pathname).some((l) => l.code === code)) return
  }
  if (remember) writePreference(code)
  if (code === locale()) return
  // Without a saved choice, only the address can say the language.
  const named = !remember || !links.cookie
  return (await import('./swap.ts')).switchLocale(links, code, locale(), named)
}

/** The locale-neutral pathname (id) and the same path with search and fragment for a link. */
export function localeRoute(href: string): { id: string; path: string } {
  const url = new URL(href, 'https://route.invalid')
  const o = server()?.links ?? links
  const [code, raw] = o?.routing.startsWith('prefix')
    ? splitPrefix(o, url.pathname)
    : [o?.domains?.[url.host] ?? o?.domains?.[url.hostname] ?? locale(), url.pathname]
  let name = raw
  if ((typeof __FYRQO_I18N_PATHS__ === 'undefined' || __FYRQO_I18N_PATHS__) && o && code)
    name = routeSpelling(o, raw, code, true)
  const path = '/' + name.replace(/^[/\\]+/, '')
  if (o?.routing === 'query' && url.searchParams.has(o.queryParam))
    url.searchParams.delete(o.queryParam)
  return { id: path.replace(/\/+$/, '') || '/', path: path + url.search + url.hash }
}

/** Languages published for this path, in configuration order. Accepts a localized URL too. */
export function localesFor(href: string): readonly LocaleInfo[] {
  const o = server()?.links ?? links
  const only = o?.pages && pagePolicy(o, localeRoute(href).id)?.locales
  return only ? locales.filter((l) => only.includes(l.code)) : locales
}

/** Locale to pass to Intl formatters with the current language's optional override. */
export function formatLocale(code = locale()): string {
  return locales.find((l) => l.code === code)?.formatLocale ?? code
}

export type {
  TranslationBatch,
  TranslationProvider,
  TranslationRequest,
  TranslationResult,
  TranslationStore,
} from './ai.ts'
