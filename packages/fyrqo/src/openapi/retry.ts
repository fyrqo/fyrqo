/**
 * `backoff()`: the typed client's retry policy (RFC 0019 §5). A module of its own, so a client that never retries
 * carries none of it: `createClient` only asks the policy it is given.
 */
import {
  CLIENT_RETRY_AFTER_MAX,
  CLIENT_RETRY_DELAY,
  CLIENT_RETRY_LIMIT,
  CLIENT_RETRY_MAX_DELAY,
  CLIENT_RETRY_METHODS,
  CLIENT_RETRY_STATUSES,
} from '#config/defaults'

/** What a retry policy is told about a try that failed. */
export interface RetryContext {
  /** Tries made so far: 1 after the first. */
  attempt: number
  /** The request's method, upper case. */
  method: string
  /** The request's headers: an `Idempotency-Key` makes any method safe to send again. */
  headers: Headers
  /** The answer, when there was one (a status that is not 2xx). */
  response: Response | undefined
  /** What `fetch` threw, when there was no answer (a network failure, a `TimeoutError`). */
  error: unknown
}

/** Milliseconds to wait before the next try, or `undefined` to stop and fail with what the last try got. */
export type RetryPolicy = (failure: RetryContext) => number | undefined

export interface BackoffOptions {
  /** Retries after the first try. Default `CLIENT_RETRY_LIMIT` (2). */
  limit?: number
  /**
   * Methods retried without an `Idempotency-Key` header (with one, any method is). Default: the idempotent ones,
   * `GET`, `HEAD`, `OPTIONS`, `PUT` and `DELETE` (RFC 9110 §9.2.2).
   */
  methods?: readonly string[]
  /** Statuses retried. Default 408, 425, 429, 500, 502, 503 and 504. */
  statuses?: readonly number[]
  /** The ceiling of the first wait (ms), doubled for each retry after; each wait is random below it. Default 300. */
  delay?: number
  /** The highest ceiling (ms). Default 10 000. */
  maxDelay?: number
  /** The longest `Retry-After` (ms) waited for; a server that asks for longer gets no retry. Default 60 000. */
  maxRetryAfter?: number
}

/**
 * A `Retry-After` value (RFC 9110 §10.2.3) in milliseconds from `now`: delay-seconds or an HTTP-date, never below 0.
 * `undefined` when there is none or it is malformed.
 */
export function retryAfter(value: string | null, now = Date.now()): number | undefined {
  const v = value?.trim()
  if (!v) return undefined
  // An HTTP-date always names its day (all three forms RFC 9110 accepts), so a bare number that isn't
  // delay-seconds (`-5`, `1.5`) is no date either.
  const ms = /^\d+$/.test(v)
    ? Number(v) * 1000
    : /[a-z]/i.test(v)
      ? Date.parse(v) - now
      : Number.NaN
  return Number.isNaN(ms) ? undefined : Math.max(0, ms)
}

/** A failure worth another try: no answer came (`fetch` throws a `TypeError`) or the try ran out of time. */
const transient = (error: unknown): boolean =>
  error instanceof TypeError ||
  (typeof error === 'object' && error !== null && Reflect.get(error, 'name') === 'TimeoutError')

/**
 * Exponential backoff with full jitter, for `createClient({ retry: backoff() })` or one call's `retry`. It retries
 * idempotent methods (any method with an `Idempotency-Key`) after a network failure, a timeout or a retryable status,
 * and waits what `Retry-After` asks when the answer has one.
 */
export function backoff(options: BackoffOptions = {}): RetryPolicy {
  const {
    limit = CLIENT_RETRY_LIMIT,
    methods = CLIENT_RETRY_METHODS,
    statuses = CLIENT_RETRY_STATUSES,
    delay = CLIENT_RETRY_DELAY,
    maxDelay = CLIENT_RETRY_MAX_DELAY,
    maxRetryAfter = CLIENT_RETRY_AFTER_MAX,
  } = options
  return ({ attempt, method, headers, response, error }) => {
    if (attempt > limit || !(methods.includes(method) || headers.has('idempotency-key')))
      return undefined
    if (response) {
      if (!statuses.includes(response.status)) return undefined
      const asked = retryAfter(response.headers.get('retry-after'))
      if (asked !== undefined) return asked > maxRetryAfter ? undefined : asked
    } else if (!transient(error)) return undefined
    return Math.random() * Math.min(maxDelay, delay * 2 ** (attempt - 1))
  }
}
