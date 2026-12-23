/** Read-only deployment checks. Use the same merge and fallback chain as the production build. */
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { I18N_MIN_COVERAGE } from '#config/defaults-i18n'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import {
  type AppMessage,
  brokenTranslation,
  catalogFile,
  compileCatalogs,
  extractProject,
  fileOf,
  forRoutes,
  localizeOptions,
  needs,
  pages,
  type Routes,
  readCatalog,
  sourceFiles,
  syncCatalogs,
} from './index.ts'
import { entryKey, type PoFile } from './po.ts'

interface Finding {
  source: string
  context?: string
  references: string[]
  routes: string[]
  reason: string
  /** Locale actually used, null when the source text is shown. */
  from: string | null
}

export interface Coverage {
  locale: string
  extracted: number
  populated: number
  verified: number
  draft: number
  fuzzy: number
  malformed: number
  inherited: number
  sourceFallback: number
  shipped: number
  findings: Finding[]
}

/** A catalog's quality and the effective output, counted independently. */
export function coverage(
  i18n: ResolvedI18n,
  messages: AppMessage[],
  routes: Routes = new Map(),
  files: Map<string, PoFile> = new Map(i18n.locales.map((l) => [l, readCatalog(i18n, l)])),
): Coverage[] {
  const out: Coverage[] = []
  const origin = new Map<string, (string | null)[]>()
  compileCatalogs(i18n, messages, files, false, origin)
  for (const locale of i18n.locales) {
    const entries = new Map(files.get(locale)?.entries.map((e) => [entryKey(e), e]))
    const c: Coverage = {
      locale,
      extracted: 0,
      populated: 0,
      verified: 0,
      draft: 0,
      fuzzy: 0,
      malformed: 0,
      inherited: 0,
      sourceFallback: 0,
      shipped: 0,
      findings: [],
    }
    messages.forEach((m, id) => {
      if (!needs(i18n, m, locale)) return
      c.extracted++
      const e = entries.get(m.key)
      const from = origin.get(locale)?.[id] ?? null
      if (from) c.shipped++
      if (!from) c.sourceFallback++
      else if (from !== locale) c.inherited++
      const reasons: string[] = []
      if (!e || e.obsolete || !e.msgstr.length || e.msgstr.some((s) => !s.trim()))
        reasons.push('missing')
      else {
        c.populated++
        const bad = brokenTranslation(m, e, i18n.protect)
        if (bad) {
          c.malformed++
          reasons.push(bad)
        }
        if (e.flags.includes('fuzzy')) {
          c.fuzzy++
          reasons.push('fuzzy')
        }
        if (e.flags.includes('ai')) {
          c.draft++
          reasons.push('ai')
        }
        if (!reasons.length && from === locale) c.verified++
      }
      if (!reasons.length && from === locale) return
      const ids = new Set(m.routes ?? m.references.flatMap((r) => routes.get(fileOf(r)) ?? []))
      c.findings.push({
        source: m.msgid,
        ...(m.context ? { context: m.context } : {}),
        references: m.references,
        routes: [...ids].sort(),
        reason: reasons.join(', ') || 'unusable',
        from,
      })
    })
    if (c.extracted) out.push(c)
  }
  return out
}

export function flag(args: string[], name: string): string | undefined {
  const i = args.findIndex((a) => a === name || a.startsWith(name + '='))
  if (i < 0) return undefined
  const value = args[i] === name ? args[i + 1] : args[i]?.slice(name.length + 1)
  if (!value || value.startsWith('--')) throw new Error(`[fyrqo] ${name} needs a value`)
  return value
}

const pct = (n: number, total: number) => `${total ? Math.floor((n / total) * 1000) / 10 : 100}%`

