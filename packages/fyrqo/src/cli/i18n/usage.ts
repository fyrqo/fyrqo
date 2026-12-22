/** A private, rolling usage ledger. Only timestamps and token estimates reach disk. */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import * as d from '#config/defaults-i18n'
import { isRecord } from '#config/guards'
import type { ResolvedConfig, ResolvedI18n } from '../config.ts'

type Limits = NonNullable<ResolvedI18n['ai']>
type Usage = { at: number; tokens: number }
const minute = 60_000
const hour = minute * 60
const day = hour * 24

function waitTime(rows: Usage[], options: Limits, now: number, tokens: number) {
  let delay = 0
  const periods: [number, number, number | undefined][] = [
    [
      minute,
      options.requestsPerMinute ?? d.I18N_REQUESTS_MINUTE,
      options.tokensPerMinute ?? d.I18N_TOKENS_MINUTE,
    ],
    [hour, options.requestsPerHour ?? d.I18N_REQUESTS_HOUR, undefined],
    [day, options.requestsPerDay ?? d.I18N_REQUESTS_DAY, options.tokensPerDay],
  ]
  for (const [window, requests, ceiling] of periods) {
    if (ceiling !== undefined && tokens > ceiling)
      throw new Error('One translation batch exceeds the token quota. Reduce ai.batch.maxTokens.')
    let sum = tokens
    let count = 1
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]
      if (!row || row.at + window <= now) break
      sum += row.tokens
      if (++count > requests || (ceiling !== undefined && sum > ceiling)) {
        delay = Math.max(delay, row.at + window - now)
        break
      }
    }
  }
  return delay
}

/** Reserve a single provider attempt atomically. Parallel CLI and dev processes share the app quota. */
export function reserve(
  config: ResolvedConfig,
  options: Limits,
  tokens: number,
  now = Date.now(),
): number {
  const dir = join(config.workDir, 'i18n', config.service?.name ?? '')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'usage.json')
  const lease = file + '.lock'
  try {
    writeFileSync(lease, '', { flag: 'wx' })
  } catch (error) {
    if (!isRecord(error) || error.code !== 'EEXIST') throw error
    const lock = statSync(lease, { throwIfNoEntry: false })
    if (lock && lock.mtimeMs + d.I18N_LEASE_MS < Date.now()) rmSync(lease, { force: true })
    return d.I18N_RETRY_DELAY_MS
  }
  const tmp = file + '.tmp'
  try {
    const data: unknown = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []
    if (!Array.isArray(data)) throw new Error('Invalid translation usage ledger')
    const rows: Usage[] = []
    for (const row of data) {
      if (
        !isRecord(row) ||
        typeof row.at !== 'number' ||
        typeof row.tokens !== 'number' ||
        row.tokens < 0
      )
        throw new Error('Invalid translation usage record')
      if (row.at + day > now) rows.push({ at: row.at, tokens: row.tokens })
    }
    const delay = waitTime(rows, options, now, tokens)
    if (delay) return delay
    rows.push({ at: now, tokens })
    writeFileSync(tmp, JSON.stringify(rows))
    renameSync(tmp, file)
    return 0
  } finally {
    rmSync(tmp, { force: true })
    rmSync(lease, { force: true })
  }
}

/** An existing quota or Retry-After window. Explicit watch jobs resume when the window expires. */
export class Paused extends Error {
  constructor(readonly ms: number) {
    super(`Translation quota reached. Resume in ${Math.ceil(ms / 1000)} s.`)
  }
}

/** Stop a pending quota wait when the dev server or the CLI closes. */
export function pause(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(new Error('Translation job cancelled'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', abort, { once: true })
  })
}
