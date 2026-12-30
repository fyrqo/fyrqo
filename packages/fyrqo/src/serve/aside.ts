/**
 * Long calculations beside a JavaScript server (RFC 0052). One thread answers all requests of a worker, so a route that
 * calculates for long holds up the others. Such a route is answered by a process beside the workers.
 */
import { CHANNEL_PREFIX } from '#config/defaults'
import {
  ASIDE_AGAIN,
  ASIDE_ANSWERS,
  ASIDE_LATE,
  ASIDE_LONG,
  ASIDE_WATCH,
} from '#config/defaults-hosts'
import { isRecord } from '#config/guards'
import type { Observe } from '#config/timing'
import type { TlsPeer } from '#spec'
import type { Arrival } from './arrival.ts'
import { readdressed } from './proxy.ts'
import type { Platform } from './types.ts'

/** What the worker knows of the visitor, as JSON. The socket is in a folder that only this user can open. */
export const HANDED_HEADER = 'x-fyrqo-handed'
/** The processor time of an answer, in milliseconds. */
export const TOOK_HEADER = 'x-fyrqo-took'

/** Headers that a connection has of its own (RFC 9110 §7.6.1), and `host`, which a client adds where none was sent. */
export const HOP: ReadonlySet<string> = new Set([
  ...['connection', 'host', 'keep-alive', 'te', 'trailer', 'transfer-encoding', 'upgrade'],
])

/** What a worker has found out about a request before it hands it on. */
export interface Handed {
  /** The address that the visitor asked for, behind any proxy. */
  url: string
  ip?: string | undefined
  id?: string | undefined
  trace?: Platform['trace']
  peer?: TlsPeer | undefined
  observe?: Observe | undefined
  /** What the visitor sent of `HOP`: between the processes is a connection of its own. */
  hop?: Record<string, string> | undefined
  /** What a server of ours in front has counted for each rate limit of the request. */
  counted?: readonly number[] | undefined
  /** Such a server has run the action of the page: the body is what that came to. */
  acted?: boolean | undefined
  /** Nobody knows yet whether its route calculates for long: it runs alone, so that its time is its own. */
  trial?: boolean | undefined
}

export const writeHanded = (handed: Handed): string => encodeURIComponent(JSON.stringify(handed))

export function readHanded(text: string): Handed {
  const value: unknown = JSON.parse(decodeURIComponent(text))
  if (!isRecord(value) || typeof value.url !== 'string') throw new Error('not a handed request')
  return { ...value, url: value.url }
}

/** An answer of a process beside the workers. */
export interface AsideAnswer {
  response: Response
  /** The milliseconds of processor time that it took at most; `undefined` when others had a part in them. */
  took: number | undefined
}

/** No answer came. */
export class AsideError extends Error {
  /** The process has seen nothing of the request. */
  readonly untouched: boolean
  constructor(untouched: boolean, cause: unknown) {
    super('a process for long calculations gave no answer', { cause })
    this.untouched = untouched
  }
}

/** The processes beside the workers. `ask` gives `undefined` while none is there, and has one started. */
export interface Asides {
  ask(request: Request, handed: Handed, acted?: Outcome): Promise<AsideAnswer> | undefined
}

/** What the action of a page came to, as JSON, when a server of ours in front has run it. */
export type Outcome = () => Promise<unknown>

/**
 * A request as the app sees it, and the outcome that its body has in the place of the form: that is none of the app's,
 * and no limit counts it.
 */
export function outcomeApart(request: Request): { request: Request; acted: Outcome } {
  const { method, url, signal } = request
  const headers = new Headers(request.headers)
  headers.delete('content-length')
  let outcome: Promise<unknown> | undefined
  return {
    request: new Request(url, { method, headers, signal }),
    acted: () => {
      outcome ??= request.json()
      return outcome
    },
  }
}

/** A request whose answer changes nothing may be asked again. */
const isSafe = ({ method }: Request): boolean => method === 'GET' || method === 'HEAD'

