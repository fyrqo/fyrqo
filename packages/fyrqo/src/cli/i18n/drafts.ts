/** Explicit, offline-first catalog drafting. No provider is created by a build or a request. */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import * as d from '#config/defaults-i18n'
import { isRecord } from '#config/guards'
import type { TranslationBatch, TranslationRequest } from '#i18n'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import { pathMatcher } from './content.ts'
import {
  type AppMessage,
  brokenTranslation,
  catalogFile,
  extractProject,
  syncCatalogs,
} from './index.ts'
import { pluralRule } from './plural.ts'
import { entryKey, type PoEntry, type PoFile, writeJsonCatalog, writePo } from './po.ts'
import { flag } from './report.ts'

type Options = NonNullable<ResolvedI18n['ai']>
type Provider = NonNullable<Options['provider']>
type Text = string | string[]
interface Item {
  message: AppMessage
  entry: PoEntry
  previous?: string[]
  request: TranslationRequest
}

function candidate(entry: PoEntry, previous?: string[]): boolean {
  if (entry.flags.includes('ai')) return false
  if (entry.msgstr.every((v) => !v)) return true
  // Only the exact carried-over text is eligible. Never send or replace a person's correction.
  return (
    !!previous &&
    entry.flags.includes('fuzzy') &&
    entry.msgstr.length === previous.length &&
    entry.msgstr.every((v, i) => v === previous[i])
  )
}

function check(
  item: Item,
  value: unknown,
  count: number,
  protect: ResolvedI18n['protect'],
  glossary?: Options['glossary'],
): string[] {
  const forms: unknown[] = Array.isArray(value) ? value : [value]
  const source = item.message
  const fail = (why: string): never => {
    throw new Error(`[fyrqo] ${source.references[0]}: invalid translation (${why})`)
  }
  if (forms.length !== (source.plural === undefined ? 1 : count)) fail('number of plural forms')
  const strings = forms.map((s) =>
    typeof s === 'string' && s.trim() ? s : fail('empty or non-text value'),
  )
  const problem = brokenTranslation(source, { ...item.entry, msgstr: strings }, protect)
  if (problem) fail(problem.startsWith('protected') ? problem : 'slots or markup')
  for (const [term, translation] of Object.entries(glossary ?? {})) {
    if (!source.msgid.includes(term) && !source.plural?.includes(term)) continue
    if (strings.some((text) => !text.includes(translation === false ? term : translation)))
      fail('glossary')
  }
  return strings
}

function batchFor(
  locale: string,
  from: string,
  items: Item[],
  ai: Options | undefined,
  categories: string[],
): TranslationBatch {
  return {
    locale,
    from,
    messages: items.map((i) => i.request),
    categories,
    ...(ai?.glossary ? { glossary: ai.glossary } : {}),
    ...(ai?.instructions ? { instructions: ai.instructions } : {}),
  }
}

async function send(
  root: string,
  provider: Provider,
  batch: TranslationBatch,
  signal: AbortSignal,
): Promise<unknown> {
  if (typeof provider === 'function') return provider(batch, { signal })
  const body = JSON.stringify(batch)
  if ('command' in provider) {
    if (!provider.command[0]) throw new Error('empty command')
    const child = Bun.spawn([...provider.command], {
      cwd: root,
      stdin: new Blob([body]),
      stdout: 'pipe',
      stderr: 'ignore',
      signal,
    })
    const text = await new Response(child.stdout).text()
    if ((await child.exited) !== 0) throw new Error('provider exited')
    return JSON.parse(text)
  }
  const url = new URL(provider.endpoint)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('invalid endpoint')
  const headers = new Headers({ 'content-type': 'application/json' })
  if (provider.tokenEnv) {
    const token = process.env[provider.tokenEnv]
    if (!token) throw new Error('missing private token')
    headers.set('Authorization', `Bearer ${token}`)
  }
  const response = await fetch(url, { method: 'POST', headers, body, signal, redirect: 'error' })
  if (!response.ok) throw new Error('provider request failed')
  return response.json()
}

