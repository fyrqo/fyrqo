/**
 * Pages in a language nobody wrote them in (RFC 0059): `livePages()` is a hook that takes the sentences out of a
 * finished page, translates each once, keeps them, and puts them in. A reader never waits for a translator: until
 * there is a translation, the page shows its original.
 */
import {
  I18N_LIVE_BYTES,
  I18N_LIVE_EARLIER,
  I18N_LIVE_FAILURES,
  I18N_LIVE_LEASE,
  I18N_LIVE_MESSAGES,
  I18N_LIVE_RETRY,
  I18N_LIVE_RETRY_MAX,
  I18N_LIVE_SAVE_MS,
  I18N_TIMEOUT_MS,
} from '#config/defaults-i18n'
import { isRecord } from '#config/guards'
import { pathMatches } from '#config/selection'
import { escapeMessage, toHex, unescapeMessage } from '#config/text'
import type { KvStore } from '#data'
import type { TranslationProvider } from './ai.ts'
import { translateMarked } from './marks.ts'
import { hasSameTags, MARK, type PageText, pageTexts } from './page.ts'

/** A translator for live pages: a provider of catalogs is one too. */
export type LiveTranslator = TranslationProvider & {
  /** It keeps numbered tags (`<0>…</0>`) in their places. Others get plain sentences, and Fyrqo places the tags. */
  tags?: boolean
}

/** What `livePages` reads of a request. */
export interface LiveContext {
  request: Request
  url: URL
  locale: string
  route: { id: string | null }
  kv: KvStore
  platform: unknown
  defer(task: () => unknown): void
}

export interface LivePagesOptions {
  translator: LiveTranslator
  /**
   * For a `handle`: the routes whose pages are translated, by their ids (`/blog/[slug]`, `/products/**`). Leave out
   * pages with data of one visitor: their texts go to the translator and into the store.
   */
  pages?: readonly string[]
  /** The language of the texts without a `lang` of their own. Without it only elements with another `lang` are read. */
  from?: string
  /** Your own translations of whole texts, by language. They come before the translator's. */
  corrections?: Readonly<Record<string, Readonly<Record<string, string>>>>
  /** Terms for translators that take them. `false` keeps one as it is. */
  glossary?: Record<string, string | false>
  /** Another name begins anew, for example after a change of the translator. */
  namespace?: string
  /** Milliseconds a page waits for its translation. */
  wait?: number
  /** Lets search engines list translated pages. */
  index?: boolean
  /** Where translations are kept: `ctx.kv` unless given. */
  store?: (ctx: LiveContext) => Pick<KvStore, 'get' | 'set' | 'delete' | 'increment'>
  timeoutMs?: number
}

/** The translations of one version of a page, in the order of its texts, with the fingerprints of those. */
interface Kept {
  of: string[]
  to: (string | null)[]
}
const isKept = (value: unknown): value is Kept =>
  isRecord(value) &&
  Array.isArray(value.of) &&
  Array.isArray(value.to) &&
  value.of.length === value.to.length

const encoder = new TextEncoder()
const hash = async (...parts: readonly unknown[]): Promise<string> =>
  toHex(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(parts)))).slice(0, 32)

/** A `handle` of `src/hooks.ts`: it runs for every request, and looks at the listed pages alone. */
export type LiveHandle = <Context extends LiveContext>(input: {
  ctx: Context
  resolve: (ctx: Context) => Promise<Response>
}) => Promise<Response>
/** An `after` hook of a page or a layout: for that page, or those below the layout. */
export type LiveAfter = (input: { ctx: LiveContext; response: Response }) => Promise<Response>

/**
 * Translates pages into the language of the request: as a hook of a page or a layout, for those below it, or with
 * `pages` as the `handle` of `src/hooks.ts`.
 *
 *   export const after = [livePages({ translator: mozilla(), from: 'en' })]
 *   export const handle = livePages({ translator: mozilla(), pages: ['/blog/[slug]'], from: 'en' })
 */
export function livePages(options: LivePagesOptions & { pages: readonly string[] }): LiveHandle
export function livePages(options: LivePagesOptions & { pages?: never }): LiveAfter
export function livePages(options: LivePagesOptions): LiveHandle | LiveAfter {
  /** What this process is translating, by page. */
  const running = new Map<string, Promise<void>>()
  const translated = async (ctx: LiveContext, response: Response): Promise<Response> =>
    isPage(response) ? new LivePage(options, ctx, running, response).answer() : response
  const { pages } = options
  if (!pages) {
    const after: LiveAfter = ({ ctx, response }) => translated(ctx, response)
    return after
  }
  const handle: LiveHandle = async ({ ctx, resolve }) => {
    const response = await resolve(ctx)
    const { id } = ctx.route
    return id !== null && pages.some((p) => pathMatches(p, id))
      ? translated(ctx, response)
      : response
  }
  return handle
}

