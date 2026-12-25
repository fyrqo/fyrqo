/**
 * Answers the app gives in place of a value: a `Response` (`redirect()`) or an `HttpError` (`error()`,
 * `notFound()`). Returned or thrown, they count the same. The framework passes what it takes back from app code
 * through `unlessError` or `dataOf`, so a returned answer never means "go on" and is never data.
 */

/** Throw or return it from a loader, action, guard, hook or endpoint to respond with an HTTP error. */
export class HttpError extends Error {
  readonly status: number
  /** Types only: a row that has a `name`, a `message` and a `status` is data, not an `HttpError`. */
  declare private readonly http: true
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/**
 * The error in place of `answer` when no answer can have its status: an `error(99)` is a mistake in the code, as
 * `new Response` says.
 */
export function wrongStatus(answer: { status: number }): RangeError | undefined {
  const { status } = answer
  if (status >= 200 && status < 600) return undefined
  return new RangeError(`The status of a response is 200 to 599, not ${status}`, { cause: answer })
}

/** Whether `value` answers a request, thrown or returned. */
export const isAnswer = (value: unknown): value is Response | HttpError =>
  value instanceof Response || value instanceof HttpError

/** What a guard, hook or handler returned. An error in its place (`error(403)`) is thrown. */
export function unlessError<T>(value: T): Exclude<T, Error>
export function unlessError(value: unknown): unknown {
  if (value instanceof Error) throw value
  return value
}

/** What a `before` hook returned: the `Response` to answer with, or `undefined` to go on, its `{ locals }` added. */
export function beforeAnswer(returned: unknown, locals: object): Response | undefined {
  const out = unlessError(returned)
  if (out instanceof Response) return out
  if (hasLocals(out)) Object.assign(locals, out.locals)
  return undefined
}
const hasLocals = (v: unknown): v is { locals: object } =>
  typeof v === 'object' && v !== null && 'locals' in v

/** Data the app returned (a loader's, an action's). An answer in its place is thrown. */
export function dataOf<T>(value: T): Exclude<T, Response | HttpError>
export function dataOf(value: unknown): unknown {
  if (isAnswer(value)) throw value
  return value
}
