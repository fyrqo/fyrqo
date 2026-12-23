/**
 * Translation in the build (RFC 0007): extracts every message from the app's code, keeps the
 * catalogs in step with it, and compiles them into what both runtimes read: one array per
 * locale (message id → translation), and one small chunk per island and locale for the browser.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import {
  type ComponentAttributes,
  type ExtractedMessage,
  type LocalizeOptions,
  localize,
} from '#compiler'
import { I18N_CHUNK_PREFIX } from '#config/defaults-assets'
import { pathExpression, pathMatches } from '#config/paths'
import { scriptJson } from '#config/text'
import { besideSource, matchRange, neutralPages } from '#i18n/resolve'
import { type ScanResult, scanRoutes } from '#router/scan'
import type { I18nOptions } from '#spec'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import { importClosure } from '../fresh.ts'
import { warnOnce } from '../warn-once.ts'
import { catalogFile, catalogHeader, catalogText, readCatalog } from './catalog.ts'
import { componentAttributes, contentMessages, pathMatcher, sourceLanguage } from './content.ts'
import { localeInfo, scriptHints } from './locale-info.ts'
import { addPathMessages } from './paths.ts'
import { pluralRule } from './plural.ts'
import { entryKey, mergeCatalog, type PoEntry, type PoFile, type SourceMessage } from './po.ts'

export type Entry = string | string[]

/** A message of the app: every place it is used, merged. */
export interface AppMessage extends SourceMessage {
  /** The language it is written in (`sourceByPath`), when not the source. */
  lang?: string
  head?: boolean
  /** Only set when every source is restricted to specific published routes. */
  locales?: string[]
  /** Content with an explicit page scope takes precedence over module reachability. */
  routes?: string[]
}

/** What a build knows about the app's messages. */
export interface Extraction {
  messages: AppMessage[]
  /** Project file → union of its pages' locales. Unknown and unrestricted files are omitted. */
  islandLocales?: ReadonlyMap<string, ReadonlySet<string>>
  /** Message key → id (its index in `messages`). */
  ids: Map<string, number>
  attributes: ComponentAttributes
  deferred: Map<string, Map<string, string>>
  /** Texts that look translated and are not, by `file:line`. */
  warnings: { reference: string; text: string }[]
}

/** Whether a file is the app's own code, not a test or a declaration. */
const isSource = (config: ResolvedConfig, file: string): boolean =>
  !relative(config.srcDir, file).startsWith('..') &&
  !file.includes('/node_modules/') &&
  !/\.(test|spec|d)\.[cm]?[jt]sx?$/.test(file)

/** Absolute file → its globbed options, for the compiler. */
export function localizeOptions(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  extraction?: Extraction,
  attributes = extraction?.attributes ?? componentAttributes(config.root, i18n.manifests),
): (file: string) => LocalizeOptions | undefined {
  const imports = new Map<string, Map<string, string> | undefined>()
  const scripts = i18n.scripts.map(pathMatcher)
  const language = sourceLanguage(i18n)
  return (file) => {
    if (!isSource(config, file)) return undefined
    const rel = relative(config.root, file).split('\\').join('/')
    const declared = scripts.some((test) => test(rel))
    if (!declared && !/\.[jt]sx$/.test(file)) return undefined
    const lang = language(rel)
    return {
      ...(extraction ? { id: (key: string) => extraction.ids.get(key) } : {}),
      ...(extraction?.deferred.size
        ? {
            imported(from: string, name: string) {
              const dir = dirname(file)
              const key = `${dir}\0${from}`
              if (!imports.has(key)) {
                try {
                  imports.set(key, extraction.deferred.get(Bun.resolveSync(from, dir)))
                } catch {
                  imports.set(key, undefined)
                }
              }
              return imports.get(key)?.get(name)
            },
          }
        : {}),
      attributes: i18n.attributes,
      componentAttributes: attributes,
      ...(i18n.routing === 'query' ? { queryParam: i18n.queryParam } : {}),
      scripts: declared,
      ...(lang && lang !== i18n.source ? { lang } : {}),
    }
  }
}