const isPage = (response: Response): boolean =>
  response.status === 200 &&
  !!response.body &&
  (response.headers.get('content-type') ?? '').startsWith('text/html')

class LivePage {
  private readonly store
  private readonly to: string
  constructor(
    private readonly options: LivePagesOptions,
    private readonly ctx: LiveContext,
    private readonly running: Map<string, Promise<void>>,
    private readonly response: Response,
  ) {
    this.store = options.store?.(ctx) ?? ctx.kv
    this.to = ctx.locale
  }

  async answer(): Promise<Response> {
    const { options, to, response, running } = this
    const html = await response.text()
    const page = pageTexts(html, { to, ...(options.from ? { from: options.from } : {}) })
    if (!page.texts.length) return new Response(html, response)
    const own = options.corrections?.[to] ?? {}
    // A text of ours needs no translator.
    const corrected = page.texts.map((t) => (Object.hasOwn(own, t.text) ? own[t.text] : undefined))
    const asked = page.texts.filter((_, i) => corrected[i] === undefined)
    const of = await Promise.all(asked.map((t) => this.fingerprint(t)))
    const key = `live:${await hash(of)}`
    let found = await this.read(key, of)
    if (found.includes(null)) {
      const work = running.get(key) ?? this.start(key, asked, of, found)
      if (options.wait && (await within(work, options.wait))) found = await this.read(key, of)
    }
    let next = 0
    const filled = corrected.map((text) => text ?? found[next++])
    return this.respond(page.fill(filled), !filled.includes(null))
  }

  private fingerprint({ text, lang }: PageText): Promise<string> {
    const { namespace = '', glossary } = this.options
    return hash(namespace, lang, this.to, text, glossary ?? null)
  }

  /** The translations of this version, or what its path had before: only what changed is missing then. */
  private async read(key: string, of: readonly string[]): Promise<(string | null)[]> {
    const same = await this.store.get(key)
    if (isKept(same) && same.of.length === of.length) return same.to
    const before = await this.store.get(await this.pathKey('of'))
    const older = typeof before === 'string' ? await this.store.get(before) : undefined
    const known = new Map(isKept(older) ? older.of.map((h, i) => [h, older.to[i] ?? null]) : [])
    return of.map((h) => known.get(h) ?? null)
  }
  /** What stands beside a page: its last version by its whole address, the work on it by its path. */
  private async pathKey(what: 'of' | 'busy' | 'failed'): Promise<string> {
    const { pathname, search } = this.ctx.url
    return `live:${what}:${await hash(this.options.namespace ?? '', this.to, pathname, what === 'of' ? search : '')}`
  }

  /** Translates after the answer, in one request of all that come. */
  private start(
    key: string,
    texts: readonly PageText[],
    of: string[],
    found: (string | null)[],
  ): Promise<void> {
    const work = this.translate(key, texts, of, [...found]).finally(() => this.running.delete(key))
    this.running.set(key, work)
    this.ctx.defer(() => work)
    return work
  }

  private async translate(
    key: string,
    texts: readonly PageText[],
    of: string[],
    to: (string | null)[],
  ): Promise<void> {
    const { store } = this
    const lease = await this.pathKey('busy')
    if (!(await this.claim(lease))) return
    // Another request may have brought it since this one looked.
    for (const [i, text] of (await this.read(key, of)).entries()) to[i] ??= text
    const failures = await this.pathKey('failed')
    const save = async () => {
      const pointer = await this.pathKey('of')
      const before = await store.get(pointer)
      await store.set(key, { of, to })
      await store.set(pointer, key)
      // A page whose text changes all the time leaves no more behind than a few days of it.
      if (typeof before !== 'string' || before === key) return
      const earlier = await store.get(before)
      if (isKept(earlier)) await store.set(before, earlier, { ttl: I18N_LIVE_EARLIER })
    }
    let saved = Date.now()
    let isNew = false
    try {
      if (!to.includes(null)) return void (await store.delete(lease))
      for (const batch of batches(texts, to)) {
        const answers = await this.ask(batch.flatMap((i) => texts.slice(i, i + 1)))
        batch.forEach((i, n) => {
          const answer = answers[n]
          if (answer === undefined) return
          to[i] = answer
          isNew = true
        })
        // A host may end the work of a long page: what is done counts.
        if (isNew && Date.now() - saved > I18N_LIVE_SAVE_MS) {
          await save()
          saved = Date.now()
          isNew = false
        }
      }
      if (isNew) await save()
      if (to.includes(null))
        throw new Error('The translator left texts out, or lost the tags in them')
      await store.delete(lease)
    } catch (e) {
      if (isNew) await save()
      const before = Number(await store.get(failures)) || 0
      await store.set(failures, before + 1, { ttl: I18N_LIVE_FAILURES })
      await store.set(lease, 1, {
        ttl: Math.min(I18N_LIVE_RETRY * 2 ** before, I18N_LIVE_RETRY_MAX),
      })
      throw new Error(`[fyrqo] A page of ${this.ctx.route.id} was not translated into ${this.to}`, {
        cause: e,
      })
    }
  }

