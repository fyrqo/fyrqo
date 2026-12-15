/**
 * Translation in the build (RFC 0007): extracts every message from the app's code, keeps the
 * catalogs in step with it, and compiles them into what both runtimes read: one array per
 * locale (message id → translation), and one small chunk per island and locale for the browser.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { type ExtractedMessage, type LocalizeOptions, localize } from '#compiler'
import { I18N_CHUNK_PREFIX } from '#config/defaults-assets'
import { I18N_RTL } from '#config/defaults-i18n'
import { scriptJson } from '#config/text'
import type { I18nLocale, I18nOptions } from '#spec'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import { pluralRule } from './plural.ts'
import {
  entryKey,
  mergeCatalog,
  type PoEntry,
  type PoFile,
  parseJsonCatalog,
  parsePo,
  type SourceMessage,
  writeJsonCatalog,
  writePo,
} from './po.ts'

export type Entry = string | string[]

/** A message of the app: every place it is used, merged. */
export interface AppMessage extends SourceMessage {
  /** The language it is written in (`sourceByPath`), when not the source. */
  lang?: string
  head?: boolean
}

/** What a build knows about the app's messages. */
export interface Extraction {
  messages: AppMessage[]
  /** Message key → id (its index in `messages`). */
  ids: Map<string, number>
}

/** Absolute file → its globbed options, for the compiler. */
export function localizeOptions(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  ids?: Map<string, number>,
): (file: string) => LocalizeOptions | undefined {
  const scripts = i18n.scripts.map((g) => new Bun.Glob(g))
  const langs = Object.entries(i18n.sourceByPath).map(([g, l]) => [new Bun.Glob(g), l] as const)
  return (file) => {
    if (!file.startsWith(config.srcDir) || file.includes('/node_modules/')) return undefined
    const rel = relative(config.root, file).split('\\').join('/')
    const lang = langs.find(([g]) => g.match(rel))?.[1]
    return {
      ...(ids ? { id: (key: string) => ids.get(key) } : {}),
      attributes: i18n.attributes,
      scripts: scripts.some((g) => g.match(rel)),
      ...(lang && lang !== i18n.source ? { lang } : {}),
    }
  }
}

/** The `.tsx`/`.jsx` files of the app, sorted: extraction reads them in this order. */
function sourceFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && !e.name.startsWith('.')) walk(p)
      } else if (/\.[jt]sx$/.test(e.name) && !/\.(test|spec)\.[jt]sx$/.test(e.name)) out.push(p)
    }
  }
  if (existsSync(dir)) walk(dir)
  return out.sort()
}

/** Every message of the app, merged by key, in the order of their first reference. */
export function extract(config: ResolvedConfig, i18n: ResolvedI18n): Extraction {
  const options = localizeOptions(config, i18n)
  const byKey = new Map<string, AppMessage>()
  for (const file of sourceFiles(config.srcDir)) {
    const o = options(file)
    if (!o) continue
    const ref = relative(config.root, file).split('\\').join('/')
    let found: ExtractedMessage[]
    try {
      found = localize(readFileSync(file, 'utf8'), file, o).messages
    } catch {
      // A file that doesn't parse: the bundler reports it.
      continue
    }
    for (const m of found) {
      const at = `${ref}:${m.line}`
      const known = byKey.get(m.key)
      if (known) {
        if (!known.references.includes(at)) known.references.push(at)
        for (const n of m.notes) if (!known.notes.includes(n)) known.notes.push(n)
        if (m.head) known.head = true
        continue
      }
      byKey.set(m.key, {
        key: m.key,
        msgid: m.msgid,
        ...(m.plural !== undefined ? { plural: m.plural } : {}),
        ...(m.context !== undefined ? { context: m.context } : {}),
        notes: [...m.notes],
        references: [at],
        ...(m.lang ? { lang: m.lang } : {}),
        ...(m.head ? { head: true } : {}),
      })
    }
  }
  const messages = [...byKey.values()]
  return { messages, ids: new Map(messages.map((m, i) => [m.key, i])) }
}

/** A locale's own name, direction, `og:locale` and plural rule. */
export function localeInfo(code: string): I18nLocale {
  let name = code
  try {
    const own = new Intl.DisplayNames([code], { type: 'language' }).of(code)
    if (own) name = own.charAt(0).toLocaleUpperCase(code) + own.slice(1)
  } catch {
    // an engine without the name: the code
  }
  const locale = new Intl.Locale(code)
  const info =
    (locale as { getTextInfo?: () => { direction?: string } }).getTextInfo?.() ??
    (locale as { textInfo?: { direction?: string } }).textInfo
  const rtl = info?.direction
    ? info.direction === 'rtl'
    : I18N_RTL.includes(code) || I18N_RTL.includes(locale.language)
  const max = locale.maximize()
  return {
    code,
    name,
    dir: rtl ? 'rtl' : 'ltr',
    og: `${max.language}_${max.region ?? max.language.toUpperCase()}`,
    plural: pluralRule(code),
  }
}