/** The app's view files and candidate scripts, sorted: extraction reads them in this order. */
export function sourceFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p)
      } else if (e.isFile() && /\.[cm]?[jt]sx?$/.test(e.name)) out.push(p)
    }
  }
  if (existsSync(dir)) walk(dir)
  return out.sort()
}

export type Routes = Map<string, string[]>

/** File → routed pages that reach it, including shared layouts and lazy imports. */
export async function pages(
  config: ResolvedConfig,
  filter?: string,
  scanned?: ScanResult,
): Promise<Routes> {
  const result: Routes = new Map()
  if (!existsSync(config.routesDir) && !filter) return result
  const { routes } =
    scanned ??
    (await scanRoutes(config.routesDir, {
      routes: config.backend.routes,
      apiBase: config.api.base,
    }))
  const match = filter && pathMatcher(filter)
  const files = new Map<string, string[]>()
  for (const route of routes) {
    if (!route.page || (match && route.id !== filter && !match(route.pattern))) continue
    for (const entry of [
      route.page,
      ...route.layouts,
      route.loading,
      route.notFound?.file,
      route.error?.file,
    ]) {
      if (!entry) continue
      const closure = files.get(entry) ?? importClosure(entry, config.root)
      files.set(entry, closure)
      for (const file of closure) {
        const path = relative(config.root, file).split('\\').join('/')
        const ids = result.get(path) ?? []
        if (!ids.includes(route.pattern)) ids.push(route.pattern)
        result.set(path, ids)
      }
    }
  }
  if (match && !result.size) throw new Error(`[fyrqo] No page matches --route ${filter}`)
  return result
}

export const fileOf = (ref: string): string => ref.replace(/:\d+$/, '')

/** Scope extraction to the selected app and apply the same publication rules as the runtime. */
export async function extractProject(
  config: ResolvedConfig,
  i: ResolvedI18n,
  known?: Routes,
  scanned?: ScanResult,
): Promise<Extraction> {
  const extraction = await scoped(config, i, known, scanned)
  for (const { reference, text } of extraction.warnings)
    warnOnce(config.root, `i18n: ${reference}: ${text}`)
  return extraction
}

async function scoped(
  config: ResolvedConfig,
  i: ResolvedI18n,
  known?: Routes,
  scanned?: ScanResult,
) {
  const rules = Object.entries(i.pages)
  const filtered =
    config.service !== undefined &&
    !!(config.backend.routes?.include || config.backend.routes?.exclude)
  if (!i.translatePaths && !filtered && !rules.length && !i.content.length)
    return extract(config, i)
  const paths = known ?? (await pages(config, undefined, scanned))
  const result = extract(config, i, filtered ? paths : undefined)
  if (i.translatePaths) addPathMessages(result, paths)
  if (!rules.length && !i.content.length) return result
  const scope = publicationScope(i, paths)
  if (rules.length) {
    const limits = new Map<string, ReadonlySet<string>>()
    for (const [file, routes] of paths) {
      const allowed = scope.codes(routes)
      if (allowed.size < i.locales.length) limits.set(file, allowed)
    }
    if (limits.size) result.islandLocales = limits
  }
  for (const m of result.messages) {
    const routes = scope.routes(m)
    if (m.routes) m.routes = routes
    if (routes.length || m.routes) scope.limit(m, routes)
  }
  return result
}

/** Resolve a shared module or an explicitly scoped document against the same set of pages. */
function publicationScope(i: ResolvedI18n, paths: Routes) {
  const rules = Object.entries(i.pages)
  const targets = new Map<string, string[]>()
  for (const routes of paths.values())
    for (const route of routes) {
      if (targets.has(route)) continue
      const policy = rules.find(([key]) => pathMatches(key, route, true))?.[1]
      targets.set(route, policy?.locales ?? i.locales)
    }
  const patterns = [...targets.keys()]
  const codes = (routes: string[]) => new Set(routes.flatMap((p) => targets.get(p) ?? []))
  return {
    codes,
    routes(m: AppMessage) {
      const selected = m.routes
      return selected
        ? patterns.filter((p) => selected.some((key) => pathMatches(key, p, true)))
        : m.references.flatMap((r) => paths.get(fileOf(r)) ?? [])
    },
    limit(m: AppMessage, routes: string[]) {
      const allowed = codes(routes)
      if (allowed.size < i.locales.length) m.locales = [...allowed]
    },
  }
}

