/** `requestId()` and `logs()` in the main of a server in Duoryn: what it notes of a request that it answers itself. */
import { text } from '#compiler/duoryn'
import { REQUEST_ID_HEADER } from '#config/defaults'
import { DUORYN_LOG } from '#config/defaults-duoryn'
import { isRecord } from '#config/guards'
import type { ServeOptions } from '#serve'
import type { Trusted } from './duo-limits.ts'

/** What the program notes. */
export interface Notes {
  /** The header with the id of a request (`requestId()`). */
  readonly id: string | undefined
  /** It writes a line for each answer (`logs()`), in the stages that the config says. */
  readonly lines: boolean
  /** How it finds who asks. */
  readonly trust: Trusted
}

/** What `requestId()` and `logs()` ask of the program, or nothing. */
export function notesOf(options: Readonly<Record<string, unknown>> = {}): Notes | undefined {
  const { requestId, logs, trustProxy, forwardedHeaders }: ServeOptions = options
  if (!requestId && !logs) return undefined
  const header = isRecord(requestId) ? requestId.header : undefined
  return {
    id: requestId
      ? (typeof header === 'string' ? header : REQUEST_ID_HEADER).toLowerCase()
      : undefined,
    lines: Boolean(logs),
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

/** The constants of the log, and the function in front of `answered`, which has all answers. */
export function notesCode({ id, lines }: Notes, uses: string): string {
  const said = `private const LOG: List<Text> uses env = environment("${DUORYN_LOG}").getOr("").split("\\n")\nprivate const HIDDEN: List<Text> uses env = LOG.slice(1)\n\n`
  const given = id ? `idFor(${text(id)}, TRUST)` : '""'
  return `${lines ? `/// \`json\` or \`text\`, or "" where this stage has no log. Behind it the parameters whose values stay out of the log.\n${said}` : ''}fn answer(request: Request) -> Response uses ${uses} {
${lines ? '    let since = monotonicNanos()\n' : ''}    begins(${given})
    let made = answered(request)
${id ? `    if !isElsewhereAnswered() { responseHeader(${text(id)}, currentId()) }\n` : ''}${
  lines
    ? `    if LOG[0] != "" {
        let target = requestTarget()
        logged(LOG[0], HIDDEN, PATTERNS, TRUST, ${id ? 'currentId()' : '""'}, request.method, webPath(target.slice(0, target.indexOf("?"))) + askedSearch(), made.status, monotonicNanos() - since)
    }\n`
    : ''
}    return made
}`
}
