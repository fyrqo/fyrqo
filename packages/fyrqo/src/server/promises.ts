/**
 * The promises a page's loaders and action hand to it. One can fail before the page waits for it (another loader still
 * runs), and the page may never show it. A promise nobody listens to ends the process on Bun, Node and Deno, with every
 * other visitor's answer, so each is listened to from the start. A failure the page did not show is reported.
 */
import { LOADER_PROMISE_VALUES } from '#config/defaults'
import { PROMISES_KEY } from '#config/keys'
import { logError } from '#config/log'
import { type Maybe, thenOver, unlessFailed } from '#config/maybe'
import { currentScope, type Scope } from '#core'

/** A class instance may do work when it is read (a database row, a response), so only plain objects are searched. */
const isPlain = (value: object): value is Record<string, unknown> => {
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/** Calls `found` with each promise in `data`. It looks at the outer values first, and at so many only. */
function promisesIn(data: object, found: (promise: Promise<unknown>) => void): void {
  const search: object[] = [data]
  const look = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return
    if (value instanceof Promise) found(value)
    else search.push(value)
  }
  let left = LOADER_PROMISE_VALUES
  for (const from of search) {
    if (Array.isArray(from)) {
      for (const value of from) {
        if (left-- === 0) return
        look(value)
      }
    } else if (isPlain(from)) {
      for (const key in from) {
        if (left-- === 0) return
        look(from[key])
      }
    }
  }
}

/** One page's promises, from its action and loaders to the end of its stream. */
export class PagePromises {
  private readonly report: (error: unknown) => void
  /** The errors so far, and whether each has been told: shown on the page, thrown by it, or reported. */
  private errors: Map<unknown, boolean> | undefined
  private complete = false
  private streams = false
  private completed: (() => void) | undefined

  /** `report` gets each failure that the page did not show, once the page is complete. */
  constructor(report: (error: unknown) => void) {
    this.report = report
  }

  /** One of the promises failed. */
  readonly failed = (error: unknown): void => {
    this.errors ??= new Map()
    if (this.errors.get(error)) return
    this.errors.set(error, this.complete)
    if (this.complete) this.report(error)
  }

  /** The page shows this error, in `<Await error>` or a boundary, or fails with it. */
  told(error: unknown): void {
    this.errors ??= new Map()
    this.errors.set(error, true)
  }

  /** `data`, which a loader or an action gave: the promises in it are listened to. */
  hear<T>(data: T): T {
    if (typeof data === 'object' && data !== null)
      promisesIn(data, (promise) => void promise.catch(this.failed))
    return data
  }

  private end(): void {
    this.complete = true
    if (this.errors) for (const [error, told] of this.errors) if (!told) this.failed(error)
    this.completed?.()
  }

  /** Calls `then` once the page is complete: now, or at the end of its stream. */
  whenComplete(then: () => void): void {
    if (this.complete) then()
    else this.completed = then
  }

  /** The page's answer. The page is complete with it, unless it streams. */
  during(page: () => Maybe<Response>): Maybe<Response> {
    const run = (): Maybe<Response> =>
      unlessFailed(page, (e) => {
        this.told(e)
        throw e
      })
    return thenOver(run, () => {
      if (!this.streams) this.end()
    })
  }

  /** The page streams: it is complete at the end of `chunks`. */
  streaming(chunks: AsyncGenerator<string>): AsyncGenerator<string> {
    this.streams = true
    const end = (): void => this.end()
    return (async function* () {
      try {
        yield* chunks
      } finally {
        end()
      }
    })()
  }
}

/** The promises of the page that a request renders now. */
export function promisesOf(scope: Scope | null | undefined): PagePromises | undefined {
  const promises = scope?.data.get(PROMISES_KEY)
  return promises instanceof PagePromises ? promises : undefined
}

/** Listens to a `defer`red promise from the start. Outside a page there is only the log to tell. */
export function listen(promise: Promise<unknown>): void {
  const scope = currentScope()
  promise.catch((error) => {
    const page = promisesOf(scope)
    if (page) page.failed(error)
    else logError(null, 'a deferred promise failed outside a page', error)
  })
}
