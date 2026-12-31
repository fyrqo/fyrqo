/**
 * Typed errors (RFC 0019 §5): a call fails with an `ApiError` whose `problem` is the body its endpoint declares for
 * the status (`responses: { 404: NotFound }`), or a plain RFC 9457 problem for a status it doesn't declare. Types,
 * plus the error class the client throws.
 */
import type { ApiErrorOf } from './helpers.ts'
import type { HttpMethod, MethodOf, RouteWith } from './named-route.ts'

/** An RFC 9457 problem as any server may send it: what `problem` holds for a status the endpoint doesn't declare. */
export interface ProblemBody {
  type?: string
  title?: string
  status?: number
  detail?: string
  instance?: string
  /** Fyrqo's validation issues: a JSON Pointer and a message each. */
  errors?: { path: string; message: string }[]
  [extension: string]: unknown
}

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9
type Num<S> = S extends `${infer N extends number}` ? N : never
/** Every status a call can fail with, 300 to 599: a finite union, so `status === 404` narrows. */
export type ErrorStatus = Num<`${3 | 4 | 5}${Digit}${Digit}`>
/** Every 2xx status. */
export type SuccessStatus = Num<`2${Digit}${Digit}`>

/** The bodies an operation declares, by status. */
type Declared<O> = O extends { responses: infer Rs } ? Rs : Record<never, never>

/**
 * How a call to operation `O` can fail: `{ status, problem }` for each error status it declares, with that status'
 * body, and for every other status the problem any server may send (`null` when the body isn't JSON).
 */
export type Failure<O> =
  | {
      [S in keyof Declared<O>]: S extends ErrorStatus
        ? { status: S; problem: Declared<O>[S] }
        : never
    }[keyof Declared<O>]
  | { status: Exclude<ErrorStatus, keyof Declared<O>>; problem: ProblemBody | null }

/** What a call with `throw: false` resolves to: `{ ok: true, data }`, or `{ ok: false, status, problem }`. */
export type Result<O, D> =
  | { ok: true; status: SuccessStatus; data: D; response: Response }
  | (Failure<O> extends infer F
      ? F extends unknown
        ? F & { ok: false; response: Response }
        : never
      : never)

/** The `ApiError`s a call to operation `O` can throw: a union, narrowed by `status`. */
export type Thrown<O> =
  Failure<O> extends infer F
    ? F extends { status: number; problem: unknown }
      ? ApiError<F>
      : never
    : never

/** A string field of a problem, for the message. */
const field = (problem: unknown, key: string): string | undefined => {
  const v: unknown = typeof problem === 'object' && problem ? Reflect.get(problem, key) : undefined
  return typeof v === 'string' ? v : undefined
}

/** What an answer that is not 2xx comes with, before its endpoint says more. */
type Refused = { status: number; problem: unknown }

/**
 * A call's answer that is not 2xx: its `status`, and `problem`, the RFC 9457 body when the server sent JSON (else
 * `null`). Its `message` is the problem's `detail`, else its `title`; the text of `error(404, '…')`, say.
 * `isApiError<typeof getUser>(e)` types `problem` by `status`; after `e instanceof ApiError` it is `unknown`.
 */
export interface ApiError<F extends Refused = { status: number; problem: ProblemBody | null }>
  extends Error {
  readonly status: F['status']
  readonly problem: F['problem']
  readonly response: Response
}
/** The class. Its `prototype` is what `instanceof` narrows to: that of a generic class would be `ApiError<any>`. */
interface ApiErrorClass {
  new <F extends Refused = { status: number; problem: ProblemBody | null }>(
    status: F['status'],
    problem: F['problem'],
    response: Response,
  ): ApiError<F>
  readonly prototype: ApiError<Refused>
}
export const ApiError: ApiErrorClass = class<F extends Refused>
  extends Error
  implements ApiError<F>
{
  constructor(
    readonly status: F['status'],
    readonly problem: F['problem'],
    readonly response: Response,
  ) {
    super(field(problem, 'detail') ?? field(problem, 'title') ?? `HTTP ${status}`)
    this.name = 'ApiError'
  }
}

/**
 * Whether `error` is an `ApiError`, typed for the endpoint named the way `ErrorOf` takes it (a route id, an OpenAPI
 * path, a contract, a `route()` handler, or another app's API and its route):
 * `if (isApiError<typeof getUser>(e) && e.status === 404) e.problem`.
 */
export function isApiError<
  E = never,
  A extends HttpMethod | RouteWith<E, M> = 'GET',
  M extends MethodOf<E, A> = never,
>(error: unknown): error is [E] extends [never] ? ApiError : ApiErrorOf<E, A, M> {
  return error instanceof ApiError
}
