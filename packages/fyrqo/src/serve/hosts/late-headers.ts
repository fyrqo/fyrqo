/**
 * The `Headers` of a text's answer on Node and Deno. Theirs are made in JavaScript, and each look into them takes as long
 * as other work of a small answer: these keep plain names and values in a list. The host's own are made when something
 * asks for more than that list can say, and take its place from then on.
 */
import { standIn, takePlace } from './stand-in.ts'

const Native = globalThis.Headers

type Pair = readonly [name: string, value: string]

/** A name as `Headers` keeps it, and a value that it keeps as it is and that every HTTP message can hold. */
const NAME = /^[a-z0-9-]+$/
const VALUE = /^[!-~](?:[ -~]*[!-~])?$/
const plain = (name: unknown, value: unknown): boolean =>
  typeof name === 'string' &&
  typeof value === 'string' &&
  NAME.test(name) &&
  // Each of these stays a line of its own.
  name !== 'set-cookie' &&
  VALUE.test(value)

const isHeaders = (value: unknown): value is Headers => value instanceof Native

class LateHeaders {
  #pairs: Pair[]
  #made: Headers | undefined

  constructor(pairs: Pair[]) {
    this.#pairs = pairs
  }

  static native(of: unknown): object {
    return typeof of === 'object' && of !== null && #pairs in of ? of.#native() : Object(of)
  }
  /** Its list, while nothing has asked for the host's own. */
  static pairs(headers: Headers): readonly Pair[] | undefined {
    return #pairs in headers && !headers.#made ? headers.#pairs : undefined
  }

  #native(): Headers {
    this.#made ??= new Native(this.#pairs.map(([name, value]) => [name, value]))
    return this.#made
  }
  /** Where the list has `name`, or `undefined` when the host's own have to say. */
  #at(name: string): number | undefined {
    if (this.#made) return undefined
    const at = this.#pairs.findIndex((pair) => pair[0] === name)
    return at >= 0 || (typeof name === 'string' && NAME.test(name)) ? at : undefined
  }
  // All that a call was given goes to the host's own: with nothing at all, that throws.
  get(...given: Parameters<Headers['get']>): string | null {
    const at = this.#at(given[0])
    return at === undefined ? this.#native().get(...given) : (this.#pairs[at]?.[1] ?? null)
  }
  has(...given: Parameters<Headers['has']>): boolean {
    const at = this.#at(given[0])
    return at === undefined ? this.#native().has(...given) : at >= 0
  }
  set(...given: Parameters<Headers['set']>): void {
    const at = this.#at(given[0])
    if (at === undefined || !plain(...given)) this.#native().set(...given)
    else this.#pairs[at < 0 ? this.#pairs.length : at] = [given[0], given[1]]
  }
  append(...given: Parameters<Headers['append']>): void {
    if (this.#at(given[0]) !== -1 || !plain(...given)) this.#native().append(...given)
    else this.#pairs.push([given[0], given[1]])
  }
  delete(...given: Parameters<Headers['delete']>): void {
    const at = this.#at(given[0])
    if (at === undefined) this.#native().delete(...given)
    else if (at >= 0) this.#pairs.splice(at, 1)
  }
  getSetCookie(): string[] {
    return this.#made?.getSetCookie() ?? []
  }
}
standIn(LateHeaders.prototype, Native.prototype, LateHeaders.native, new Native())

/** The pairs `init` gives, when each is plain and names another header. */
function pairsOf(init: HeadersInit | undefined): Pair[] | undefined {
  if (!init) return []
  const kept = isHeaders(init) ? plainPairs(init) : undefined
  if (kept) return [...kept]
  // Another object than a plain one may have an iterator of its own: the host reads it.
  if (!Array.isArray(init) && Object.getPrototypeOf(init) !== Object.prototype) return undefined
  const pairs: Pair[] = []
  for (const pair of Array.isArray(init) ? init : Object.entries(init)) {
    const [name, value] = pair
    if (pair.length !== 2 || !plain(name, value) || pairs.some((p) => p[0] === name))
      return undefined
    pairs.push([name, value])
  }
  return pairs
}

/** `new Headers(init)`. */
export function lateHeaders(init: HeadersInit | undefined): Headers {
  const pairs = pairsOf(init)
  const made = pairs && new LateHeaders(pairs)
  return made && isHeaders(made) ? made : new Native(init)
}

const isInit = (value: unknown): value is HeadersInit | undefined =>
  value === undefined || value instanceof Object

/**
 * Lets `new Headers` make these, on a host whose own are slow (Deno). Called before the app's modules load: one of their
 * classes may extend it.
 */
export function takeHeaders(): void {
  takePlace('Headers', Native, (given) =>
    isInit(given[0]) ? lateHeaders(given[0]) : Reflect.construct(Native, given),
  )
}

/** What `headers` hold, while it is only names and values that every HTTP message can hold; none is `Set-Cookie`. */
export const plainPairs = LateHeaders.pairs
