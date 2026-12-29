/** `requestId()`, `logs()` and `metrics()` in the main of a server in Duoryn: what it notes of a request that it answers itself. */
import { text } from '#compiler/duoryn'
import { REQUEST_ID_HEADER } from '#config/defaults'
import {
  DUORYN_BEHIND,
  DUORYN_COUNTED,
  DUORYN_COUNTS_INTERVAL,
  DUORYN_LOG,
  DUORYN_METRICS,
  DUORYN_METRICS_ELSEWHERE as ELSEWHERE,
} from '#config/defaults-duoryn'
import { isRecord } from '#config/guards'
import type { ServeOptions } from '#serve'
import type { Trusted } from './duo-limits.ts'

/** What the program notes. */
export interface Notes {
  /** The header with the id of a request (`requestId()`). */
  readonly id: string | undefined
  /** It writes a line for each answer (`logs()`), in the stages that the config says. */
  readonly lines: boolean
  /** It counts its answers (`metrics()`), in the stages that the config says. */
  readonly counts: boolean
  /** How it finds who asks. */
  readonly trust: Trusted
}

/** What `requestId()`, `logs()` and `metrics()` ask of the program, or nothing. */
export function notesOf(options: Readonly<Record<string, unknown>> = {}): Notes | undefined {
  const { requestId, logs, metrics, trustProxy, forwardedHeaders }: ServeOptions = options
  if (!requestId && !logs && !metrics) return undefined
  const header = isRecord(requestId) ? requestId.header : undefined
  return {
    id: requestId
      ? (typeof header === 'string' ? header : REQUEST_ID_HEADER).toLowerCase()
      : undefined,
    lines: Boolean(logs),
    counts: Boolean(metrics),
    trust: {
      ...(trustProxy === undefined ? {} : { trustProxy }),
      ...(forwardedHeaders === undefined ? {} : { forwardedHeaders }),
    },
  }
}

/** `ctx.requestId`. A line about an error of the request has the same one. */
export function idCode(notes: Notes | undefined): string {
  if (notes?.id) return 'currentId()'
  const made = `requestId(${text(REQUEST_ID_HEADER)})`
  return notes?.lines ? `notedId(${made})` : made
}

/** The constants of the log and the counts, and the function in front of `answered`, which has all answers. */
export function notesCode({ id, lines, counts }: Notes, uses: string): string {
  const log = `/// \`json\` or \`text\`, or "" where this stage has no log. Behind it the parameters whose values stay out of the log.
private const LOG: List<Text> uses env = environment("${DUORYN_LOG}").getOr("").split("\\n")
private const HIDDEN: List<Text> uses env = LOG.slice(1)

`
  const counted = `/// Where a scraper asks for the counts: a path, or "${ELSEWHERE}" at the server beside. "": this stage has none. Then the bounds.
private const COUNTED: List<Text> uses env = environment("${DUORYN_METRICS}").getOr("").split("\\n")
private const BOUNDS: List<Int> uses env = COUNTED.slice(1).map(bound => parseInt(bound).getOr(0))
private const COUNTS_FILE: Text uses clock, env = environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_COUNTED}" + intText(unixMillis())
private fn tell() uses ${uses} { tellCounts(COUNTS_FILE, BOUNDS, PATTERNS, 0) }

`
  const target = 'webPath(target.slice(0, target.indexOf("?"))) + askedSearch()'
  const body = [
    ...(lines || counts ? ['let since = monotonicNanos()'] : []),
    `begins(${id ? `idFor(${text(id)}, TRUST)` : '""'})`,
    ...(counts ? ['if COUNTED[0] != "" { countRunning(1) }'] : []),
    'let made = answered(request)',
    'if isElsewhereAnswered() { return made }',
    ...(id ? [`responseHeader(${text(id)}, currentId())`] : []),
    ...(lines || counts ? ['let nanos = monotonicNanos() - since'] : []),
    ...(counts
      ? [
          'if COUNTED[0] != "" {',
          '    countRunning(-1)',
          '    countAnswer(BOUNDS, takenRoute(), request.method, made.status, nanos)',
          '}',
        ]
      : []),
    ...(lines
      ? [
          'if LOG[0] != "" {',
          '    let target = requestTarget()',
          `    logged(LOG[0], HIDDEN, PATTERNS, TRUST, ${id ? 'currentId()' : '""'}, request.method, ${target}, made.status, nanos)`,
          '}',
        ]
      : []),
    'return made',
  ]
  return `${lines ? log : ''}${counts ? counted : ''}fn answer(request: Request) -> Response uses ${uses} {
${body.map((line) => `    ${line}\n`).join('')}}`
}

/** The names of the constants that the processes of the server share. */
export const notesShared = ({ lines, counts }: Notes): string[] => [
  ...(lines ? ['LOG', 'HIDDEN'] : []),
  ...(counts ? ['COUNTED', 'BOUNDS', 'COUNTS_FILE'] : []),
]

/** What the main does with them before its first request. */
export const notesStart = `    openCounts()
    if COUNTED[0] == "${ELSEWHERE}" { runEvery(${DUORYN_COUNTS_INTERVAL}, tell) }
`
