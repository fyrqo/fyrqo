/** `requestId()`, `logs()`, `metrics()`, `telemetry()` and `profile.slow` in the main of a server in Duoryn: what it notes of a request that it answers itself. */
import { text } from '#compiler/duoryn'
import { REQUEST_ID_HEADER } from '#config/defaults'
import {
  DUORYN_BEHIND,
  DUORYN_COUNTED,
  DUORYN_COUNTS_INTERVAL,
  DUORYN_LOG,
  DUORYN_METRICS,
  DUORYN_SLOW,
  DUORYN_TRACES,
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
  /** It writes a line for each slow answer (`profile.slow`). */
  readonly slow: boolean
  /** It has a span for each answer (`telemetry()`), which its starter sends with the counts. */
  readonly traces: boolean
  /** How it finds who asks. */
  readonly trust: Trusted
}

/** What `requestId()`, `logs()`, `metrics()`, `telemetry()` and `profile.slow` ask of the program, or nothing. */
export function notesOf(options: Readonly<Record<string, unknown>> = {}): Notes | undefined {
  const {
    requestId,
    logs,
    metrics,
    profile,
    telemetry,
    trustProxy,
    forwardedHeaders,
  }: ServeOptions = options
  const slow = isRecord(profile) && 'slow' in profile && profile.slow !== undefined
  if (!requestId && !logs && !metrics && !slow && !telemetry) return undefined
  const header = isRecord(requestId) ? requestId.header : undefined
  return {
    id: requestId
      ? (typeof header === 'string' ? header : REQUEST_ID_HEADER).toLowerCase()
      : undefined,
    lines: Boolean(logs),
    counts: Boolean(metrics || telemetry),
    slow,
    traces: Boolean(telemetry),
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

/** A constant with the lines of a variable that the server beside sets. */
const lines = (name: string, variable: string, about: string): string => `/// ${about}
private const ${name}: List<Text> uses env = environment("${variable}").getOr("").split("\\n")
`

/** The constants with what is noted, by what `Notes` has of it. */
const constants = (notes: Notes, uses: string): string[] => [
  notes.lines || notes.slow
    ? `${lines('LOG', DUORYN_LOG, '`json` or `text`, or "" where this stage has no log. Behind it the parameters whose values stay out of the log.')}private const HIDDEN: List<Text> uses env = LOG.slice(1)\n`
    : '',
  notes.slow
    ? `/// A request that takes more nanoseconds has a line of its own. 0: none in this stage.
private const SLOW: Int uses env = parseInt(environment("${DUORYN_SLOW}").getOr("0")).getOr(0)\n`
    : '',
  notes.traces
    ? `${lines('TRACES', DUORYN_TRACES, 'What begins the line of a span, or "" where this stage has no traces. Then how many of a million new ones are recorded.')}private const SAMPLE: Int uses env = parseInt(TRACES.tryGet(1).getOr("0")).getOr(0)\n`
    : '',
  notes.counts
    ? `${lines('COUNTED', DUORYN_METRICS, 'Whether it counts, and whether somebody reads the counts all the time: `1` or "". Then the path where a scraper asks for them, and the bounds.')}private const BOUNDS: List<Int> uses env = if COUNTED.len > 3 { COUNTED.slice(3).map(bound => parseInt(bound).getOr(0)) } else { emptyList<Int>() }
private const COUNTS_FILE: Text uses clock, env = environment("${DUORYN_BEHIND}").getOr("") + "/${DUORYN_COUNTED}" + intText(unixMillis())
private fn tell() uses ${uses} { tellCounts(COUNTS_FILE, BOUNDS, PATTERNS, 0) }\n`
    : '',
]

/** The constants of what is noted, and the function in front of `answered`, which has all answers. */
export function notesCode(notes: Notes, uses: string): string {
  const id = notes.id ? 'currentId()' : '""'
  const seen = 'request.method, target, made.status, nanos'
  const after = [
    notes.id && `responseHeader(${text(notes.id)}, currentId())`,
    notes.counts &&
      'if COUNTED[0] != "" { countRunning(-1) countAnswer(BOUNDS, takenRoute(), request.method, made.status, nanos) }',
    notes.traces && `if TRACES[0] != "" { spanned(TRACES[0], PATTERNS, TRUST, ${seen}) }`,
    notes.lines &&
      `if LOG[0] != "" { logged(LOG[0], HIDDEN, PATTERNS, TRUST, ${id}, ${seen}, ${notes.traces ? 'if TRACES[0] != "" { traceFields() } else { "" }' : '""'}) }`,
    notes.slow && `if SLOW > 0 && nanos > SLOW { loggedSlow(HIDDEN, PATTERNS, ${id}, ${seen}) }`,
  ]
  const seenIn = notes.traces || notes.lines || notes.slow
  const timed = seenIn || notes.counts
  const body = [
    timed && 'let since = monotonicNanos()',
    `begins(${notes.id ? `idFor(${text(notes.id)}, TRUST)` : '""'})`,
    notes.counts && 'if COUNTED[0] != "" { countRunning(1) }',
    notes.traces && 'if TRACES[0] != "" { traced(SAMPLE) }',
    'let made = answered(request)',
    'if isElsewhereAnswered() { return made }',
    timed && 'let nanos = monotonicNanos() - since',
    seenIn && 'let sent = requestTarget()',
    seenIn && 'let target = webPath(sent.slice(0, sent.indexOf("?"))) + askedSearch()',
    ...after,
    'return made',
  ]
  return `${constants(notes, uses).filter(Boolean).join('\n')}
fn answer(request: Request) -> Response uses ${uses} {
${body.map((line) => (line ? `    ${line}\n` : '')).join('')}}`
}

/** The names of the constants that the processes of the server share. */
export const notesShared = ({ lines, slow, traces, counts }: Notes): string[] => [
  ...(lines || slow ? ['LOG', 'HIDDEN'] : []),
  ...(slow ? ['SLOW'] : []),
  ...(traces ? ['TRACES', 'SAMPLE'] : []),
  ...(counts ? ['COUNTED', 'BOUNDS', 'COUNTS_FILE'] : []),
]

/** What the main does with them before its first request. */
export const notesStart = `    openCounts()
    if COUNTED.tryGet(1).getOr("") == "1" { runEvery(${DUORYN_COUNTS_INTERVAL}, tell) }
`