/** Select messages for a route without removing other references from a shared catalog entry. */
export function forRoutes(i: ResolvedI18n, messages: AppMessage[], paths: Routes, report: boolean) {
  const scope = publicationScope(i, paths)
  const selected: AppMessage[] = []
  for (const m of messages) {
    const routes = scope.routes(m)
    if (!routes.length) continue
    const copy = { ...m, routes }
    if (report && !m.routes) copy.references = m.references.filter((r) => paths.has(fileOf(r)))
    scope.limit(copy, routes)
    selected.push(copy)
  }
  return selected
}

/** Every message of the app, merged by key, in the order of their first reference. */
export function extract(config: ResolvedConfig, i18n: ResolvedI18n, only?: Routes): Extraction {
  const attributes = componentAttributes(config.root, i18n.manifests)
  const options = localizeOptions(config, i18n, undefined, attributes)
  const byKey = new Map<string, AppMessage>()
  const deferred = new Map<string, Map<string, string>>()
  function add(ref: string, m: ExtractedMessage, routes?: readonly string[]): void {
    const at = `${ref}:${m.line}`
    const known = byKey.get(m.key)
    if (known) {
      if (!known.references.includes(at)) known.references.push(at)
      for (const n of m.notes) if (!known.notes.includes(n)) known.notes.push(n)
      if (m.head) known.head = true
      if (!routes) delete known.routes
      else if (known.routes) known.routes = [...new Set([...known.routes, ...routes])]
      return
    }
    byKey.set(m.key, {
      key: m.key,
      msgid: m.msgid,
      ...(m.plural !== undefined ? { plural: m.plural } : {}),
      ...(m.context !== undefined ? { context: m.context } : {}),
      notes: [...m.notes],
      references: [at],
      ...(routes ? { routes: [...routes] } : {}),
      ...(m.lang ? { lang: m.lang } : {}),
      ...(m.head ? { head: true } : {}),
    })
  }
  const warnings: Extraction['warnings'] = []
  for (const file of sourceFiles(config.srcDir)) {
    const ref = relative(config.root, file).split('\\').join('/')
    if (!isSource(config, file) || (only && !only.has(ref))) continue
    const o = options(file)
    const source = readFileSync(file, 'utf8')
    if (!o) {
      const line = unreadText(source, ref)
      if (line) warnings.push({ reference: `${ref}:${line}`, text: UNREAD })
      continue
    }
    const found = localize(source, ref, o)
    if (found.deferred) deferred.set(file, found.deferred)
    for (const message of found.messages) add(ref, message)
    for (const w of found.warnings ?? [])
      warnings.push({ reference: `${ref}:${w.line}`, text: w.text })
  }
  for (const { file, message, routes } of contentMessages(config, i18n)) add(file, message, routes)
  const messages = [...byKey.values()]
  const ids = new Map(messages.map((m, i) => [m.key, i]))
  return { messages, attributes, deferred, ids, warnings }
}

const UNREAD =
  'the texts of this file are not translated. They are found in .tsx files and in those that `i18n.scripts` names: add this file there, or mark it with /* @i18n-ignore-file */.'

/** The line of the first marked text of a module that is not searched for texts. */
function unreadText(source: string, ref: string): number | undefined {
  if (!/fyrqo\/i18n|@i18n\b/.test(source)) return undefined
  try {
    return localize(source, ref).messages.find((m) => !m.head)?.line
  } catch {
    // What is wrong in it is said when it is searched, or by the bundler.
    return undefined
  }
}

