/** What the options of an app's server ask of one in Duoryn: `compression()`, `profile()` and the rest of `server`. */

import { LANGUAGES } from '#compiler/duoryn'
import { COMPRESS_ENCODINGS, COMPRESS_MIN_BYTES, COMPRESSIBLE } from '#config/defaults'
import { DUORYN_COUNT_BOUNDS } from '#config/defaults-duoryn'
import { isRecord } from '#config/guards'
import type { TrailingSlash } from '#config/paths'
import { besideSource } from '#i18n/resolve'
import type { I18nOptions } from '#spec'
import type { Trusted } from './duo-limits.ts'
import { type Notes, notesOf } from './duo-notes.ts'
import { fits, hasNoCheck } from './validator-duoryn.ts'

/** What `compression()` says: the types that are worth it, as a pattern, and the bytes of the smallest answer. */
export interface Packs {
  readonly types: string
  readonly least: number
}

/** Options of the server that hold for its process, or that the JavaScript beside it follows by itself. */
const OF_PROCESS = new Set([
  'admin',
  'compress',
  // The program does them itself (`servingOf`).
  'compression',
  'profile',
  // Compiled code follows it (`calls.duo`).
  'fetch',
  'forwardedHeaders',
  'forwardedHost',
  'health',
  'host',
  'limits',
  'listen',
  // The program does them itself (`notesOf`).
  'logs',
  'metrics',
  'telemetry',
  'perProcess',
  'port',
  'queue',
  'queueTime',
  'requestId',
  'requiredEnv',
  'reserve',
  'reserveInterval',
  // The program does its own long calculations beside the small answers.
  'aside',
  'restartDelay',
  'retryAfter',
  'shutdown',
  'static',
  'trustProxy',
  'workers',
])

/** What is set of `of`. */
const setIn = (of: unknown): [string, unknown][] =>
  isRecord(of)
    ? Object.entries(of).filter(([, value]) => value !== undefined && value !== false)
    : []

/** How the program compresses, or the setting that only the JavaScript can follow. */
function packsOf(compression: unknown): Packs | string | undefined {
  if (!compression || (isRecord(compression) && compression.enabled === false)) return undefined
  const { types = COMPRESSIBLE, minBytes, ...rest } = isRecord(compression) ? compression : {}
  const source = types instanceof RegExp ? types.source : types
  if (typeof source !== 'string' || hasNoCheck({ pattern: source })) return 'types'
  if (types instanceof RegExp && types.flags) return 'types'
  const { encodings = COMPRESS_ENCODINGS } = rest
  if (String(encodings) !== String(COMPRESS_ENCODINGS)) return 'encodings'
  // The program has one level, and the copies of files are the JavaScript's.
  for (const name of ['brotliQuality', 'gzipLevel'])
    if (setIn(rest[name]).some(([of]) => of === 'dynamic')) return `${name}.dynamic`
  return { types: source, least: typeof minBytes === 'number' ? minBytes : COMPRESS_MIN_BYTES }
}

/** What a proxy is believed. */
const trustedIn = ({ trustProxy, forwardedHeaders, forwardedHost }: Trusted): Trusted => ({
  ...(trustProxy === undefined ? {} : { trustProxy }),
  ...(forwardedHeaders === undefined ? {} : { forwardedHeaders }),
  ...(forwardedHost === undefined ? {} : { forwardedHost }),
})

/** What the program does of these options, and those that it can't follow: they do something with every request or answer. */
export function servingOf(options: object | undefined): {
  around: string[]
  packs: Packs | undefined
  /** Who has the token of `profile()` gets the times of a request, from the JavaScript. */
  profiled: boolean
  /** What it notes of its requests: `requestId()`, `logs()`, `metrics()`, `telemetry()` and `profile.slow`. */
  notes: Notes | undefined
  /** What it believes a proxy. */
  trust: Trusted
} {
  const set = new Map(setIn(options))
  const around = [...set.keys()].filter((name) => !OF_PROCESS.has(name))
  const packs = packsOf(set.get('compression'))
  if (typeof packs === 'string') around.push(`compression.${packs}`)
  if (setIn(set.get('logs')).some(([name]) => name === 'write')) around.push('logs.write')
  const buckets = new Map(setIn(set.get('metrics'))).get('buckets')
  if (Array.isArray(buckets) && buckets.length > DUORYN_COUNT_BOUNDS) around.push('metrics.buckets')
  const profile = set.get('profile')
  return {
    around: around.map((name) => `\`server.${name}\``),
    packs: typeof packs === 'object' ? packs : undefined,
    profiled: profile !== undefined,
    notes: notesOf(Object.fromEntries(set)),
    trust: trustedIn(Object.fromEntries(set)),
  }
}

/** The condition that a type of an answer is worth compressing. */
const isWorth = ({ types }: Packs, type: string): string => fits(types, type)

/** What the program does with a file at the address `sent`. With `i18n` a page has one for each language. */
export function filesCode(
  packs: Packs | undefined,
  i18n: I18nOptions | undefined,
  slashes: TrailingSlash,
): string {
  // With `ignore` a page has two addresses, and the table has the one without the slash.
  const asked = slashes === 'ignore' ? 'page' : 'sent'
  const path = slashes === 'never' ? 'webPath(sent)' : 'barePath(webPath(sent))'
  const worth = packs && isWorth(packs, `typeOf(FILES, ${asked})`)
  const left = packs
    ? `        let packs = ${worth} && mayPack()
        let coding = if packs { codingOf(FILES, ${i18n ? 'file' : asked}, ${packs.least}) } else { "" }
`
    : ''
  const varies = packs ? 'if packs { saysCoding(coding, response.status) } ' : ''
  const told = i18n ? 'for name in place.vary { responseHeader("vary", name) } ' : ''
  // Where the address does not name the language, the page has its files beside each other (`/about?es` in the table).
  const beside = i18n && besideSource(i18n) ? ' if place.lang > 0 { file += "?" + ' : undefined
  const place = i18n
    ? `    let isPage = typeOf(FILES, ${asked}).startsWith("text/html")
    let place = if isPage { spokenAt(${path}) } else { withoutSpeech() }
    ${beside ? `var file = ${asked}\n   ${beside}${LANGUAGES}.codes[place.lang] }` : `let file = ${asked}`}
`
    : ''
  const file = i18n ? 'file' : asked
  const found = slashes === 'ignore' ? '    let page = pageAt(FILES, sent)\n' : ''
  return `${found}${place}    if FILES.files.get(${file}).isSome()${i18n ? ' && isHere(place)' : ''} {
        if !hasTurn(false) { return full() }
${left}        match sentFile(FILES, request, ${file}, ${packs ? 'coding' : '""'}) { Some(response) { ${told}${varies}return response } None { } }
    }
`
}

/** The `answer` as it goes out. */
export const packedCode = (packs: Packs, answer: string): string =>
  `packed(request, ${answer}, ${isWorth(packs, 'made.response.contentType')}, ${packs.least})`
