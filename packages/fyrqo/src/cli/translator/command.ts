/**
 * `fyrqo translator`: a translation server with Mozilla's models, for `mozilla()` of `fyrqo/i18n`.
 *
 *   POST /translate  { "from": "en", "to": "de", "texts": ["Free for <0>all</0>."] }  →  { "texts": ["…"] }
 *   GET  /languages  { "from": [...], "to": [...] }
 *   GET  /health     200 when it can work
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SERVER_RESERVE } from '#config/defaults'
import { I18N_MOZILLA_KEY } from '#config/defaults-i18n'
import {
  TRANSLATOR_BODY,
  TRANSLATOR_PORT,
  TRANSLATOR_WORKER_MEMORY,
} from '#config/defaults-translator'
import { isRecord } from '#config/guards'
import { sameSecret } from '#config/text'
import { hostCapacity } from '../resource-host.ts'
import { ModelStore } from './models.ts'
import { Overloaded, TranslatorPool } from './pool.ts'

export interface TranslatorOptions {
  port: number
  host: string
  /** Needed on any address but this machine's own. */
  key?: string
  /** Where the models are kept. */
  folder: string
  workers: number
  /** Languages whose models are there before the first request. */
  languages: string[]
  /** Fetches the models and ends: for the build of an image. */
  fetchOnly: boolean
}

const LOOPBACK = /^(?:localhost|127\.[\d.]+|::1)$/

/** As many workers as processors and memory allow, with a part of both left for others. */
const workersFor = ({ cpu, memory }: { cpu: number; memory: number }): number => {
  const share = 1 - SERVER_RESERVE
  return Math.max(
    1,
    Math.min(Math.round(cpu * share), Math.floor((memory * share) / TRANSLATOR_WORKER_MEMORY)),
  )
}

/** Reads the arguments of `fyrqo translator`. */
export function translatorOptions(
  args: readonly string[],
  env: Record<string, string | undefined>,
  machine: { cpu: number; memory: number },
): TranslatorOptions {
  const value = (name: string): string | undefined => {
    const at = args.indexOf(name)
    if (at < 0) return undefined
    const next = args[at + 1]
    if (!next || next.startsWith('--')) throw new Error(`${name} needs a value`)
    return next
  }
  const number = (name: string, or: number, most: number): number => {
    const text = value(name)
    if (text === undefined) return or
    const n = Number(text)
    if (!Number.isSafeInteger(n) || n < 1 || n > most)
      throw new Error(`${name} is not such a number: ${text}`)
    return n
  }
  const known = ['--port', '--host', '--folder', '--workers', '--languages', '--fetch-only']
  const unknown = args.find((a) => a.startsWith('--') && !known.includes(a))
  if (unknown) throw new Error(`Unknown option ${unknown}. It has ${known.join(', ')}`)
  const host = value('--host') ?? '127.0.0.1'
  const key = env[I18N_MOZILLA_KEY]
  const fetchOnly = args.includes('--fetch-only')
  if (!key && !LOOPBACK.test(host) && !fetchOnly)
    throw new Error(
      `Set ${I18N_MOZILLA_KEY} to a long random text first: on ${host} everybody could use this server`,
    )
  return {
    port: number('--port', TRANSLATOR_PORT, 65_535),
    host,
    ...(key ? { key } : {}),
    folder:
      value('--folder') ??
      join(env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'fyrqo', 'translator'),
    workers: number('--workers', workersFor(machine), 1024),
    languages: (value('--languages') ?? '').split(',').filter(Boolean),
    fetchOnly,
  }
}

const problem = (status: number, error: string, headers: Record<string, string> = {}): Response =>
  Response.json({ error }, { status, headers })

/** Answers the requests of the server. */
export function translatorHandler(
  pool: Pick<TranslatorPool, 'translate'>,
  store: Pick<ModelStore, 'languages'>,
  { key }: Pick<TranslatorOptions, 'key'>,
  log: (message: string) => void,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/health') return new Response('ok')
    const given = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? ''
    if (key && !sameSecret(given, key)) return problem(401, 'The key is missing or wrong')
    if (pathname === '/languages') return Response.json(store.languages())
    if (pathname !== '/translate')
      return problem(404, 'There is POST /translate and GET /languages')
    if (request.method !== 'POST') return problem(405, 'Send the texts by POST', { allow: 'POST' })
    const body: unknown = await request.json().catch(() => undefined)
    if (!isRecord(body) || !isLocale(body.from) || !isLocale(body.to) || !isTexts(body.texts))
      return problem(400, 'Expected { "from": "en", "to": "de", "texts": ["…"] }')
    try {
      const texts = await pool.translate(body.from, body.to, body.texts)
      return texts
        ? Response.json({ texts })
        : problem(422, `There is no model from ${body.from} to ${body.to}`)
    } catch (e) {
      if (e instanceof Overloaded) return problem(503, e.message, { 'retry-after': '10' })
      log(`${body.from} to ${body.to} failed: ${e instanceof Error ? e.message : e}`)
      return problem(500, 'The texts could not be translated')
    }
  }
}
const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((t) => typeof t === 'string')
function isLocale(value: unknown): value is string {
  if (typeof value !== 'string') return false
  try {
    new Intl.Locale(value)
    return true
  } catch {
    return false
  }
}

/** Runs the server until the process ends. */
export async function translatorCommand(args: readonly string[]): Promise<void> {
  const log = (message: string) => console.log(`[fyrqo translator] ${message}`)
  const options = translatorOptions(args, process.env, hostCapacity(homedir()))
  const store = new ModelStore(options.folder, log)
  await store.open()
  const engine = await store.engine()
  const ways = options.languages.map((l) => {
    const way = [store.way('en', l), store.way(l, 'en')].filter((w) => w?.length)
    if (!way.length) throw new Error(`There is no model for ${l}`)
    return way.flat()
  })
  for (const way of ways.flat()) if (way) await store.files(way)
  if (options.fetchOnly) return
  const pool = new TranslatorPool(store, engine, options.workers)
  const server = Bun.serve({
    port: options.port,
    hostname: options.host,
    maxRequestBodySize: TRANSLATOR_BODY,
    // A long text takes longer than the 10 seconds after which Bun ends a quiet connection.
    idleTimeout: 120,
    fetch: translatorHandler(pool, store, options, log),
  })
  log(`${server.url} with ${options.workers} workers, ${store.languages().to.length} languages`)
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      pool.close()
      void server.stop().then(() => process.exit(0))
    })
}