export { catalogFile, readCatalog } from './catalog.ts'
export { localeInfo, localeWarnings } from './locale-info.ts'

/** The locales whose catalogs hold `m`: every locale but the one it is written in. */
/** Whether this locale ever publishes a page needing this translation. */
export const needs = (i18n: ResolvedI18n, m: AppMessage, locale: string): boolean =>
  locale !== (m.lang ?? i18n.source) && (!m.locales || m.locales.includes(locale))

/**
 * Brings every catalog in step with the code; writes the files that changed. In a folder that services share, a
 * build only adds what is missing: the rest is the other services', whose dev servers would write it back again.
 */
export function syncCatalogs(
  i18n: ResolvedI18n,
  messages: AppMessage[],
  write = true,
  scope?: { locale: string | undefined; partial: boolean },
): { locale: string; file: PoFile; changed: boolean }[] {
  const out: { locale: string; file: PoFile; changed: boolean }[] = []
  for (const locale of i18n.locales) {
    if (scope?.locale && scope.locale !== locale) continue
    const own = messages.filter((m) => needs(i18n, m, locale))
    const partial = scope?.partial || i18n.shared
    if (!own.length && partial) continue
    const path = catalogFile(i18n, locale)
    if (own.length === 0 && !existsSync(path)) continue
    const old = readCatalog(i18n, locale)
    const merged = mergeCatalog(
      old,
      own,
      pluralRule(i18n.metadata[locale]?.pluralLocale ?? locale).categories.length,
      i18n.fuzzyMatch,
      partial,
    )
    merged.header = catalogHeader(locale, old.header, i18n.metadata[locale]?.pluralLocale)
    const text = catalogText(i18n, merged)
    const known = new Set(old.entries.flatMap((e) => (e.obsolete ? [] : [entryKey(e)])))
    const changed =
      i18n.shared && !scope
        ? own.some((m) => !known.has(m.key))
        : !existsSync(path) || readFileSync(path, 'utf8') !== text
    if (write && changed) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    }
    out.push({ locale, file: merged, changed })
  }
  return out
}

/** What is no text in a message: an escaped character, a slot (its name in group 1), a tag (group 2). */
export const TOKEN = /\\[\s\S]|\{([\w$]+)\}|<(\/?\d+\/?)>/g

/** Stress layout in dev while keeping placeholders, markup and protected words byte-for-byte. */
function pseudo(text: string, i: ResolvedI18n): string {
  const protectedWords = [...(i.protect?.(text) ?? [])].filter(Boolean)
  const parts = protectedWords.length
    ? new RegExp(
        `${TOKEN.source}|${protectedWords.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}`,
        'g',
      )
    : TOKEN
  const accents = 'áéíóúÁÉÍÓÚ'
  const change = (s: string) =>
    s.replace(/[aeiouAEIOU]/g, (c) => accents['aeiouAEIOU'.indexOf(c)] ?? c)
  let cursor = 0
  let out = ''
  for (const token of text.matchAll(parts)) {
    out += change(text.slice(cursor, token.index)) + token[0]
    cursor = token.index + token[0].length
  }
  return `［${out}${change(text.slice(cursor))}${'~'.repeat(Math.ceil(text.length * 0.3))}］`
}

/** Slots and tags of a message, sorted: a translation must have the same. */
function shape(message: string): string | undefined {
  const out: string[] = []
  const stack: string[] = []
  for (const m of message.matchAll(TOKEN)) {
    const tag = m[2]
    if (m[1]) out.push(`{${m[1]}}`)
    if (!tag) continue
    out.push(`<${tag}>`)
    if (tag.startsWith('/')) {
      if (stack.pop() !== tag.slice(1)) return undefined
    } else if (!tag.endsWith('/')) stack.push(tag)
  }
  if (stack.length) return undefined
  return out.sort().join(' ')
}

