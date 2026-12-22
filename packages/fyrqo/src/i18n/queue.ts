import { I18N_DYNAMIC_BYTES, I18N_LEASE_MS, I18N_TIMEOUT_MS } from '#config/defaults-i18n'
import { isRecord } from '#config/guards'
import { toHex } from '#config/text'
import type { KvStore } from '#data'
import type { TranslationProvider, TranslationStore } from './ai.ts'

type Text = string | string[]
type Storage = {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}
type Row = {
  key: string
  hits: number
  recent: number
  value?: Text
  lease?: string
  until?: number
}
const validText = (v: unknown): v is Text =>
  typeof v === 'string' || (Array.isArray(v) && v.every((s) => typeof s === 'string'))

/** Serialize one process's read/modify/write cycles, even after a failed write. */
function serialLock() {
  let current = Promise.resolve()
  return function serial<T>(_key: string, run: () => Promise<T>) {
    const work = current.then(run)
    current = work.then(
      () => {},
      () => {},
    )
    return work
  }
}

/** A staging store for one app and catalog revision. Use a distributed lock for multi-process KV writers. */
export function translationStore(options: {
  namespace: string
  keys: Readonly<Record<string, readonly string[]>>
  kv: Storage
  lock?: <T>(key: string, work: (transaction?: Storage) => Promise<T>) => Promise<T>
  leaseMs?: number
}): Required<TranslationStore> {
  const leaseMs = options.leaseMs ?? I18N_LEASE_MS
  if (!options.namespace || !Number.isSafeInteger(leaseMs) || leaseMs < 1)
    throw new Error('Expected a translation namespace and positive lease duration')
  const catalogs = new Map(
    Object.entries(options.keys).map(([locale, keys]) => [locale, new Set(keys)]),
  )
  const lock = options.lock ?? serialLock()
  const name = (locale: string) => `${options.namespace}:translations:${locale}`
  async function read(locale: string, kv = options.kv) {
    const known = catalogs.get(locale)
    if (!known) throw new Error('Unknown translation locale')
    const stored = await kv.get(name(locale))
    const rows: Row[] = []
    if (stored === null) return rows
    if (!Array.isArray(stored)) throw new Error('Invalid translation store')
    for (const row of stored) {
      if (
        !isRecord(row) ||
        typeof row.key !== 'string' ||
        typeof row.hits !== 'number' ||
        typeof row.recent !== 'number'
      )
        throw new Error('Invalid translation row')
      if (known.has(row.key))
        rows.push({
          key: row.key,
          hits: row.hits,
          recent: row.recent,
          ...(validText(row.value) ? { value: row.value } : {}),
          ...(typeof row.lease === 'string' &&
          typeof row.until === 'number' &&
          row.until > Date.now()
            ? { lease: row.lease, until: row.until }
            : {}),
        })
    }
    return rows
  }
  function edit<T>(locale: string, change: (rows: Row[]) => T) {
    const key = name(locale)
    return lock(key, async (kv: Storage = options.kv) => {
      const rows = await read(locale, kv)
      const result = change(rows)
      if (result !== false && result !== null) await kv.set(key, rows)
      return result
    })
  }
  async function record(locale: string, key: string, value?: Text) {
    const known = catalogs.get(locale)
    if (!known) throw new Error('Unknown translation locale')
    if (!known.has(key)) throw new Error('Unknown translation key')
    await edit(locale, (rows) => {
      let row = rows.find((r) => r.key === key)
      if (row?.value !== undefined && value === undefined) return false
      if (!row) {
        row = { key, hits: 0, recent: 0 }
        rows.push(row)
      }
      if (value !== undefined) {
        row.value = value
        delete row.lease
        delete row.until
      } else {
        row.hits++
        row.recent = Date.now()
      }
      return true
    })
  }
  const eligible = (r: Row) => r.value === undefined && !r.lease
  return {
    get: async (locale, key) => (await read(locale)).find((r) => r.key === key)?.value ?? null,
    set: record,
    pending: async (locale) =>
      (await read(locale)).filter((r) => r.value !== undefined).map((r) => r.key),
    queue: {
      request: (locale, key) => record(locale, key),
      waiting: async (locale) =>
        (await read(locale))
          .filter(eligible)
          .sort((a, b) => b.hits - a.hits || b.recent - a.recent)
          .map((r) => r.key),
      claim: (locale, keys) =>
        edit(locale, (rows) => {
          const wanted = new Set(keys)
          const batch = rows.filter((r) => wanted.has(r.key) && eligible(r))
          if (!keys.length || batch.length !== keys.length) return null
          const lease = crypto.randomUUID()
          const until = Date.now() + leaseMs
          for (const row of batch) Object.assign(row, { lease, until })
          return lease
        }),
      finish: (locale, lease, results) =>
        edit(locale, (rows) => {
          const batch = rows.filter((r) => lease && r.lease === lease)
          const values = new Map(results.map((r) => [r.key, r.value]))
          if (!batch.length || results.some((r) => !batch.some((b) => b.key === r.key)))
            return false
          for (const row of batch) {
            const value = values.get(row.key)
            if (value !== undefined) row.value = value
            delete row.lease
            delete row.until
          }
          return true
        }),
    },
  }
}

/** Explicitly translate one dynamic string on a trusted server. The caller chooses the provider and optional private cache. */
export async function translate(
  text: string,
  options: {
    from: string
    to: string
    provider: TranslationProvider
    maxBytes?: number
    timeoutMs?: number
    signal?: AbortSignal
    cache?: Pick<KvStore, 'get' | 'set'>
    namespace?: string
  },
): Promise<string> {
  if (!text || options.from === options.to) return text
  const bytes = new TextEncoder().encode(text)
  const max = options.maxBytes ?? I18N_DYNAMIC_BYTES
  if (!Number.isSafeInteger(max) || bytes.length > max)
    throw new Error('Dynamic translation exceeds maxBytes')
  options.signal?.throwIfAborted()
  const key = options.cache
    ? 'translation:' +
      toHex(
        await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(
            JSON.stringify([options.namespace ?? '', options.from, options.to, text]),
          ),
        ),
      )
    : ''
  const hit = await options.cache?.get(key)
  if (typeof hit === 'string') return hit
  const timeout = AbortSignal.timeout(options.timeoutMs ?? I18N_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<never>()
  const stop = () => cancelled.reject(new Error('Dynamic translation timed out or was cancelled'))
  signal.addEventListener('abort', stop, { once: true })
  const result = await Promise.race([
    Promise.resolve().then(() =>
      options.provider(
        {
          from: options.from,
          locale: options.to,
          messages: [{ id: text, references: [], notes: [] }],
        },
        { signal },
      ),
    ),
    cancelled.promise,
  ]).finally(() => signal.removeEventListener('abort', stop))
  signal.throwIfAborted()
  const value = result.translations[0]
  if (result.translations.length !== 1 || typeof value !== 'string' || !value.trim())
    throw new Error('Expected a single translated string')
  await options.cache?.set(key, value)
  return value
}
