/**
 * One line of the app's log, between Fyrqo's own parts: the server that runs the app writes it (`platform.writeLine`)
 * and counts what it can't write. Hosts without one use the console. `crates/fyrqo/src/log.rs` is the Rust side.
 */

import { LOG_ERRORS } from './defaults.ts'

/** A standard stream of the process. */
export type LogStream = 'stdout' | 'stderr'

/** Writes one line; one that can't be written is lost, never thrown. */
export type WriteLine = (line: string, to?: LogStream) => void

/** Writes one structured line of the app's log (an audit event, a job's run), as `console[how]` would. */
export function logLine(
  platform: unknown,
  line: string,
  how: 'log' | 'info' | 'warn' | 'error',
): void {
  if (typeof platform === 'object' && platform !== null && 'writeLine' in platform) {
    const write = platform.writeLine
    if (typeof write === 'function') {
      write(line, how === 'warn' || how === 'error' ? 'stderr' : 'stdout')
      return
    }
  }
  console[how](line)
}

/** What the log says of an error, and of those behind it. */
interface LoggedError {
  name?: string
  message: string
  code?: string | number
  stack?: string
  cause?: LoggedError
  errors?: LoggedError[]
}

const ESCAPES: Record<string, string> = { '\n': '\\n', '\r': '\\r', '\t': '\\t' }

/** `text` with its line breaks and other control characters written out: a visitor's text never begins a line. */
export const oneLine = (text: string): string =>
  text.replace(
    /[\p{Cc}\u2028\u2029]/gu,
    (c) => ESCAPES[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )

/** What `read` gives; nothing where it throws. */
function attempt<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

/** What was thrown in place of an error, as text. */
const said = (value: unknown): string =>
  typeof value === 'object' && value !== null
    ? (attempt(() => JSON.stringify(value)) ?? 'an object')
    : String(value)

/** Apps and packages put what they like into an error: its message can be an object, a field a getter that throws. */
function logged(thrown: unknown, left: { errors: number }): LoggedError {
  left.errors--
  const error = attempt(() => (thrown instanceof Error ? thrown : null))
  if (!error) return { message: said(thrown) }
  const field = (key: string): unknown => attempt(() => Reflect.get(error, key))
  const [name, message, code, stack, cause] = ['name', 'message', 'code', 'stack', 'cause'].map(
    field,
  )
  const errors = attempt(() => {
    const list: unknown = Reflect.get(error, 'errors')
    return Array.isArray(list) ? list.slice(0, LOG_ERRORS) : undefined
  })
  const out: LoggedError = {
    name: typeof name === 'string' ? name : 'Error',
    message: typeof message === 'string' ? message : said(message ?? ''),
  }
  if (typeof code === 'string' || typeof code === 'number') out.code = code
  if (stack && typeof stack === 'string') out.stack = stack
  if (cause !== undefined && left.errors > 0) out.cause = logged(cause, left)
  if (errors) out.errors = errors.flatMap((one) => (left.errors > 0 ? [logged(one, left)] : []))
  return out
}

/** One line for the error and one for each call of its stack, then the same for every error behind it. */
function lines({ name, message, code, stack = '', cause, errors = [] }: LoggedError): string[] {
  const at = stack.indexOf(message)
  const calls = stack.slice(at < 0 ? 0 : at + message.length).split('\n')
  const more = code === undefined || message.includes(String(code)) ? '' : ` (${code})`
  return [
    oneLine([name, message].filter(Boolean).join(': ') + more),
    // A message that was changed later still stands in the stack as it was.
    ...calls.filter((call) => /^\s+at /.test(call)).map(oneLine),
    ...(cause ? [`  cause: ${lines(cause).join('\n')}`] : []),
    ...errors.map((one) => `  error: ${lines(one).join('\n')}`),
  ]
}

/** What the log says of an answer whose stream failed once its status had gone out. */
export const BROKEN_ANSWER = 'an answer broke off half-way'

/** What the log says of an error beside the error itself. */
export interface ErrorPlace {
  requestId?: string | undefined
  traceId?: string | undefined
  route?: string | undefined
  where?: string
  status?: number
}

/**
 * Writes an error to the log: `[fyrqo] <what>: <error>` with its stack and the errors behind it, or one line
 * `{"error":{…}}` where the server writes its log as JSON (`logs()`).
 */
export function logError(
  platform: unknown,
  what: string,
  error: unknown,
  place: ErrorPlace = {},
): void {
  const entry = logged(error, { errors: LOG_ERRORS })
  if (typeof platform === 'object' && platform !== null && Reflect.get(platform, 'jsonLog')) {
    const at = new Date().toISOString()
    logLine(platform, JSON.stringify({ error: { at, what, ...place, ...entry } }), 'error')
    return
  }
  const request = place.requestId === undefined ? '' : ` (request ${place.requestId})`
  console.error(`[fyrqo] ${what}${request}:`, lines(entry).join('\n'))
}
