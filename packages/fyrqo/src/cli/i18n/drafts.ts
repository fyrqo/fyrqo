/** Explicit, offline-first catalog drafting. No provider is created by a build or a request. */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import * as d from '#config/defaults-i18n'
import { isRecord } from '#config/guards'
import type { TranslationBatch, TranslationRequest, TranslationStore } from '#i18n'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import { catalogFile, catalogText, readText } from './catalog.ts'
import { pathMatcher } from './content.ts'
import { type AppMessage, brokenTranslation, extractProject, syncCatalogs } from './index.ts'
import { validSegment } from './paths.ts'
import { pluralRule } from './plural.ts'
import { entryKey, type PoEntry, type PoFile } from './po.ts'
import { flag } from './report.ts'
import { Paused, pause, reserve } from './usage.ts'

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
  if (entry.flags.includes('ai') || entry.flags.includes('rejected')) return false
  if (entry.msgstr.every((v) => !v)) return true
  // Only the exact carried-over text is eligible. Never send or replace a person's correction.
  return (
    !!previous &&
    entry.flags.includes('fuzzy') &&
    entry.msgstr.length === previous.length &&
    entry.msgstr.every((v, i) => v === previous[i])
  )
}

/** Finds words in every script, also in those that write no spaces. */
const words = new Intl.Segmenter('en', { granularity: 'word' })

/** Whether the message has this term as a word: "Pro" is not in "Profile". */
const hasTerm = (message: AppMessage, term: string): boolean =>
  [message.msgid, message.plural ?? ''].some((text) => {
    if (!text.includes(term)) return false
    const edges = new Set([text.length, ...Array.from(words.segment(text), (word) => word.index)])
    return [...edges].some((at) => text.startsWith(term, at) && edges.has(at + term.length))
  })

/** The glossary's translations that a proposal does without. It may be right: words are inflected, and move. */
const otherWords = ({ message, entry }: Item, glossary: Options['glossary'] = {}) =>
  Object.entries(glossary).flatMap(([term, translation]) =>
    translation !== false &&
    hasTerm(message, term) &&
    entry.msgstr.some((text) => !text.toLowerCase().includes(translation.toLowerCase()))
      ? [{ term, translation }]
      : [],
  )

/** One validation path for provider results, imported drafts and local edits. */
export function check(
  item: Pick<Item, 'message' | 'entry'>,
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
  if (item.entry.msgctxt === 'route' && strings.some((s) => !validSegment(s))) fail('route segment')
  for (const [term, translation] of Object.entries(glossary ?? {}))
    if (
      translation === false &&
      strings.some((text) => !text.includes(term)) &&
      hasTerm(source, term)
    )
      fail(`glossary: "${term}" stays as it is`)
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
      env: process.env,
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
  if (response.status === 429 || response.status === 503) {
    const retry = response.headers.get('retry-after')
    if (retry) {
      const ms = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
      if (Number.isFinite(ms) && ms > 0) throw new Paused(ms)
    }
  }
  if (!response.ok) throw new Error('provider request failed')
  return response.json()
}