/** Why a translation can't be used (a slot or tag lost or added), or nothing. */
export function brokenTranslation(
  m: AppMessage,
  entry: PoEntry,
  protect?: ResolvedI18n['protect'],
): string | undefined {
  // A value can stand in one form of a plural only: each form of a translation is like one of the source's.
  const wanted = [m.msgid, m.plural ?? m.msgid].map(shape)
  const tokens = (text: string) => protect && JSON.stringify([...protect(text)].sort())
  const original = tokens(m.msgid)
  const plural = m.plural && tokens(m.plural)
  for (const s of entry.msgstr) {
    if (s && !wanted.some((w) => w !== undefined && w === shape(s)))
      return `placeholders or tags differ from the source ("${s}")`
    if (s && protect) {
      const found = tokens(s)
      if (found !== original && found !== plural) return 'protected tokens differ from the source'
    }
  }
  if ((m.plural !== undefined) !== (entry.msgid_plural !== undefined)) return 'plural shape differs'
  return undefined
}

export interface CompileReport {
  /** `file:line message: problem`, for messages the build fell back for. */
  problems: string[]
  /** Untranslated messages per locale (`missing: 'error'` fails on these). */
  missing: Record<string, number>
}

/** The parent language of a regional variant (`es-MX` → `es`), when it is a locale too. */
function parentOf(i18n: ResolvedI18n, locale: string): string | undefined {
  const lang = new Intl.Locale(locale).language
  if (lang === locale || !i18n.locales.includes(lang)) return undefined
  const script = (tag: string) =>
    i18n.metadata[tag]?.script ?? new Intl.Locale(tag).maximize().script
  return i18n.crossScript || script(lang) === script(locale) ? lang : undefined
}

/**
 * Compiles the catalogs: locale → message id → translation, or `null` to render the source.
 * Applies `missing`, `fuzzy`, `ship` and `fallback`; a broken translation falls back.
 */
export function compileCatalogs(
  i18n: ResolvedI18n,
  messages: AppMessage[],
  files: Map<string, PoFile>,
  dev: boolean,
  /** Optional deployment report. Builds do not retain a second matrix. */
  origin?: Map<string, (string | null)[]>,
): { catalogs: Record<string, (Entry | null)[]>; report: CompileReport } {
  const report: CompileReport = { problems: [], missing: {} }
  const own = new Map<string, (Entry | null | undefined)[]>()
  const categories = (code: string) =>
    pluralRule(i18n.metadata[code]?.pluralLocale ?? code).categories
  // A locale's own translations (`undefined`: none usable).
  for (const locale of i18n.locales) {
    const entries = new Map((files.get(locale)?.entries ?? []).map((e) => [entryKey(e), e]))
    const nforms = categories(locale).length
    own.set(
      locale,
      messages.map((m) => {
        if (!needs(i18n, m, locale)) return null
        if (dev && i18n.pseudo === locale && m.context !== 'route') {
          const plural = m.plural
          return plural === undefined
            ? pseudo(m.msgid, i18n)
            : categories(locale).map((category) =>
                pseudo(category === 'one' ? m.msgid : plural, i18n),
              )
        }
        const e = entries.get(m.key)
        if (!e || e.obsolete || e.msgstr.length === 0 || e.msgstr.some((s) => !s.trim()))
          return undefined
        if (e.flags.includes('fuzzy') && i18n.fuzzy === 'source') return undefined
        if (e.flags.includes('ai') && i18n.ship === 'approved') return undefined
        const broken = brokenTranslation(m, e, i18n.protect)
        if (broken) {
          report.problems.push(`${m.references[0]} [${locale}] "${m.msgid}": ${broken}`)
          return undefined
        }
        if (e.msgstr.length !== (m.plural === undefined ? 1 : nforms)) {
          report.problems.push(`${m.references[0]} [${locale}] "${m.msgid}": wrong number of forms`)
          return undefined
        }
        return m.plural === undefined ? e.msgstr[0] : e.msgstr
      }),
    )
  }
  const catalogs: Record<string, (Entry | null)[]> = {}
  const resolve = (locale: string, seen: Set<string>): (Entry | null)[] => {
    const done = catalogs[locale]
    if (done) return done
    const mine = own.get(locale) ?? []
    // Where an untranslated message looks next: the explicit fallback, then the region's language.
    const chain: string[] = []
    const explicit = i18n.fallback[locale]
    const parent = parentOf(i18n, locale)
    if (i18n.missing === 'fallback' && explicit) chain.push(explicit)
    if (parent && !chain.includes(parent)) chain.push(parent)
    const next = chain
      .filter((l) => !seen.has(l))
      .map((l) => {
        // PO indices are relative to a language's own set of CLDR categories.
        const from = categories(l)
        const indices = categories(locale).map((key) =>
          from.indexOf(from.includes(key) ? key : 'other'),
        )
        return { code: l, indices, values: resolve(l, new Set([...seen, locale])) }
      })
    const sources: (string | null)[] | undefined = origin && []
    if (sources) origin?.set(locale, sources)
    let missing = 0
    const out = mine.map((v, id) => {
      if (v !== undefined) {
        sources?.push(v === null ? null : locale)
        return v
      }
      for (const c of next) {
        const f = c.values[id]
        if (f !== null && f !== undefined) {
          sources?.push(origin?.get(c.code)?.[id] ?? c.code)
          return Array.isArray(f) ? c.indices.map((i) => f[i] ?? '') : f
        }
      }
      sources?.push(null)
      missing++
      const m = messages[id] as AppMessage
      if (i18n.missing === 'key' && dev)
        return m.plural === undefined
          ? `[${m.msgid}]`
          : pluralRule(i18n.metadata[locale]?.pluralLocale ?? locale).categories.map(
              () => `[${m.plural}]`,
            )
      return null
    })
    if (missing > 0) report.missing[locale] = missing
    catalogs[locale] = out
    return out
  }
  for (const locale of i18n.locales) resolve(locale, new Set())
  return { catalogs, report }
}