async function request(
  root: string,
  provider: Provider,
  batch: TranslationBatch,
  ai: Options,
): Promise<unknown[]> {
  const retries = ai.retries ?? d.I18N_RETRIES
  for (let tries = 0; ; tries++) {
    const controller = new AbortController()
    const timeout = Promise.withResolvers<never>()
    const timer = setTimeout(() => {
      controller.abort()
      timeout.reject(new Error('timeout'))
    }, ai.timeoutMs ?? d.I18N_TIMEOUT_MS)
    let result: unknown
    try {
      result = await Promise.race([send(root, provider, batch, controller.signal), timeout.promise])
    } catch {
      if (tries >= retries)
        throw new Error(
          '[fyrqo] Draft provider failed. Check its configuration or retry to resume. Provider details withheld.',
        )
      await Bun.sleep(Math.min(d.I18N_RETRY_DELAY_MS * 2 ** tries, d.I18N_RETRY_MAX_MS))
      continue
    } finally {
      clearTimeout(timer)
    }
    if (
      !isRecord(result) ||
      !Array.isArray(result.translations) ||
      result.translations.length !== batch.messages.length
    )
      throw new Error('[fyrqo] Provider must return one translation per message in order')
    return result.translations
  }
}

function itemsFor(
  i18n: ResolvedI18n,
  locale: string,
  messages: AppMessage[],
  entries: PoEntry[],
  key: string | undefined,
): Item[] {
  const index = new Map(entries.map((e) => [entryKey(e), e]))
  const out: Item[] = []
  for (const message of messages) {
    const entry = index.get(message.key)
    if (
      !entry ||
      entry.obsolete ||
      locale === (message.lang ?? i18n.source) ||
      (key && key !== message.key)
    )
      continue
    const previous = entry.previous ? index.get(entryKey(entry.previous))?.msgstr : undefined
    const request: TranslationRequest = {
      id: message.msgid,
      notes: [...message.notes],
      references: [],
      ...(message.context ? { context: message.context } : {}),
      ...(message.plural ? { plural: message.plural } : {}),
    }
    out.push({ message, entry, ...(previous ? { previous } : {}), request })
  }
  return out
}

const review = (items: Item[]) =>
  items
    .filter((i) => i.entry.flags.some((f) => f === 'ai' || f === 'fuzzy'))
    .map(({ message: m, entry: e, previous }) => ({
      key: m.key,
      source: m.msgid,
      oldSource: e.previous?.msgid ?? null,
      previousTranslation: previous ?? null,
      proposal: e.msgstr,
      flags: e.flags,
      references: m.references,
    }))