/** The catalog file of a locale. */
export const catalogFile = (i18n: ResolvedI18n, locale: string): string =>
  join(i18n.dir, `${locale}.${i18n.format}`)

/** Reads a locale's catalog (empty when there is none yet). */
export function readCatalog(i18n: ResolvedI18n, locale: string): PoFile {
  const file = catalogFile(i18n, locale)
  if (!existsSync(file)) return { header: [], entries: [] }
  const text = readFileSync(file, 'utf8')
  return i18n.format === 'json' ? parseJsonCatalog(text) : parsePo(text)
}

/** The header of a locale's catalog. */
export function catalogHeader(locale: string, old: [string, string][] = []): [string, string][] {
  const rule = pluralRule(locale)
  const fixed: [string, string][] = [
    ['Content-Type', 'text/plain; charset=UTF-8'],
    ['Language', locale],
    ['Plural-Forms', `nplurals=${rule.categories.length}; plural=${rule.expr};`],
  ]
  const names = new Set(fixed.map(([k]) => k))
  return [...fixed, ...old.filter(([k]) => !names.has(k))]
}

/** The locales whose catalogs hold `m`: every locale but the one it is written in. */
const needs = (i18n: ResolvedI18n, m: AppMessage, locale: string): boolean =>
  locale !== (m.lang ?? i18n.source)

/** Brings every catalog in step with the code; writes the files that changed. */
export function syncCatalogs(
  i18n: ResolvedI18n,
  messages: AppMessage[],
  write = true,
): { locale: string; file: PoFile; changed: boolean }[] {
  const out: { locale: string; file: PoFile; changed: boolean }[] = []
  for (const locale of i18n.locales) {
    const own = messages.filter((m) => needs(i18n, m, locale))
    const path = catalogFile(i18n, locale)
    if (own.length === 0 && !existsSync(path)) continue
    const old = readCatalog(i18n, locale)
    const merged = mergeCatalog(old, own, pluralRule(locale).categories.length, i18n.fuzzyMatch)
    merged.header = catalogHeader(locale, old.header)
    const text = i18n.format === 'json' ? writeJsonCatalog(merged) : writePo(merged)
    const changed = !existsSync(path) || readFileSync(path, 'utf8') !== text
    if (write && changed) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    }
    out.push({ locale, file: merged, changed })
  }
  return out
}

const TOKEN = /\\[\s\S]|\{([\w$]+)\}|<(\/?\d+\/?)>/g

/** Slots and tags of a message, sorted: a translation must have the same. */
function shape(message: string): string {
  const out: string[] = []
  for (const m of message.matchAll(TOKEN))
    if (m[1] ?? m[2]) out.push(m[1] ? `{${m[1]}}` : `<${m[2]}>`)
  return out.sort().join(' ')
}

