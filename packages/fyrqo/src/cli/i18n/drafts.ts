/** Explicit, offline-first catalog drafting. No provider is created by a build or a request. */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import * as d from '#config/defaults-i18n'
import { isRecord } from '#config/guards'
import type { TranslationBatch, TranslationRequest, TranslationStore } from '#i18n'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'
import { askAgent } from './agent.ts'
import { catalogFile, catalogText, readCatalog, readText } from './catalog.ts'
import { pathMatcher } from './content.ts'
import { type AppMessage, brokenTranslation, extractProject, syncCatalogs, TOKEN } from './index.ts'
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
const inWord = /[\p{L}\p{M}\p{N}_]/u

/** A message as it reads: no tags, a space for each slot, and one spelling of a letter with an accent. */
const asRead = (text: string): string =>
  text
    .replace(TOKEN, (token, slot, tag) => (slot ? ' ' : tag ? '' : token.slice(1)))
    .normalize('NFC')

/** Whether the message has this term as a word: "Pro" is in "Pro's", not in "Profile". */
const hasTerm = (message: AppMessage, term: string): boolean =>
  [message.msgid, message.plural ?? ''].map(asRead).some((text) => {
    const wanted = term.normalize('NFC')
    if (!text.includes(wanted)) return false
    const starts = new Set(Array.from(words.segment(text), (word) => word.index))
    const edge = (at: number) =>
      starts.has(at) || !inWord.test(text[at - 1] ?? '') || !inWord.test(text[at] ?? '')
    for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1))
      if (edge(at) && edge(at + wanted.length)) return true
    return false
  })

/** Whether a form of the translation does without these words. */
const lacks = (forms: string[], wanted: string, spelling = (text: string) => text): boolean =>
  forms.some((text) => !spelling(asRead(text)).includes(spelling(wanted.normalize('NFC'))))

/** The glossary's translations that a proposal does without. It may be right: words are inflected, and move. */
const otherWords = ({ message, entry }: Item, glossary: Options['glossary'] = {}) =>
  Object.entries(glossary).flatMap(([term, translation]) =>
    translation !== false &&
    hasTerm(message, term) &&
    lacks(entry.msgstr, translation, (text) => text.toLowerCase())
      ? [{ term, translation }]
      : [],
  )

const isText = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

/** The forms of a translation, or why its message cannot take it. */
function examine(
  item: Pick<Item, 'message' | 'entry'>,
  value: unknown,
  count: number,
  protect: ResolvedI18n['protect'],
  glossary: Options['glossary'] = {},
): string[] | string {
  const forms: unknown[] = Array.isArray(value) ? value : [value]
  const source = item.message
  if (forms.length !== (source.plural === undefined ? 1 : count)) return 'number of plural forms'
  if (!forms.every(isText)) return 'empty or non-text value'
  const problem = brokenTranslation(source, { ...item.entry, msgstr: forms }, protect)
  if (problem) return problem.startsWith('protected') ? problem : 'slots or markup'
  if (item.entry.msgctxt === 'route' && !forms.every(validSegment)) return 'route segment'
  for (const [term, translation] of Object.entries(glossary))
    if (translation === false && lacks(forms, term) && hasTerm(source, term))
      return `glossary: "${term}" stays as it is`
  return forms
}

interface Refused {
  message: AppMessage
  why: string
}

/** Translations that their messages cannot take: a person has to look at them. */
export class Refusal extends Error {
  constructor(
    readonly refused: readonly Refused[],
    title = 'Invalid translation',
    advice = '',
  ) {
    const lines = refused.map(
      ({ message: m, why }) => `  ${m.references[0]} ${JSON.stringify(m.msgid)} (${why})`,
    )
    super([`[fyrqo] ${title}:`, ...lines, ...(advice ? [advice] : [])].join('\n'))
  }
}