function batches(
  items: Item[],
  options: Options | undefined,
  args: string[],
  make: (subset: Item[]) => TranslationBatch,
) {
  const maxMessages = Number(flag(args, '--max-messages') ?? Number.MAX_SAFE_INTEGER)
  const limit = Number(flag(args, '--max-tokens') ?? Number.MAX_SAFE_INTEGER)
  if (![limit, maxMessages].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new Error('Use positive integer message and token limits')
  const max = options?.batch?.maxMessages ?? d.I18N_BATCH
  const ceiling = options?.batch?.maxTokens ?? d.I18N_BATCH_TOKENS
  const estimate = (data: unknown) =>
    Math.ceil(new TextEncoder().encode(JSON.stringify(data)).length / 3)
  const overhead = estimate(make([]))
  let tokens = 0
  const groups: Item[][] = []
  let cost = 0
  for (const item of items.slice(0, maxMessages)) {
    const size = estimate(item.request) + estimate(item.request.id) * 2
    if (size + overhead > ceiling)
      throw new Error(
        `${item.message.references[0]}: increase i18n.ai.batch.maxTokens for this message`,
      )
    const group = groups.at(-1)
    const fresh = !group || group.length >= max || cost + size > ceiling
    const extra = size + (fresh ? overhead : 0)
    if (tokens + extra > limit) break
    if (fresh) {
      groups.push([item])
      cost = overhead
    } else group.push(item)
    tokens += extra
    cost += size
  }
  return { groups, tokens }
}

async function imported(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  locale: string,
  args: string[],
): Promise<Record<string, unknown>> {
  const path = flag(args, '--file')
  if (path) {
    const data: unknown = JSON.parse(readFileSync(resolve(config.root, path), 'utf8'))
    if (isRecord(data) && data.locale === locale && isRecord(data.messages)) return data.messages
    throw new Error('Expected a matching locale and messages object')
  }
  const store = i18n.ai?.store
  if (!store) throw new Error('Use --file <translations.json> or configure i18n.ai.store')
  const values = new Map<string, Text>()
  for (const key of await store.pending(locale)) {
    const value = await store.get(locale, key)
    if (value !== null) values.set(key, value)
  }
  return Object.fromEntries(values)
}

function validateDraftArgs(args: string[]) {
  const sub = args[0]
  const values = new Set(['--locale', '--service', '--root', '--key'])
  const flags = new Set(['--dry-run', '--json'])
  if (sub === 'review' || sub === 'approve') {
    flags.add('--all')
    if (sub === 'review') flags.add('--approve')
  } else {
    values.add('--max-messages')
    values.add('--max-tokens')
    if (sub !== 'translate') values.add('--file')
  }
  // A typo in --dry-run must never contact a provider or change a catalog.
  for (let i = 1; i < args.length; i++) {
    const arg = args[i] ?? ''
    if (flags.delete(arg)) continue
    if (!values.delete(arg))
      throw new Error(`[fyrqo] Unexpected or repeated option for ${sub}: ${arg}`)
    if (!args[++i] || args[i]?.startsWith('--')) throw new Error(`[fyrqo] ${arg} needs a value`)
  }
  if (args.includes('--key') && args.includes('--all')) throw new Error('Choose --key or --all')
}

/** Only explicitly approved, current translations may act as an intermediate source. */
function prepareSource(i18n: ResolvedI18n, from: string, file: PoFile | undefined, items: Item[]) {
  const entries = new Map(file?.entries.map((e) => [entryKey(e), e]))
  const categories = pluralRule(i18n.metadata[from]?.pluralLocale ?? from).categories
  for (const item of items) {
    if ((item.message.lang ?? i18n.source) === from) continue
    const e = entries.get(item.message.key)
    if (!e || e.obsolete || e.flags.includes('ai') || e.flags.includes('fuzzy'))
      throw new Error(
        `${item.message.references[0]} needs a reviewed ${from} translation before drafting`,
      )
    const forms = check(item, e.msgstr, categories.length, i18n.protect)
    const other = forms[categories.indexOf('other')] ?? forms[0] ?? ''
    item.request.id = forms[categories.indexOf('one')] ?? other
    if (item.message.plural) item.request.plural = other
  }
}

/** Validate an entire batch before checkpointing it. A subsequent invocation skips every saved translation. */
export async function drafts(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  args: string[],
  log: (s: string) => void,
) {
  validateDraftArgs(args)
  const locale = flag(args, '--locale')
  if (!locale || !i18n.locales.includes(locale))
    throw new Error(`Usage: fyrqo i18n ${args[0]} --locale <configured code>`)
  const ai = i18n.ai
  const { messages } = await extractProject(config, i18n)
  const synced = syncCatalogs(i18n, messages, false)
  const file = synced.find((f) => f.locale === locale)?.file
  if (!file) throw new Error(`No translation catalog for ${locale}`)
  const key = flag(args, '--key')
  const all = itemsFor(i18n, locale, messages, file.entries, key)
  if (key && !all.length) throw new Error('No current message has that key')
  const json = args.includes('--json')
  const dry = args.includes('--dry-run')
  const save = checkpoint(i18n, locale, file, dry)
  const categories = pluralRule(i18n.metadata[locale]?.pluralLocale ?? locale).categories
  if (args[0] === 'review' || args[0] === 'approve') {
    const list = review(all)
    if (args[0] === 'approve' || args.includes('--approve')) {
      if (!key && !args.includes('--all')) throw new Error('Choose a reviewed --key or --all')
      for (const item of all.filter(
        (i) => i.entry.flags.includes('ai') || i.entry.flags.includes('fuzzy'),
      )) {
        check(item, item.entry.msgstr, categories.length, i18n.protect, ai?.glossary)
        item.entry.flags = item.entry.flags.filter(
          (f) => f !== 'ai' && f !== 'fuzzy' && !f.startsWith('ai-model='),
        )
        delete item.entry.previous
      }
      if (list.length) save()
    }
    if (json) log(JSON.stringify({ locale, entries: list }))
    else
      for (const item of list)
        log(
          `${item.key}\n  ${item.oldSource ?? '—'} → ${item.source}\n  ${item.previousTranslation?.join(' / ') ?? '—'} → ${item.proposal.join(' / ')}`,
        )
    return
  }
  if (i18n.authored.includes(locale)) throw new Error(`${locale} is an authored locale`)
  const from = i18n.from[locale] ?? i18n.source
  const allow = ai?.include?.map(pathMatcher) ?? []
  const pulling = args[0] === 'pull' || args[0] === 'import'
  const eligible = all.filter(
    (i) =>
      candidate(i.entry, i.previous) &&
      (pulling ||
        (i.message.references.length > 0 &&
          i.message.references.every((r) => allow.some((test) => test(r.replace(/:\d+$/, '')))))),
  )
  if (!pulling && !allow.length)
    throw new Error('Set i18n.ai.include to the approved source globs before translating')
  if (!pulling) prepareSource(i18n, from, synced.find((s) => s.locale === from)?.file, eligible)
  const make = (subset: Item[]) => batchFor(locale, from, subset, ai, categories)
  const { groups, tokens } = batches(eligible, ai, args, make)
  const values = pulling && !dry ? await imported(config, i18n, locale, args) : undefined
  let written = 0
  if (!dry)
    for (const group of groups) {
      let data: unknown[]
      if (values)
        data = group.map((i) =>
          Object.hasOwn(values, i.message.key) ? values[i.message.key] : null,
        )
      else if (ai?.provider) data = await request(config.root, ai.provider, make(group), ai)
      else throw new Error('Set i18n.ai.provider or use --dry-run')
      const accepted = group.flatMap((item, index) =>
        data[index] === null
          ? []
          : [
              {
                item,
                forms: check(item, data[index], categories.length, i18n.protect, ai?.glossary),
              },
            ],
      )
      for (const { item, forms } of accepted) {
        item.entry.msgstr = forms
        item.entry.flags.push('ai')
        written++
      }
      if (accepted.length) save()
    }
  const count = groups.reduce((n, g) => n + g.length, 0)
  const result = {
    locale,
    dryRun: dry,
    eligible: eligible.length,
    selected: count,
    batches: groups.length,
    estimatedTokens: tokens,
    estimatedCost: ai?.costPerMillion !== undefined ? (tokens * ai.costPerMillion) / 1000000 : null,
    written,
  }
  log(
    json
      ? JSON.stringify(result)
      : `${locale}: ${count} messages in ${groups.length} batches, ~${tokens} tokens${result.estimatedCost === null ? '' : ` (~${result.estimatedCost.toFixed(4)})`}, ${written} drafts saved`,
  )
}

/** Keep the last successful batch and never clobber a simultaneous translator edit. */
function checkpoint(i18n: ResolvedI18n, locale: string, file: PoFile, dry: boolean) {
  const writeCatalog = () => (i18n.format === 'json' ? writeJsonCatalog(file) : writePo(file))
  const path = catalogFile(i18n, locale)
  const read = () => (existsSync(path) ? readFileSync(path, 'utf8') : undefined)
  let before = read()
  return () => {
    if (dry) return
    const text = writeCatalog()
    if (read() !== before)
      throw new Error('Catalog changed during translation. Rerun to resume with the edited file.')
    mkdirSync(dirname(path), { recursive: true })
    const temp = path + '.' + process.pid + '.tmp'
    writeFileSync(temp, text, { flag: 'wx' })
    try {
      renameSync(temp, path)
      before = text
    } finally {
      rmSync(temp, { force: true })
    }
  }
}