/** Why a translation can't be used (a slot or tag lost or added), or nothing. */
export function brokenTranslation(m: AppMessage, entry: PoEntry): string | undefined {
  const want = shape(m.msgid)
  for (const s of entry.msgstr) {
    if (s && shape(s) !== want) return `placeholders or tags differ from the source ("${s}")`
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
  return lang !== locale && i18n.locales.includes(lang) ? lang : undefined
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
): { catalogs: Record<string, (Entry | null)[]>; report: CompileReport } {
  const report: CompileReport = { problems: [], missing: {} }
  const own = new Map<string, (Entry | null | undefined)[]>()
  // A locale's own translations (`undefined`: none usable).
  for (const locale of i18n.locales) {
    const entries = new Map((files.get(locale)?.entries ?? []).map((e) => [entryKey(e), e]))
    const nforms = pluralRule(locale).categories.length
    own.set(
      locale,
      messages.map((m) => {
        if (!needs(i18n, m, locale)) return null
        const e = entries.get(m.key)
        if (!e || e.obsolete || e.msgstr.length === 0 || e.msgstr.some((s) => !s)) return undefined
        if (e.flags.includes('fuzzy') && i18n.fuzzy === 'source') return undefined
        if (e.flags.includes('ai') && i18n.ship === 'approved') return undefined
        const broken = brokenTranslation(m, e)
        if (broken) {
          report.problems.push(`${m.references[0]} [${locale}] "${m.msgid}": ${broken}`)
          return undefined
        }
        if (m.plural === undefined) return e.msgstr[0] as string
        return Array.from({ length: nforms }, (_, i) => e.msgstr[i] ?? (e.msgstr.at(-1) as string))
      }),
    )
  }
  const catalogs: Record<string, (Entry | null)[]> = {}
  const resolve = (locale: string, seen: Set<string>): (Entry | null)[] => {
    const done = catalogs[locale]
    if (done) return done
    const mine = own.get(locale) as (Entry | null | undefined)[]
    // Where an untranslated message looks next: the explicit fallback, then the region's language.
    const chain: string[] = []
    const explicit = i18n.fallback[locale]
    const parent = parentOf(i18n, locale)
    if (i18n.missing === 'fallback' && explicit) chain.push(explicit)
    if (parent && !chain.includes(parent)) chain.push(parent)
    const next = chain
      .filter((l) => !seen.has(l))
      .map((l) => resolve(l, new Set([...seen, locale])))
    let missing = 0
    const out = mine.map((v, id) => {
      if (v !== undefined) return v
      for (const c of next) {
        const f = c[id]
        if (f !== null && f !== undefined) return f
      }
      missing++
      const m = messages[id] as AppMessage
      if (i18n.missing === 'key' && dev)
        return m.plural === undefined
          ? `[${m.msgid}]`
          : pluralRule(locale).categories.map(() => `[${m.plural}]`)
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

/** The `i18n` part of the app options (both runtimes). */
export function appI18nOptions(
  i18n: ResolvedI18n,
  catalogs: Record<string, (Entry | null)[]>,
  head: Record<string, number>,
  script: string | undefined,
  unlocalized: string[] = [],
): I18nOptions {
  return {
    source: i18n.source,
    locales: i18n.locales.map(localeInfo),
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
): Record<string, unknown> {
  return {
    source: i18n.source,
    locales: i18n.locales.map((code) => {
      const l = localeInfo(code)
      return { code, name: l.name, dir: l.dir }
    }),
    routing: i18n.routing,
    domains: i18n.domains,
    queryParam: i18n.queryParam,
    detect: i18n.detect,
    cookie: i18n.cookie,
    switch: i18n.switch,
    unlocalized,
  }
}

/** The files an island's code imports, itself included (what its catalog chunk covers). */
export function importClosure(entry: string, root: string): string[] {
  const seen = new Set<string>()
  const transpiler = new Bun.Transpiler({ loader: 'tsx' })
  const visit = (file: string): void => {
    if (seen.has(file) || !file.startsWith(root) || file.includes('/node_modules/')) return
    seen.add(file)
    if (!/\.[jt]sx?$/.test(file)) return
    let imports: { path: string }[]
    try {
      imports = transpiler.scanImports(readFileSync(file, 'utf8'))
    } catch {
      return
    }
    for (const i of imports) {
      if (!i.path.startsWith('.') && !i.path.startsWith('/')) continue
      try {
        visit(Bun.resolveSync(i.path, dirname(file)))
      } catch {
        // unresolvable: the bundler reports it
      }
    }
  }
  visit(entry)
  return [...seen]
}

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
): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const [id, file] of islands) {
    const keys = new Set<string>()
    for (const f of importClosure(file, root)) for (const k of used.get(f) ?? []) keys.add(k)
    const msgIds = [...keys].map((k) => ids.get(k)).filter((n): n is number => n !== undefined)
    msgIds.sort((a, b) => a - b)
    const name = (file.split('/').pop() as string).replace(/\.[jt]sx?$/, '')
    for (const [locale, catalog] of Object.entries(catalogs)) {
      const entries = msgIds
        .map((n) => [n, catalog[n]] as const)
        .filter((e): e is readonly [number, Entry] => e[1] !== null && e[1] !== undefined)
      if (entries.length === 0) continue
      const body = entries.map(([n, v]) => `${n}:${JSON.stringify(v)}`).join(',')
      const code = `const c=globalThis.__fyrqo_i18n??={};Object.assign(c[${JSON.stringify(locale)}]??={},{${body}});export{}\n`
      const hash = Bun.hash(code).toString(36).slice(0, 8)
      const url = `${prefix}${locale}/${name}-${hash}.js`
      const path = join(clientDir, url)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, code)
      out[id] ??= {}
      ;(out[id] as Record<string, string>)[locale] = url
    }
  }
  return out
}

/**
 * `query` and `none` routing on a static host: before the first paint, the head script opens the
 * reader's locale's prerendered file (`/pricing.es.html`). Kept hidden until then (300 ms at most).
 */
export function staticLocaleScript(i18n: ResolvedI18n, guard: number): string {
  const codes = scriptJson(i18n.locales)
  const cookie = i18n.cookie && i18n.detect.includes('cookie') ? scriptJson(i18n.cookie.name) : '0'
  const header = i18n.detect.includes('header') ? 1 : 0
  const param = i18n.routing === 'query' ? scriptJson(i18n.queryParam) : '0'
  return `(()=>{var d=document.documentElement,L=${codes},w,p=${param},k=${cookie};if(p)w=new URLSearchParams(location.search).get(p);if(!L.includes(w)&&k){var m=document.cookie.match(new RegExp("(?:^|; )"+k+"=([^;]*)"));w=m&&decodeURIComponent(m[1])}if(!L.includes(w)&&${header})for(var n of navigator.languages){var b=n.split("-")[0];w=L.find(c=>c.toLowerCase()==n.toLowerCase())||L.find(c=>c==b)||L.find(c=>c.split("-")[0]==b);if(w)break}if(!L.includes(w)||w==d.lang)return;var u=location.pathname.replace(/\\/$/,"/index");d.style.visibility="hidden";setTimeout(()=>d.style.visibility="",${guard});location.replace(u+"."+w+".html"+location.search+location.hash)})()`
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