/** One validation path for provider results, imported drafts and local edits. */
export function check(...[item, ...rest]: Parameters<typeof examine>): string[] {
  const forms = examine(item, ...rest)
  if (typeof forms === 'string') throw new Refusal([{ message: item.message, why: forms }])
  return forms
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
  if ('agent' in provider) return askAgent(provider, batch, signal)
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
    const timer = setTimeout(
      () => {
        controller.abort()
        timeout.reject(new Error('timeout'))
      },
      ai.timeoutMs ?? ('agent' in provider ? d.I18N_AGENT_TIMEOUT_MS : d.I18N_TIMEOUT_MS),
    )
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
    if (!isRecord(result) || !Array.isArray(result.translations))
      throw new Error('[fyrqo] Provider must return { translations }, one per message in order.')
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
  /** What the run has spent of its limit. */
  spent = 0,
  /** Messages in a request, where the provider lost count of more. */
  most = Number.MAX_SAFE_INTEGER,
) {
  const maxMessages = Number(flag(args, '--max-messages') ?? Number.MAX_SAFE_INTEGER)
  const limit = Number(flag(args, '--max-tokens') ?? Number.MAX_SAFE_INTEGER)
  if (![limit, maxMessages].every((n) => Number.isSafeInteger(n) && n > 0))
    throw new Error('Use positive integer message and token limits')
  const max = Math.min(options?.batch?.maxMessages ?? d.I18N_BATCH, most)
  const ceiling = options?.batch?.maxTokens ?? d.I18N_BATCH_TOKENS
  const overhead = estimate(make([]))
  let tokens = spent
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

interface Draft {
  item: Item
  forms: string[]
}

/** One run for a locale: what it asks, and where the answers go. */
interface Job {
  config: ResolvedConfig
  i18n: ResolvedI18n
  locale: string
  make: (items: Item[]) => TranslationBatch
  /** The next requests for these messages, within the limits of the run and with `most` messages each. */
  plan: (items: Item[], most?: number) => Item[][]
  /** Texts that are there already, by message key: nobody is asked. */
  values: Record<string, unknown> | undefined
  save: (drafts: Draft[]) => number
  watch: boolean
  queue: Queue | undefined
  signal: AbortSignal | undefined
}

async function answers(job: Job, group: Item[], batch: TranslationBatch): Promise<unknown[]> {
  const { config, i18n, values, watch, signal } = job
  if (values)
    return group.map(({ message: m }) => (Object.hasOwn(values, m.key) ? values[m.key] : null))
  if (!i18n.ai?.provider) throw new Error('Set i18n.ai.provider or use --dry-run')
  return request(config, i18n.ai.provider, batch, i18n.ai, watch, signal)
}

interface Open extends Refused {
  item: Item
  /** Set where the provider lost count of its texts: how many messages the next request has at most. */
  most?: number
}

/** Each answer counts alone: a wrong one costs no other message its translation. */
async function completeBatch(job: Job, group: Item[], refused: Open[]) {
  const { i18n, locale, queue } = job
  const lease = await queue?.claim(
    locale,
    group.map((item) => item.message.key),
  )
  if (queue && !lease) return 0
  let finished = false
  try {
    const batch = job.make(group)
    const drafts: Draft[] = []
    const texts = await answers(job, group, batch)
    // Too few or too many: nobody knows which text is whose, so none is taken.
    const lost = texts.length !== group.length
    const why = `${texts.length} translations for ${group.length} messages`
    const most = Math.ceil(group.length / 2)
    if (lost) refused.push(...group.map((item) => ({ item, message: item.message, why, most })))
    for (const [index, value] of lost ? [] : texts.entries()) {
      const item = group[index]
      if (!item || value === null) continue
      const count = batch.categories?.length ?? 1
      const forms = examine(item, value, count, i18n.protect, i18n.ai?.glossary)
      if (typeof forms === 'string') refused.push({ item, message: item.message, why: forms })
      else drafts.push({ item, forms })
    }
    if (!queue || !lease) return job.save(drafts)
    finished = await queue.finish(
      locale,
      lease,
      drafts.map(({ item, forms }) => ({
        key: item.message.key,
        value: item.message.plural === undefined ? (forms[0] ?? '') : forms,
      })),
    )
    if (!finished) throw new Error('Translation worker lease expired. The result was discarded.')
    return drafts.length
  } finally {
    if (queue && lease && !finished) await queue.finish(locale, lease, [])
  }
}

/** Asks for every message once, then again for the refused ones alone, while that helps. */
async function completeAll(job: Job, groups: Item[][], done: (written: number) => void) {
  const retries = job.values ? 0 : (job.i18n.ai?.retries ?? d.I18N_RETRIES)
  let refused: Open[] = []
  for (let tries = 0, open = groups; open.length; tries++) {
    const asked = new Set(open.flat())
    const before = refused.length
    refused = refused.filter((r) => !asked.has(r.item))
    for (const group of open) done(await completeBatch(job, group, refused))
    // No answer fits some messages: each further try would cost the same.
    const helps = tries === 0 || refused.length < before
    const most = Math.min(...refused.flatMap((r) => r.most ?? []))
    const next = refused.map((r) => r.item)
    open = helps && tries < retries ? job.plan(next, most) : []
  }
  return refused
}

function localeOf(args: string[], i18n: ResolvedI18n): string {
  const locale = flag(args, '--locale')
  if (locale && i18n.locales.includes(locale)) return locale
  throw new Error(`Usage: fyrqo i18n ${args[0]} --locale <configured code>`)
}

/** The messages of files that may be sent. */
function approvedSources(items: Item[], i18n: ResolvedI18n): Item[] {
  const allow = i18n.ai?.include?.map(pathMatcher) ?? []
  if (!allow.length)
    throw new Error('Set i18n.ai.include to the approved source globs before translating')
  const allowed = (ref: string) => allow.some((test) => test(ref.replace(/:\d+$/, '')))
  return items.filter(
    ({ message: { references } }) => references.length > 0 && references.every(allowed),
  )
}

/** Takes over every translation that waits for a person, if all of them are valid. */
function approve(all: Item[], forms: number, i18n: ResolvedI18n) {
  for (const item of all) {
    const { entry } = item
    if (!entry.flags.includes('ai') && !entry.flags.includes('fuzzy')) continue
    check(item, entry.msgstr, forms, i18n.protect, i18n.ai?.glossary)
    entry.flags = entry.flags.filter(
      (f) => f !== 'ai' && f !== 'fuzzy' && !f.startsWith('ai-model='),
    )
    delete entry.previous
  }
}

function show(item: ReturnType<typeof review>[number], log: (s: string) => void) {
  log(
    `${item.key}\n  ${item.oldSource ?? '—'} → ${item.source}\n  ${item.previousTranslation?.join(' / ') ?? '—'} → ${item.proposal.join(' / ')}`,
  )
  for (const { term, translation } of item.glossary)
    log(`  glossary: "${term}" is "${translation}"`)
}

/** The end of a run that leaves messages without a translation: how many, and what to do about them. */
function leftOpen(refused: Open[], locale: string, file: string, pulling: boolean): Refusal {
  const smaller = refused.some((r) => r.most)
    ? ' Fewer messages in a request can help (`i18n.ai.batch.maxMessages`).'
    : ''
  return new Refusal(
    refused,
    `${locale}: ${refused.length} message${refused.length === 1 ? '' : 's'} got no valid translation`,
    pulling
      ? 'Correct them and import them again.'
      : `Translate them in ${file}, or run the command again.${smaller}`,
  )
}

/** Saves each valid answer as it comes. A subsequent invocation skips every saved translation. */
export async function drafts(
  config: ResolvedConfig,
  i18n: ResolvedI18n,
  args: string[],
  log: (s: string) => void,
  /** For runs in the background: the messages of the build, and those that are not asked again. */
  dev: { signal?: AbortSignal; messages?: AppMessage[]; skip?: (m: AppMessage) => boolean } = {},
) {
  validateDraftArgs(args)
  const json = args.includes('--json')
  const dry = args.includes('--dry-run')
  const locale = localeOf(args, i18n)
  const ai = i18n.ai
  const messages = dev.messages ?? (await extractProject(config, i18n)).messages
  const catalog = (locale: string) =>
    syncCatalogs(i18n, messages, false, { locale, partial: false })[0]?.file
  const file = catalog(locale)
  if (!file) throw new Error(`No translation catalog for ${locale}`)
  // Both know the file as it was read here.
  const stage = draftWriter(i18n, locale, file)
  const save = checkpoint(i18n, locale, file, dry)
  const key = flag(args, '--key')
  const all = itemsFor(i18n, locale, messages, file.entries, key)
  if (key && !all.length) throw new Error('No current message has that key')
  const categories = pluralRule(i18n.metadata[locale]?.pluralLocale ?? locale).categories
  if (args[0] === 'review' || args[0] === 'approve') {
    const list = review(all, ai?.glossary)
    if (args[0] === 'approve' || args.includes('--approve')) {
      if (!key && !args.includes('--all')) throw new Error('Choose a reviewed --key or --all')
      approve(all, categories.length, i18n)
      if (list.length) save()
    }
    if (json) log(JSON.stringify({ locale, entries: list }))
    else for (const item of list) show(item, log)
    return
  }
  if (i18n.authored.includes(locale)) throw new Error(`${locale} is an authored locale`)
  const from = i18n.from[locale] ?? i18n.source
  const pulling = args[0] === 'pull' || args[0] === 'import'
  const waiting = all.filter((i) => candidate(i.entry, i.previous) && !dev.skip?.(i.message))
  let eligible = pulling ? waiting : approvedSources(waiting, i18n)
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
  let spent = tokens
  let written = 0
  let refused: Open[] = []
  if (!dry) {
    const job: Job = {
      config,
      i18n,
      locale,
      make,
      plan(items, most) {
        const next = batches(items, ai, args, make, spent, most)
        spent = next.tokens
        return next.groups
      },
      values: pulling ? await imported(config, i18n, locale, args) : undefined,
      save: stage,
      watch: args.includes('--watch'),
      queue,
      signal: dev.signal,
    }
    try {
      refused = await completeAll(job, groups, (n) => {
        written += n
      })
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
    estimatedTokens: spent,
    estimatedCost: ai?.costPerMillion !== undefined ? (spent * ai.costPerMillion) / 1000000 : null,
    written,
    refused: refused.map((r) => ({
      key: r.message.key,
      references: r.message.references,
      reason: r.why,
    })),
  }
  log(
    json
      ? JSON.stringify(result)
      : `${locale}: ${count} messages in ${groups.length} batches, ~${spent} tokens${result.estimatedCost === null ? '' : ` (~${result.estimatedCost.toFixed(4)})`}, ${written} drafts saved`,
  )
  if (refused.length)
    throw leftOpen(refused, locale, relative(config.root, catalogFile(i18n, locale)), pulling)
}

const onDisk = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined)

/** A reader sees the old file or the new one, never a half. */
function replaceFile(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true })
  const temp = path + '.' + process.pid + '.tmp'
  try {
    writeFileSync(temp, text, { flag: 'wx' })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
}

