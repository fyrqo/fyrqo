/**
 * `fyrqo i18n <extract|inspect|status|diff|check|add|prune|export|import|pull|translate|review|approve>` (RFC 0007 §9). Catalogs are plain files: these
 * commands read and write them with the same rules the build uses.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import { ConfigEdit } from '../config-edit.ts'
import {
  catalogFile,
  catalogHeader,
  extractProject,
  forRoutes,
  needs,
  pages,
  readCatalog,
  syncCatalogs,
} from './index.ts'
import { pluralRule } from './plural.ts'
import { pruneCatalog, writeJsonCatalog, writePo } from './po.ts'

import { exportCatalog, flag, inspect, report } from './report.ts'

export { coverage } from './report.ts'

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
  if (sub && ['translate', 'pull', 'import', 'review', 'approve'].includes(sub)) {
    const { drafts } = await import('./drafts.ts')
    return drafts(config, i18n, args, log)
  }
  if (sub === 'inspect') return inspect(config, i18n, args, log)
  if (sub === 'export') return exportCatalog(config, i18n, args, log)
  const rel = (f: string): string => relative(config.root, f)
  if (sub === 'extract') {
    const locale = flag(args, '--locale')
    if (locale && !i18n.locales.includes(locale))
      throw new Error(`[fyrqo] Unknown locale ${locale}`)
    const route = flag(args, '--route')
    const selected = route ? await pages(config, route) : undefined
    const { messages } = await extractProject(config, i18n)
    const scoped = selected ? forRoutes(i18n, messages, selected, false) : messages
    const synced = syncCatalogs(i18n, scoped, true, { locale, partial: !!route })
    const targets = synced.map((s) => ({
      locale: s.locale,
      file: rel(catalogFile(i18n, s.locale)),
      changed: s.changed,
      required: scoped.filter((m) => needs(i18n, m, s.locale)).length,
    }))
    if (args.includes('--json')) {
      log(
        JSON.stringify({
          version: 1,
          route: route ?? null,
          source: messages.length,
          selected: scoped.length,
          targets,
        }),
      )
      return
    }
    log(
      `${messages.length} message${messages.length === 1 ? '' : 's'}${route ? ` (${scoped.length} selected)` : ''}`,
    )
    for (const s of targets)
      log(
        `${s.file}: ${s.changed ? 'updated' : 'unchanged'}${route || locale || s.required !== messages.length ? ` (${s.required} required)` : ''}`,
      )
    return
  }
  if (sub === 'status' || sub === 'check' || sub === 'diff') return report(config, i18n, args, log)
  if (sub === 'add') {
    const code = args.find((a, i) => i > 0 && !a.startsWith('-') && !args[i - 1]?.startsWith('--'))
    if (!code) throw new Error('Usage: fyrqo i18n add <locale> [--from <locale>]')
    Intl.getCanonicalLocales(code)
    const file = catalogFile(i18n, code)
    if (existsSync(file)) throw new Error(`[fyrqo] ${rel(file)} exists already.`)
    const configured = i18n.locales.includes(code)
    const withIt: ResolvedI18n = configured ? i18n : { ...i18n, locales: [...i18n.locales, code] }
    const { messages } = await extractProject(config, withIt)
    // A regional variant translated from its language starts empty: it falls back to it.
    const header = catalogHeader(code, [], i18n.metadata[code]?.pluralLocale)
    const empty =
      i18n.format === 'json'
        ? writeJsonCatalog({ header, entries: [] })
        : writePo({ header, entries: [] })
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, empty)
    syncCatalogs({ ...withIt, locales: [code] }, messages)
    log(
      `+ ${rel(file)} (${pluralRule(i18n.metadata[code]?.pluralLocale ?? code).categories.length} plural forms)`,
    )
    if (!configured) {
      const path = (config.service ? `services.${config.service.name}.` : '') + 'i18n.locales'
      const cfg = join(config.root, 'fyrqo.config.ts')
      const edit = new ConfigEdit(
        existsSync(cfg) ? readFileSync(cfg, 'utf8') : '',
        config.service?.name,
      )
      let changed = false
      try {
        changed = edit.locale(code, i18n.locales)
      } catch {
        // A computed config belongs to its author. Never guess which array is safe to edit.
      }
      if (changed) {
        writeFileSync(cfg, edit.text)
        log(`fyrqo.config.ts: added ${code} to ${path}`)
      } else log(`Add ${code} to ${path} in fyrqo.config.ts.`)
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
  throw new Error(
    'Usage: fyrqo i18n <extract|inspect|status|diff|check|add|prune|export|import|pull|translate|review|approve>',
  )
}