async function request(
  config: ResolvedConfig,
  provider: Provider,
  batch: TranslationBatch,
  ai: Options,
  watch: boolean,
  signal?: AbortSignal,
): Promise<unknown[]> {
  const retries = ai.retries ?? d.I18N_RETRIES
  const tokens =
    estimate({ ...batch, messages: [] }) +
    batch.messages.reduce((sum, m) => sum + estimatedMessage(m), 0)
  for (let tries = 0; ; tries++) {
    signal?.throwIfAborted()
    let delay = reserve(config, ai, tokens)
    while (delay) {
      if (!watch) throw new Paused(delay)
      await pause(delay, signal)
      delay = reserve(config, ai, tokens)
    }
    const controller = new AbortController()
    const timeout = Promise.withResolvers<never>()
    const stop = () => timeout.reject(new Error('Translation job cancelled'))
    signal?.addEventListener('abort', stop, { once: true })
    const timer = setTimeout(() => {
      controller.abort()
      timeout.reject(new Error('timeout'))
    }, ai.timeoutMs ?? d.I18N_TIMEOUT_MS)
    let result: unknown
    try {
      const abort = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
      result = await Promise.race([send(config.root, provider, batch, abort), timeout.promise])
      signal?.throwIfAborted()
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof Paused && (!watch || tries >= retries)) throw error
      if (tries >= retries)
        throw new Error(
          '[fyrqo] Draft provider failed. Check its configuration or retry to resume. Provider details withheld.',
        )
      await pause(
        error instanceof Paused
          ? error.ms
          : Math.min(d.I18N_RETRY_DELAY_MS * 2 ** tries, d.I18N_RETRY_MAX_MS),
        signal,
      )
      continue
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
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

const review = (items: Item[], glossary: Options['glossary']) =>
  items
    .filter((i) => i.entry.flags.some((f) => f === 'ai' || f === 'fuzzy'))
    .map((item) => {
      const { message: m, entry: e, previous } = item
      return {
        key: m.key,
        source: m.msgid,
        oldSource: e.previous?.msgid ?? null,
        previousTranslation: previous ?? null,
        proposal: e.msgstr,
        flags: e.flags,
        references: m.references,
        glossary: otherWords(item, glossary),
      }
    })

const estimate = (data: unknown) =>
  Math.ceil(new TextEncoder().encode(JSON.stringify(data)).length / 3)
const estimatedMessage = (message: TranslationRequest) =>
  estimate(message) + estimate(message.id) * 2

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
  const overhead = estimate(make([]))
  let tokens = 0
  const groups: Item[][] = []
  let cost = 0
  for (const item of items.slice(0, maxMessages)) {
    const size = estimatedMessage(item.request)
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
    const data: unknown = JSON.parse(readText(resolve(config.root, path)))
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
  if (sub === 'translate') {
    flags.add('--watch')
    flags.add('--queued')
  }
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
  if (args.includes('--queued') && (args.includes('--watch') || args.includes('--dry-run')))
    throw new Error('A queued worker runs once. Use --dry-run or --watch without --queued.')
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

type Queue = NonNullable<TranslationStore['queue']>

async function completeBatch(
  group: Item[],
  batch: TranslationBatch,
  config: ResolvedConfig,
  i: ResolvedI18n,
  values: Record<string, unknown> | undefined,
  save: () => void,
  watch: boolean,
  queue?: Queue,
  signal?: AbortSignal,
): Promise<number> {
  const { locale } = batch
  const lease = await queue?.claim(
    locale,
    group.map((item) => item.message.key),
  )
  if (queue && !lease) return 0
  let finished = false
  try {
    let data: unknown[]
    if (values)
      data = group.map((item) =>
        Object.hasOwn(values, item.message.key) ? values[item.message.key] : null,
      )
    else if (i.ai?.provider) data = await request(config, i.ai.provider, batch, i.ai, watch, signal)
    else throw new Error('Set i18n.ai.provider or use --dry-run')
    const accepted = group.flatMap((item, index) =>
      data[index] === null
        ? []
        : [
            {
              item,
              forms: check(
                item,
                data[index],
                batch.categories?.length ?? 1,
                i.protect,
                i.ai?.glossary,
              ),
            },
          ],
    )
    if (queue && lease) {
      finished = await queue.finish(
        locale,
        lease,
        accepted.map(({ item, forms }) => ({
          key: item.message.key,
          value: item.message.plural === undefined ? (forms[0] ?? '') : forms,
        })),
      )
      if (!finished) throw new Error('Translation worker lease expired. The result was discarded.')
    } else if (accepted.length) {
      for (const { item, forms } of accepted) {
        item.entry.msgstr = forms
        item.entry.flags.push('ai')
      }
      save()
    }
    return accepted.length
  } finally {
    if (queue && lease && !finished) await queue.finish(locale, lease, [])
  }
}

/** Validate an entire batch before checkpointing it. A subsequent invocation skips every saved translation. */
export async function drafts(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  args: string[],
  log: (s: string) => void,
  signal?: AbortSignal,
  known?: AppMessage[],
) {
  validateDraftArgs(args)
  const locale = flag(args, '--locale')
  if (!locale || !i18n.locales.includes(locale))
    throw new Error(`Usage: fyrqo i18n ${args[0]} --locale <configured code>`)
  const ai = i18n.ai
  const messages = known ?? (await extractProject(config, i18n)).messages
  const catalog = (locale: string) =>
    syncCatalogs(i18n, messages, false, { locale, partial: false })[0]?.file
  const file = catalog(locale)
  if (!file) throw new Error(`No translation catalog for ${locale}`)
  const key = flag(args, '--key')
  const all = itemsFor(i18n, locale, messages, file.entries, key)
  if (key && !all.length) throw new Error('No current message has that key')
  const json = args.includes('--json')
  const dry = args.includes('--dry-run')
  const save = checkpoint(i18n, locale, file, dry)
  const categories = pluralRule(i18n.metadata[locale]?.pluralLocale ?? locale).categories
  if (args[0] === 'review' || args[0] === 'approve') {
    const list = review(all, ai?.glossary)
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
      for (const item of list) {
        log(
          `${item.key}\n  ${item.oldSource ?? '—'} → ${item.source}\n  ${item.previousTranslation?.join(' / ') ?? '—'} → ${item.proposal.join(' / ')}`,
        )
        for (const { term, translation } of item.glossary)
          log(`  glossary: "${term}" is "${translation}"`)
      }
    return
  }
  if (i18n.authored.includes(locale)) throw new Error(`${locale} is an authored locale`)
  const from = i18n.from[locale] ?? i18n.source
  const allow = ai?.include?.map(pathMatcher) ?? []
  const pulling = args[0] === 'pull' || args[0] === 'import'
  let eligible = all.filter(
    (i) =>
      candidate(i.entry, i.previous) &&
      (pulling ||
        (i.message.references.length > 0 &&
          i.message.references.every((r) => allow.some((test) => test(r.replace(/:\d+$/, '')))))),
  )
  if (!pulling && !allow.length)
    throw new Error('Set i18n.ai.include to the approved source globs before translating')
  const queue = args.includes('--queued') ? ai?.store?.queue : undefined
  if (args.includes('--queued') && !queue)
    throw new Error('Configure i18n.ai.store with queue support before --queued')
  if (queue) {
    const available = new Map(eligible.map((item) => [item.message.key, item]))
    eligible = [...new Set(await queue.waiting(locale))].flatMap((key) => available.get(key) ?? [])
  }
  if (!pulling)
    prepareSource(
      i18n,
      from,
      eligible.some((item) => (item.message.lang ?? i18n.source) !== from)
        ? catalog(from)
        : undefined,
      eligible,
    )
  const make = (subset: Item[]) => batchFor(locale, from, subset, ai, categories)
  const { groups, tokens } = batches(eligible, ai, args, make)
  const values = pulling && !dry ? await imported(config, i18n, locale, args) : undefined
  let written = 0
  if (!dry)
    for (const group of groups) {
      try {
        written += await completeBatch(
          group,
          make(group),
          config,
          i18n,
          values,
          save,
          args.includes('--watch'),
          queue,
          signal,
        )
      } catch (e) {
        if (!(e instanceof Paused)) throw e
        log(json ? JSON.stringify({ locale, written, retryAfterMs: e.ms }) : e.message)
        return
      }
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
export function checkpoint(i18n: ResolvedI18n, locale: string, file: PoFile, dry: boolean) {
  const path = catalogFile(i18n, locale)
  const read = () => (existsSync(path) ? readFileSync(path, 'utf8') : undefined)
  let before = read()
  return () => {
    if (dry) return
    const text = catalogText(i18n, file)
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