function failures(r: Coverage, args: string[], min: number): string[] {
  const errors: string[] = []
  if (r.shipped * 100 < min * r.extracted)
    errors.push(`${r.locale} ${pct(r.shipped, r.extracted)} < ${min}%`)
  if (r.malformed) errors.push(`${r.locale}: ${r.malformed} broken`)
  if (r.draft && args.includes('--no-ai')) errors.push(`${r.locale}: ${r.draft} drafts`)
  if (r.fuzzy && args.includes('--no-fuzzy')) errors.push(`${r.locale}: ${r.fuzzy} fuzzy`)
  if ((args.includes('--ci') || args.includes('--no-fallback')) && r.inherited + r.sourceFallback)
    errors.push(`${r.locale}: ${r.inherited + r.sourceFallback} fallbacks`)
  return errors
}

function printCoverage(log: (s: string) => void, rows: Coverage[]): void {
  log(
    'locale  shipped  extracted  populated  verified  draft  fuzzy  malformed  inherited  source-fallback',
  )
  for (const r of rows) {
    log(
      [
        r.locale,
        pct(r.shipped, r.extracted),
        r.extracted,
        r.populated,
        r.verified,
        r.draft,
        r.fuzzy,
        r.malformed,
        r.inherited,
        r.sourceFallback,
      ].join('  '),
    )
    for (const f of r.findings)
      log(
        `[${r.locale}] ${f.routes.join(', ') || '(shared)'} ${f.references.join(', ')} ${JSON.stringify(f.source)}: ${f.reason} → ${f.from ?? 'source'}`,
      )
  }
}

/** Catalogs in a new repository can be current but absent from the next checkout. */
function untracked(root: string, file: string): boolean {
  const git = Bun.which('git')
  if (!git) return false
  const r = Bun.spawnSync([git, 'ls-files', '--error-unmatch', '--', file], {
    cwd: root,
    stdout: 'ignore',
    stderr: 'ignore',
  })
  return r.exitCode === 1
}

/** Emit one stable JSON document or the compact table with file and page diagnostics. */
export async function report(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  args: string[],
  log: (s: string) => void,
): Promise<void> {
  const locale = flag(args, '--locale')
  if (locale && !i18n.locales.includes(locale)) throw new Error(`[fyrqo] Unknown locale ${locale}`)
  const route = flag(args, '--route')
  const min = Number(flag(args, '--min') ?? I18N_MIN_COVERAGE)
  if (!Number.isFinite(min) || min < 0 || min > 100)
    throw new Error('[fyrqo] --min must be between 0 and 100')
  const allRoutes = await pages(config)
  const { messages } = await extractProject(config, i18n, allRoutes)
  const routes = route ? await pages(config, route) : allRoutes
  const scoped = route ? forRoutes(i18n, messages, routes, true) : messages
  const synced = syncCatalogs(i18n, messages, false)
  const files = new Map(synced.map((s) => [s.locale, s.file]))
  const rows = coverage(i18n, scoped, routes, files).filter((r) => !locale || r.locale === locale)
  const ci = args.includes('--ci')
  const diff = synced
    .filter((s) => !locale || locale === s.locale)
    .map((s) => {
      const path = catalogFile(i18n, s.locale)
      const old = readCatalog(i18n, s.locale)
      const before = new Set(old.entries.filter((e) => !e.obsolete).map(entryKey))
      const after = new Set(s.file.entries.filter((e) => !e.obsolete).map(entryKey))
      return {
        locale: s.locale,
        file: relative(config.root, path).split('\\').join('/'),
        changed: s.changed,
        untracked: ci && untracked(config.root, path),
        added: [...after].filter((k) => !before.has(k)),
        removed: [...before].filter((k) => !after.has(k)),
        revised: s.file.entries.flatMap((e) =>
          e.previous && !e.obsolete
            ? [{ old: e.previous.msgid, source: e.msgid, translation: e.msgstr }]
            : [],
        ),
      }
    })
  const errors = args[0] === 'check' || ci ? rows.flatMap((r) => failures(r, args, min)) : []
  if (ci)
    for (const c of diff)
      if (c.changed || c.untracked)
        errors.push(`${c.file}: ${c.changed ? 'stale' : 'untracked'} catalog`)
  if (args.includes('--json'))
    log(JSON.stringify({ version: 1, route: route ?? null, locales: rows, diff, errors }))
  else {
    if (args[0] !== 'diff') printCoverage(log, rows)
    for (const c of diff) {
      if (c.changed || c.untracked)
        log(`${c.file}: ${c.changed ? 'run fyrqo i18n extract' : 'untracked'}`)
      if (args[0] === 'diff') {
        for (const k of c.added) log(`+ [${c.locale}] ${k}`)
        for (const k of c.removed) log(`- [${c.locale}] ${k}`)
        for (const r of c.revised)
          log(`~ [${c.locale}] ${r.old} → ${r.source} (${r.translation.join(' / ')})`)
      }
    }
    if (!errors.length && args[0] === 'check') log('i18n check passed')
  }
  if (errors.length) throw new Error(`[fyrqo] i18n check failed: ${errors.join(', ')}`)
}