  /** One request at a time translates a page; after a failure none does for a while. */
  private async claim(lease: string): Promise<boolean> {
    const { store } = this
    if (store.increment) return (await store.increment(lease, { ttl: I18N_LIVE_LEASE })) === 1
    if ((await store.get(lease)) !== null) return false
    await store.set(lease, 1, { ttl: I18N_LIVE_LEASE })
    return true
  }

  private async ask(texts: readonly PageText[]): Promise<(string | undefined)[]> {
    const { translator } = this.options
    const from = texts[0]?.lang ?? ''
    const words = (ids: readonly string[]) => this.send(from, ids)
    const marked = (t: PageText) => t.text.search(MARK) >= 0
    const first = await words(texts.filter((t) => translator.tags || !marked(t)).map((t) => t.text))
    let next = 0
    const out = texts.map((t) => {
      const text = translator.tags || !marked(t) ? first[next++]?.trim() : undefined
      return text && hasSameTags(t.text, text) ? text : undefined
    })
    const left = texts.filter((t, i) => out[i] === undefined && marked(t))
    const placed = await translateMarked(left, words)
    return out.map((text, i) => {
      const t = texts[i]
      return text ?? (t && left.includes(t) ? placed[left.indexOf(t)] : undefined)
    })
  }

  private async send(from: string, ids: readonly string[]): Promise<(string | null)[]> {
    if (!ids.length) return []
    const asked = [...new Set(ids)]
    const { translator, glossary, timeoutMs = I18N_TIMEOUT_MS } = this.options
    const { translations } = await translator(
      {
        from,
        locale: this.to,
        messages: asked.map((id) => ({
          id: translator.tags ? id : unescapeMessage(id),
          notes: [],
          references: [],
        })),
        ...(glossary ? { glossary } : {}),
      },
      { signal: AbortSignal.timeout(timeoutMs), platform: this.ctx.platform },
    )
    if (!Array.isArray(translations) || translations.length !== asked.length)
      throw new Error('The translator answered with another number of texts')
    const found = new Map(asked.map((id, i) => [id, translations[i]]))
    return ids.map((id) => {
      const text = found.get(id)
      if (typeof text !== 'string') return null
      return translator.tags ? text : escapeMessage(text)
    })
  }

  private respond(html: string, isWhole: boolean): Response {
    const headers = new Headers(this.response.headers)
    headers.delete('content-length')
    headers.delete('etag')
    if (!this.options.index) headers.append('x-robots-tag', 'noindex')
    // No cache holds on to a page that shows its original only until the translation is there.
    if (!isWhole) {
      for (const name of ['cdn-cache-control', 'cloudflare-cdn-cache-control', 'surrogate-control'])
        headers.delete(name)
      if (!/private|no-store/.test(headers.get('cache-control') ?? ''))
        headers.set('cache-control', 'no-cache')
    }
    return new Response(html, { status: 200, headers })
  }
}

/** The texts without a translation in batches of one language, each text once. */
function* batches(texts: readonly PageText[], to: readonly (string | null)[]) {
  const byLang = new Map<string, number[]>()
  texts.forEach(({ lang }, i) => {
    if (to[i] !== null) return
    const same = byLang.get(lang)
    if (same) same.push(i)
    else byLang.set(lang, [i])
  })
  for (const all of byLang.values()) {
    let batch: number[] = []
    let bytes = 0
    for (const i of all) {
      const size = texts[i]?.text.length ?? 0
      if (batch.length && (batch.length >= I18N_LIVE_MESSAGES || bytes + size > I18N_LIVE_BYTES)) {
        yield batch
        batch = []
        bytes = 0
      }
      batch.push(i)
      bytes += size
    }
    if (batch.length) yield batch
  }
}

/** Whether the work ends well within `ms`. */
async function within(work: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((ok) => {
    timer = setTimeout(() => ok(false), ms)
  })
  const ended = work.then(
    () => true,
    () => true,
  )
  return Promise.race([ended, late]).finally(() => clearTimeout(timer))
}
