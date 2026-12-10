/**
 * `fyrqo i18n <extract|status|check|add|prune>` (RFC 0007 §9). Catalogs are plain files: these
 * commands read and write them with the same rules the build uses.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import {
  type AppMessage,
  brokenTranslation,
  catalogFile,
  catalogHeader,
  extract,
  readCatalog,
  syncCatalogs,
} from './index.ts'
import { pluralRule } from './plural.ts'
import { entryKey, pruneCatalog, writeJsonCatalog, writePo } from './po.ts'

export interface Coverage {
  locale: string
  total: number
  translated: number
  ai: number
  fuzzy: number
  missing: number
  /** Translations that can't be used (a slot or tag lost): `file:line message`. */
  broken: string[]
}

/** Coverage of every locale but the source (whose catalog is the code). */
export function coverage(i18n: ResolvedI18n, messages: AppMessage[]): Coverage[] {
  const out: Coverage[] = []
  for (const locale of i18n.locales) {
    const own = messages.filter((m) => (m.lang ?? i18n.source) !== locale)
    if (own.length === 0) continue
    const entries = new Map(readCatalog(i18n, locale).entries.map((e) => [entryKey(e), e]))
    const c: Coverage = {
      locale,
      total: own.length,
      translated: 0,
      ai: 0,
      fuzzy: 0,
      missing: 0,
      broken: [],
    }
    for (const m of own) {
      const e = entries.get(m.key)
      if (!e || e.obsolete || e.msgstr.length === 0 || e.msgstr.some((s) => !s)) {
        c.missing++
        continue
      }
      const broken = brokenTranslation(m, e)
      if (broken) c.broken.push(`${m.references[0]} "${m.msgid}": ${broken}`)
      if (e.flags.includes('fuzzy')) c.fuzzy++
      else if (e.flags.includes('ai')) c.ai++
      else c.translated++
    }
    out.push(c)
  }
  return out
}

const pct = (n: number, total: number): string =>
  `${total === 0 ? 100 : Math.floor((n / total) * 1000) / 10}%`

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

/** Runs `fyrqo i18n <sub>`. */
export async function i18nCommand(
  config: ResolvedConfig,
  args: string[],
  log: (m: string) => void,
): Promise<void> {
  const i18n = config.i18n
  if (!i18n)
    throw new Error('[fyrqo] i18n is off: add `i18n: { source, locales }` to fyrqo.config.ts.')
  const sub = args[0]
  const rel = (f: string): string => relative(config.root, f)
  if (sub === 'extract') {
    const { messages } = extract(config, i18n)
    const synced = syncCatalogs(i18n, messages)
    log(`${messages.length} message${messages.length === 1 ? '' : 's'}`)
    for (const s of synced)
      log(`${rel(catalogFile(i18n, s.locale))}: ${s.changed ? 'updated' : 'unchanged'}`)
    return
  }
  if (sub === 'status' || sub === 'check') {
    const { messages } = extract(config, i18n)
    const rows = coverage(i18n, messages)
    log(
      `${'locale'.padEnd(10)} ${'done'.padStart(7)} ${'human'.padStart(6)} ${'ai'.padStart(5)} ${'fuzzy'.padStart(6)} ${'missing'.padStart(8)}`,
    )
    for (const r of rows)
      log(
        `${r.locale.padEnd(10)} ${pct(r.translated + r.ai, r.total).padStart(7)} ${String(r.translated).padStart(6)} ${String(r.ai).padStart(5)} ${String(r.fuzzy).padStart(6)} ${String(r.missing).padStart(8)}`,
      )
    for (const r of rows) for (const b of r.broken) log(`broken [${r.locale}] ${b}`)
    if (sub === 'status') return
    const min = Number(flag(args, '--min') ?? 100)
    const noFuzzy = args.includes('--no-fuzzy')
    const noAi = args.includes('--no-ai')
    const failed: string[] = []
    for (const r of rows) {
      const done = r.translated + (noAi ? 0 : r.ai) + (noFuzzy ? 0 : r.fuzzy)
      const p = r.total === 0 ? 100 : (done / r.total) * 100
      if (p < min) failed.push(`${r.locale} ${pct(done, r.total)} < ${min}%`)
      if (r.broken.length > 0) failed.push(`${r.locale}: ${r.broken.length} broken`)
    }
    if (failed.length > 0) throw new Error(`[fyrqo] i18n check failed: ${failed.join(', ')}`)
    log('i18n check passed')
    return
  }
  if (sub === 'add') {
    const code = args.find((a, i) => i > 0 && !a.startsWith('-') && !args[i - 1]?.startsWith('--'))
    if (!code) throw new Error('Usage: fyrqo i18n add <locale> [--from <locale>]')
    Intl.getCanonicalLocales(code)
    const file = catalogFile(i18n, code)
    if (existsSync(file)) throw new Error(`[fyrqo] ${rel(file)} exists already.`)
    const configured = i18n.locales.includes(code)
    const withIt: ResolvedI18n = configured ? i18n : { ...i18n, locales: [...i18n.locales, code] }
    const { messages } = extract(config, withIt)
    // A regional variant translated from its language starts empty: it falls back to it.
    const header = catalogHeader(code)
    const empty =
      i18n.format === 'json'
        ? writeJsonCatalog({ header, entries: [] })
        : writePo({ header, entries: [] })
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, empty)
    syncCatalogs({ ...withIt, locales: [code] }, messages)
    log(`+ ${rel(file)} (${pluralRule(code).categories.length} plural forms)`)
    if (!configured) {
      const cfg = join(config.root, 'fyrqo.config.ts')
      const text = existsSync(cfg) ? readFileSync(cfg, 'utf8') : ''
      const list = /locales:\s*\[([^\]]*)\]/.exec(text)
      if (list) {
        const items = (list[1] as string).trim().replace(/,\s*$/, '')
        const q = /"/.test(items) ? '"' : "'"
        writeFileSync(
          cfg,
          text.replace(list[0], `locales: [${items}${items ? ', ' : ''}${q}${code}${q}]`),
        )
        log(`fyrqo.config.ts: added ${code} to i18n.locales`)
      } else log(`Add ${code} to i18n.locales in fyrqo.config.ts.`)
    }
    const from = flag(args, '--from')
    if (from) log(`Translated from ${from}: set i18n.from to { '${code}': '${from}' }.`)
    return
  }
  if (sub === 'prune') {
    let total = 0
    for (const locale of i18n.locales) {
      const file = catalogFile(i18n, locale)
      if (!existsSync(file)) continue
      const { file: pruned, removed } = pruneCatalog(readCatalog(i18n, locale))
      if (removed === 0) continue
      writeFileSync(file, i18n.format === 'json' ? writeJsonCatalog(pruned) : writePo(pruned))
      log(`${rel(file)}: ${removed} obsolete entr${removed === 1 ? 'y' : 'ies'} removed`)
      total += removed
    }
    if (total === 0) log('nothing to prune')
    return
  }
  throw new Error('Usage: fyrqo i18n <extract|status|check|add|prune>')
}