/** `head` strings → message id (the server translates them by their text). */
export function headIds(messages: AppMessage[]): Record<string, number> {
  const out: Record<string, number> = {}
  messages.forEach((m, i) => {
    if (m.head && !m.context && m.plural === undefined) out[m.msgid] = i
  })
  return out
}

function publication(i18n: ResolvedI18n) {
  const pages = Object.entries(i18n.pages)
  return pages.length ? { pages: pages.map(([path, page]) => ({ ...page, path })) } : {}
}

/** The `i18n` part of the app options (both runtimes). */
export function appI18nOptions(
  i18n: ResolvedI18n,
  catalogs: Record<string, (Entry | null)[]>,
  head: Record<string, number>,
  script: string | undefined,
  unlocalized: string[] = [],
  pathTranslations?: I18nOptions['pathTranslations'],
): I18nOptions {
  return {
    source: i18n.source,
    locales: i18n.locales.map((code) => localeInfo(code, i18n.metadata[code])),
    ...(Object.keys(i18n.aliases).length ? { aliases: i18n.aliases } : {}),
    ...(Object.keys(i18n.countries).length ? { countries: i18n.countries } : {}),
    ...(i18n.neutralPaths ? { neutralPaths: i18n.neutralPaths } : {}),
    ...(i18n.persistCountry ? { persistCountry: true } : {}),
    ...(i18n.crossScript
      ? { crossScript: true }
      : i18n.detect.includes('header')
        ? { scripts: scriptHints(i18n) }
        : {}),
    ...publication(i18n),
    ...(pathTranslations ? { pathTranslations } : {}),
    routing: i18n.routing,
    domains: i18n.domains,
    queryParam: i18n.queryParam,
    unlocalized,
    detect: i18n.detect,
    cookie: i18n.cookie,
    ...(i18n.site ? { site: i18n.site } : {}),
    crawlers: i18n.crawlers,
    redirectStatus: i18n.redirectStatus,
    catalogs,
    head,
    ...(script ? { script } : {}),
  }
}