/** Inspect source locations on demand. No file contents beyond the requested phrase leave the CLI. */
export async function inspect(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  args: string[],
  log: (text: string) => void,
): Promise<void> {
  const phrase = args[1]
  if (!phrase || phrase.startsWith('--'))
    throw new Error('Usage: fyrqo i18n inspect "Visible text" [--json]')
  const extraction = await extractProject(config, i18n)
  const options = localizeOptions(config, i18n, extraction)
  const unread = new Map(extraction.warnings.map((w) => [w.reference, w.text]))
  const included = new Map<string, string>()
  for (const m of extraction.messages)
    if (m.msgid.includes(phrase) || m.plural?.includes(phrase)) {
      for (const ref of m.references)
        included.set(
          ref,
          m.head ? 'page metadata' : m.context ? 'message with context' : 'extracted message',
        )
    }
  const results = [...included].map(([reference, reason]) => ({
    reference,
    included: true,
    reason,
  }))
  for (const path of sourceFiles(config.srcDir)) {
    const file = relative(config.root, path).split('\\').join('/')
    const source = readFileSync(path, 'utf8')
    if (!source.includes(phrase)) continue
    const o = options(path)
    for (const [index, line] of source.split('\n').entries()) {
      const reference = `${file}:${index + 1}`
      if (!line.includes(phrase) || included.has(reference)) continue
      const reason =
        unread.get(reference) ??
        (!o
          ? 'file outside declared sources (check i18n.scripts)'
          : source.includes('@i18n-ignore-file') || /translate=["']no|@i18n-ignore/.test(line)
            ? 'translation disabled'
            : /\w+=["']/.test(line)
              ? 'protected attribute or missing component manifest'
              : 'code or unmarked data. Use message() or mark a literal with /* @i18n */')
      results.push({ reference, included: false, reason })
    }
  }
  if (args.includes('--json')) log(JSON.stringify({ version: 1, phrase, results }))
  else if (!results.length)
    log('No matching text. Check file globs, field names and the complete source message.')
  else
    for (const r of results)
      log(`${r.reference} ${r.included ? 'included' : 'skipped'} — ${r.reason}`)
}

/** Export only the entries the current production policy would publish. Never include review metadata. */
export async function exportCatalog(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  args: string[],
  log: (text: string) => void,
): Promise<void> {
  const locale = flag(args, '--locale')
  if (!locale || !i18n.locales.includes(locale))
    throw new Error('Usage: fyrqo i18n export --locale <configured code>')
  const { messages } = await extractProject(config, i18n)
  const files = new Map(syncCatalogs(i18n, messages, false).map((f) => [f.locale, f.file]))
  const { catalogs, report } = compileCatalogs(i18n, messages, files, false)
  if (i18n.missing === 'error' && report.missing[locale])
    throw new Error(`[fyrqo] ${locale}: ${report.missing[locale]} missing translations`)
  const entries = messages.flatMap((m, id) => {
    const translation = catalogs[locale]?.[id]
    return translation === null || translation === undefined ? [] : [[m.key, translation]]
  })
  log(JSON.stringify({ locale, messages: Object.fromEntries(entries) }))
}