/** Whether nobody has translated or flagged the entry since it was sent. */
function asSent(now: PoEntry, sent: PoEntry): boolean {
  const state = (e: PoEntry) =>
    JSON.stringify([e.msgid_plural, e.flags, e.msgstr.some(Boolean) ? e.msgstr : null])
  return !now.obsolete && state(now) === state(sent)
}

/**
 * Adds drafts to the catalog as it stands on disk by then: a build moves its references and a person edits it while the
 * provider works. A draft goes where its entry is as it was sent; what others wrote stays.
 */
function draftWriter(i18n: ResolvedI18n, locale: string, file: PoFile) {
  const path = catalogFile(i18n, locale)
  const known = new Set(readCatalog(i18n, locale).entries.map(entryKey))
  let before = onDisk(path)
  let current = file
  return (drafts: Draft[]): number => {
    if (onDisk(path) !== before) current = readCatalog(i18n, locale)
    const entries = new Map(current.entries.map((e) => [entryKey(e), e]))
    let written = 0
    for (const { item, forms } of drafts) {
      const key = entryKey(item.entry)
      let entry = entries.get(key)
      if (!entry && !known.has(key)) {
        // No build has written this message yet.
        entry = { ...item.entry }
        current.entries.push(entry)
      }
      if (!entry || !asSent(entry, item.entry)) continue
      entry.msgstr = forms
      entry.flags = [...entry.flags, 'ai']
      written++
    }
    if (written) {
      before = catalogText(i18n, current)
      replaceFile(path, before)
    }
    return written
  }
}

/** Saves a review. One that changed meanwhile is refused: its person has seen another text. */
export function checkpoint(i18n: ResolvedI18n, locale: string, file: PoFile, dry: boolean) {
  const path = catalogFile(i18n, locale)
  const before = onDisk(path)
  return () => {
    if (dry) return
    if (onDisk(path) !== before)
      throw new Error('Catalog changed during translation. Rerun to resume with the edited file.')
    replaceFile(path, catalogText(i18n, file))
  }
}