/** What the `fyrqo/i18n` runtime reads in both bundles (`__FYRQO_I18N__`). */
export function runtimeConfig(
  i18n: ResolvedI18n,
  unlocalized: string[] = [],
  pathTranslations?: I18nOptions['pathTranslations'],
): Record<string, unknown> {
  const neutral = neutralPages(i18n)
  return {
    source: i18n.source,
    locales: i18n.locales.map((code) => {
      const l = localeInfo(code, i18n.metadata[code])
      return {
        code,
        name: l.name,
        dir: l.dir,
        formatLocale: l.formatLocale,
        pluralLocale: l.pluralLocale,
        script: l.script,
      }
    }),
    routing: i18n.routing,
    ...(i18n.routing === 'domain' ? { domains: i18n.domains } : {}),
    ...(i18n.routing === 'query' ? { queryParam: i18n.queryParam } : {}),
    ...(i18n.cookie && i18n.detect.includes('cookie') ? { cookie: i18n.cookie } : {}),
    ...(besideSource(i18n) ? { detect: i18n.detect } : {}),
    switch: i18n.switch,
    ...(neutral ? { neutral } : {}),
    ...publication(i18n),
    ...(pathTranslations ? { pathTranslations } : {}),
    ...(unlocalized.length ? { unlocalized } : {}),
  }
}

export { importClosure }

/**
 * One catalog chunk per island and locale: the translations of the messages its code uses, served under `prefix`
 * (the `i18n/` folder of `assetsPrefix`). Islands without text in a locale (or rendered in the source) get none.
 */
export function writeIslandChunks(
  clientDir: string,
  islands: Map<string, string>,
  root: string,
  used: Map<string, Set<string>>,
  ids: Map<string, number>,
  catalogs: Record<string, (Entry | null)[]>,
  prefix: string = I18N_CHUNK_PREFIX,
  onChunk?: (url: string, code: string, locale: string) => void,
  islandLocales?: Extraction['islandLocales'],
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  // Islands can use the very same catalog. One cache key keeps the browser from fetching it twice.
  const emitted = new Map<string, string>()
  for (const [id, file] of islands) {
    // Scope by island entry, before deduplicating shared translations. The same key can
    // also occur on a different, translated page or in a separately published header.
    const allowed = islandLocales?.get(relative(root, file).split('\\').join('/'))
    const keys = new Set<string>()
    for (const f of importClosure(file, root)) for (const k of used.get(f) ?? []) keys.add(k)
    const msgIds = [...keys].map((k) => ids.get(k)).filter((n): n is number => n !== undefined)
    msgIds.sort((a, b) => a - b)
    const name = (file.split('/').pop() as string).replace(/\.[jt]sx?$/, '')
    for (const [locale, catalog] of Object.entries(catalogs)) {
      if (allowed && !allowed.has(locale)) continue
      const entries = msgIds
        .map((n) => [n, catalog[n]] as const)
        .filter((e): e is readonly [number, Entry] => e[1] !== null && e[1] !== undefined)
      if (entries.length === 0) continue
      const body = entries.map(([n, v]) => `${n}:${JSON.stringify(v)}`).join(',')
      const code = `const c=globalThis.__fyrqo_i18n??={};Object.assign(c[${JSON.stringify(locale)}]??={},{${body}});export{}\n`
      const hash = new Bun.CryptoHasher('sha256').update(code).digest('hex')
      let url = emitted.get(hash)
      if (!url) {
        url = `${prefix}${locale}/${name}-${hash.slice(0, 16)}.js`
        const path = join(clientDir, url)
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, code)
        emitted.set(hash, url)
        onChunk?.(url, code, locale)
      }
      const table = out[id] ?? {}
      table[locale] = url
      out[id] = table
    }
  }
  return out
}

/**
 * The head script of a prerendered page with `query` or `none` routing, whose languages are files beside one another
 * (`pricing.html`, `pricing.es.html`): before the first paint it opens the reader's. The address stays the page's own
 * (`<html data-fyrqo-page>`), so a reload, a copied link and the language switch start from there. The page is hidden
 * until the file is there, `guard` milliseconds at most. A page the client router swapped in is in the reader's
 * language already.
 */