/** The routes of a worker that calculate for long. */
export class LongRoutes {
  /** Whether nothing is known of such a route, and nothing has been late: then no request is looked at. */
  calm = true
  /** What has been asked for since the last look, while the worker watches, and what in the time before that. */
  #seen: Set<string> | undefined
  #before = new Set<string>()
  /** Until when it watches. */
  #until = 0
  readonly #suspects = new Set<string>()
  /** The long ones, with how many of the last answers in a row were quick. */
  readonly #long = new Map<string, number>()
  /** The ones that a trial has cleared, and until when. */
  readonly #cleared = new Map<string, number>()
  readonly #routeAt: (path: string) => string | undefined
  readonly #asides: Asides

  constructor(routeAt: (path: string) => string | undefined, asides: Asides) {
    this.#routeAt = routeAt
    this.#asides = asides
  }

  /** The event loop was so many milliseconds late. `true`: the next look should be soon. */
  readonly looked = (late: number): boolean => {
    const isLate = late > ASIDE_LATE
    if (!isLate && !this.#seen) return false
    const now = performance.now()
    if (isLate) {
      this.#until = now + ASIDE_WATCH
      for (const [route, until] of this.#cleared) if (until < now) this.#cleared.delete(route)
      for (const route of [...this.#before, ...(this.#seen ?? [])])
        if (!this.#long.has(route) && !this.#cleared.has(route)) this.#suspects.add(route)
    }
    this.#before = this.#seen ?? new Set()
    this.#seen = now < this.#until ? new Set() : undefined
    if (!this.#seen) this.#before = new Set()
    this.#rest()
    return this.#seen !== undefined
  }

  /**
   * The answer to `request` from a process beside this one: `undefined` when this one answers it, at once or, by the
   * promise, after all.
   */
  answer(a: Arrival, request: Request): Promise<Response | undefined> | undefined {
    if (a.connection?.handed || request.headers.has('upgrade')) return undefined
    if (a.path.startsWith(CHANNEL_PREFIX)) return undefined
    const pattern = this.#routeAt(a.path)
    if (pattern === undefined) return undefined
    const route = `${request.method} ${pattern}`
    this.#seen?.add(route)
    const trial = this.#suspects.has(route)
    if (!trial && !this.#long.has(route)) return undefined
    const asked = this.#asides.ask(request, handedOf(a, trial), a.connection?.acted)
    if (!asked) return undefined
    // One is enough to know.
    this.#suspects.delete(route)
    return asked.then(
      ({ response, took }) => {
        this.#judge(route, trial ? (took ?? 0) : took)
        return response
      },
      (error) => {
        if (trial) this.#suspects.add(route)
        this.#rest()
        if (request.signal.aborted || !(error instanceof AsideError)) throw error
        if (!request.body && (error.untouched || isSafe(request))) return undefined
        throw error
      },
    )
  }

  #judge(route: string, took: number | undefined): void {
    if (took === undefined) return
    const quick = this.#long.get(route)
    if (took >= ASIDE_LONG) this.#long.set(route, 0)
    else if (quick !== undefined && quick + 1 < ASIDE_ANSWERS) this.#long.set(route, quick + 1)
    else {
      this.#long.delete(route)
      this.#cleared.set(route, performance.now() + ASIDE_AGAIN)
    }
    this.#rest()
  }

  #rest(): void {
    this.calm = !this.#seen && this.#suspects.size === 0 && this.#long.size === 0
  }
}

const handedOf = (a: Arrival, trial: boolean): Handed => ({
  trial,
  url: a.seen.url,
  ip: a.ip,
  id: a.id,
  trace: a.trace,
  peer: a.connection?.peer,
  counted: a.connection?.counted,
  acted: a.connection?.acted !== undefined,
  observe: a.observe,
})

/** Gives `a` what the worker has found out that has handed it on. */
export function takeOver(a: Arrival, handed: Handed): void {
  a.seen = readdressed(a.request, new URL(handed.url))
  const { headers } = a.seen
  for (const name of [HANDED_HEADER, ...HOP]) headers.delete(name)
  for (const [name, value] of Object.entries(handed.hop ?? {})) headers.set(name, value)
  a.ip = handed.ip
  a.id = handed.id
  a.trace = handed.trace
  a.observe = handed.observe
}