export function staticLocaleScript(i18n: ResolvedI18n, guard: number): string {
  const codes = scriptJson(i18n.locales)
  const cookie = i18n.cookie && i18n.detect.includes('cookie') ? scriptJson(i18n.cookie.name) : '0'
  const param = i18n.routing === 'query' ? scriptJson(i18n.queryParam) : '0'
  const rules = Object.entries(i18n.pages).map(([key, page]) => [
    pathExpression(key, true).source,
    page.locales,
  ])
  const restrict = rules.length
    ? `for(var [re,codes]of ${scriptJson(rules)})if(new RegExp(re).test(u)){if(codes)L=L.filter(c=>codes.includes(c));break}`
    : ''
  const policy = scriptJson({
    aliases: i18n.aliases,
    crossScript: i18n.crossScript,
    scripts: scriptHints(i18n),
  })
  const steps = i18n.detect
    .map((detector) => {
      if (detector === 'cookie' && cookie !== '0')
        return 'if(!L.includes(w)&&k)try{w=decodeURIComponent((document.cookie.split(/;\\s*/).find(v=>v.startsWith(k+"="))||"").slice(k.length+1))}catch{}'
      if (detector !== 'header') return ''
      // The static page runs the same pure matcher, without loading the server module.
      const match = new Bun.Transpiler({
        loader: 'js',
        minifyWhitespace: true,
      }).transformSync(`const fit=${matchRange.toString()};`)
      return `if(!L.includes(w)){${match}for(var n of navigator.languages){w=fit(n,L,${policy});if(w)break}}`
    })
    .join('')
  // `u`: the page's address; `s`: the source, which has the file named after it; `w`: the reader's language; `f(c)`:
  // the name of the file in `c`, which hosts answer with and without `.html`. A file that is not what its name says
  // stays: no loop.
  return [
    `(()=>{var d=document.documentElement,u=d.dataset.fyrqoPage,l=location,L=${codes},s=${scriptJson(i18n.source)},w,p=${param},k=${cookie};`,
    `if(!u)return;delete d.dataset.fyrqoPage;`,
    restrict,
    `if(p)w=new URLSearchParams(l.search).get(p);`,
    steps,
    `if(!L.includes(w))w=s;`,
    `var f=c=>(u.replace(/\\/$/,"")||"/index")+(c==s?"":"."+c),q=l.search+l.hash;`,
    `if(w==d.lang){if(w!=s&&l.pathname!=u)history.replaceState(history.state,"",u+q)}`,
    `else if((l.pathname.replace(/(\\.html)?\\/?$/,"")||"/index")!=f(w)){`,
    `d.style.visibility="hidden";setTimeout(()=>d.style.visibility="",${guard});`,
    `l.replace((w==s?u:f(w)+".html")+q)}})()`,
  ].join('')
}

/**
 * The head script of prerendered pages that sets every declared preference before the first paint,
 * from `localStorage` (the cookie's mirror), so a static page never flashes the default.
 */
export function preferenceScript(
  declared: { name: string; attribute: string; values: readonly string[] }[],
  storageKey: string,
): string {
  const list = scriptJson(declared.map((p) => [p.name, p.attribute, p.values]))
  return `try{var d=document.documentElement,s=JSON.parse(localStorage.getItem(${scriptJson(storageKey)})||"{}");for(var[n,a,v]of ${list})if(v.includes(s[n]))d.setAttribute(a,s[n])}catch(e){}`
}

/** `.fyrqo/types/i18n.d.ts`: the locales, so `ctx.locale` is their union. */
export function localeTypes(i18n: ResolvedI18n): string {
  const keys = i18n.locales.map((l) => `    ${JSON.stringify(l)}: true`).join('\n')
  return `// Written by fyrqo from \`i18n.locales\`. Do not edit.
export {}

declare module 'fyrqo/router' {
  interface Locales {
${keys}
  }
}
`
}
