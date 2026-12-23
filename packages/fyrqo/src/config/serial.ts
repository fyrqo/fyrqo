/**
 * The serialized form of state that crosses from the server to the browser and into storage (RFC 0016): JSON that
 * keeps `Date`, `Map`, `Set`, `BigInt`, `URL`, `RegExp`, `undefined`, `NaN`, `±Infinity`, `-0` and repeated or
 * circular references. The Rust runtime writes the same bytes (`crates/fyrqo/src/serial.rs`); the fixtures in
 * `packages/fyrqo/test/spec/fixtures/serial.json` hold both to them.
 *
 * The form: an array of nodes, the first being the value. A container refers to its parts by their index in the
 * array, so a part used twice is written once. A node is a string, a finite number, a boolean or `null`; an array
 * of indexes; an object of indexes; or a tagged array whose first item names the type:
 * `["Date", iso]`, `["Map", key, value, …]`, `["Set", item, …]`, `["BigInt", digits]`, `["URL", href]`,
 * `["RegExp", source, flags]`. Negative indexes are the values JSON has no node for (`SPECIAL`), and a value that
 * is one of them is written as that number alone. Nodes are numbered depth first, parts in order (an object's in
 * `Object.keys` order, a map's key before its value), and equal strings, numbers, booleans and `null`s share one.
 */
import { isPlainObject } from './guards.ts'

declare const __FYRQO_BROWSER__: true | undefined

/**
 * The values written as a negative index: `-1 - i` is `SPECIAL[i]`. `-2` is an array's missing item (`[1, , 3]`),
 * which no value stands for.
 */
export const SPECIAL: readonly unknown[] = [
  undefined,
  undefined,
  Number.NaN,
  Infinity,
  -Infinity,
  -0,
]
const HOLE = -2

/** A value that can't be serialized, with where it was. */
export class SerialError extends Error {
  /** What it was, without where: `a function can't be serialized`. */
  readonly reason: string
  /** Where in the value it was: `.user.avatar`, `[2]`, or `''` for the value itself. */
  readonly path: string
  constructor(reason: string, path: string) {
    super(path ? `${reason} at ${path}` : reason)
    this.name = 'SerialError'
    this.reason = reason
    this.path = path
  }
}

/** The negative index of a value JSON has no node for, else `undefined`. */
function special(v: unknown): number | undefined {
  if (v !== undefined && typeof v !== 'number') return undefined
  const i = SPECIAL.findIndex((x, k) => k !== 1 && Object.is(x, v))
  return i < 0 ? undefined : -1 - i
}

/** Where a part is, kept as links to its container: the path text is made only for an error. */
interface Where {
  readonly up: Where | null
  readonly part: string
}
const pathOf = (w: Where | null): string => (w ? pathOf(w.up) + w.part : '')

/**
 * `value` as the serialized form: a JSON value (`JSON.stringify` it, or write it in a JSON document). `exact`: only
 * what is read back as it was, so no instance of a class, of which `toJSON` keeps a text or its fields; only servers
 * ask for it, and no bundle for a browser has it.
 */
export function serialize(value: unknown, exact?: boolean): unknown[] | number {
  const alone = special(value)
  if (alone !== undefined) return alone
  const nodes: unknown[] = []
  const seen = new Map<unknown, number>()

  const index = (v: unknown, where: Where | null): number => {
    const s = special(v)
    if (s !== undefined) return s
    const known = seen.get(v)
    if (known !== undefined) return known
    const i = nodes.length
    seen.set(v, i)
    nodes.push(null)
    nodes[i] = node(v, where)
    return i
  }
  const at = (up: Where | null, part: string): Where => ({ up, part })

  const node = (v: unknown, where: Where | null): unknown => {
    if (v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number')
      return v
    if (typeof v === 'bigint') return ['BigInt', v.toString()]
    const fail = (what: string): never => {
      throw new SerialError(`${what} can't be serialized`, pathOf(where))
    }
    if (typeof v !== 'object') return fail(`a ${typeof v}`)
    if (v instanceof Date) return ['Date', Number.isNaN(v.getTime()) ? '' : v.toISOString()]
    if (v instanceof URL) return ['URL', v.href]
    if (v instanceof RegExp) return ['RegExp', v.source, v.flags]
    if (v instanceof Map || v instanceof Set) {
      const out: unknown[] = [v instanceof Map ? 'Map' : 'Set']
      let n = 0
      for (const [k, item] of v.entries()) {
        if (v instanceof Map) out.push(index(k, at(where, `<key ${n}>`)))
        out.push(index(item, at(where, `<${v instanceof Map ? 'value' : 'item'} ${n++}>`)))
      }
      return out
    }
    if (Array.isArray(v)) {
      const out: number[] = []
      for (let i = 0; i < v.length; i++)
        out.push(Object.hasOwn(v, i) ? index(v[i], at(where, `[${i}]`)) : HOLE)
      return out
    }
    if (isPlainObject(v)) {
      const out: Record<string, number> = {}
      for (const key of Object.keys(v)) out[key] = index(v[key], at(where, `.${key}`))
      return out
    }
    if (typeof __FYRQO_BROWSER__ === 'undefined' && exact)
      return fail(`a ${v.constructor?.name || 'object'} (a class)`)
    const toJSON: unknown = Reflect.get(v, 'toJSON')
    if (typeof toJSON === 'function') return node(Reflect.apply(toJSON, v, []), where)
    return fail(`a ${v.constructor?.name || 'object'} (without toJSON)`)
  }

  index(value, null)
  return nodes
}

/** `value` serialized, as JSON text. */
export const stringify = (value: unknown): string => JSON.stringify(serialize(value))

/** How each tagged node is read back, from its string parts (a `Map` and a `Set` are read by `deserialize`). */
const TAGS: Record<string, (...parts: string[]) => unknown> = {
  Date: (iso) => new Date(iso === '' ? Number.NaN : iso),
  BigInt: (digits) => BigInt(digits),
  URL: (href) => new URL(href),
  RegExp: (source, flags) => new RegExp(source, flags),
}

const isText = (v: unknown): v is string => typeof v === 'string'

/** The value a serialized form stands for. Throws a `SerialError` on data that isn't one. */
export function deserialize(form: unknown): unknown {
  const bad = (): never => {
    throw new SerialError('not serialized data', '')
  }
  const fromSpecial = (n: number): unknown =>
    n < -SPECIAL.length || n === HOLE ? bad() : SPECIAL[-1 - n]
  if (typeof form === 'number') return fromSpecial(form)
  if (!Array.isArray(form) || !form.length) return bad()
  const nodes: readonly unknown[] = form
  const made = new Map<number, unknown>()
  const keep = <T>(i: number, v: T): T => {
    made.set(i, v)
    return v
  }

  const at = (i: unknown): unknown => {
    if (typeof i !== 'number' || !Number.isInteger(i) || i >= nodes.length) return bad()
    if (i < 0) return fromSpecial(i)
    if (made.has(i)) return made.get(i)
    const n = nodes[i]
    if (n === null || typeof n !== 'object') return keep(i, n)
    if (!Array.isArray(n)) {
      const out = keep<Record<string, unknown>>(i, {})
      // Defined, not assigned: a `__proto__` key is a field, never the object's prototype.
      for (const [k, j] of Object.entries(n))
        Object.defineProperty(out, k, {
          value: at(j),
          enumerable: true,
          writable: true,
          configurable: true,
        })
      return out
    }
    const [tag, ...rest] = n
    if (!isText(tag)) {
      const out = keep<unknown[]>(i, [])
      out.length = n.length
      n.forEach((j, k) => {
        if (j !== HOLE) out[k] = at(j)
      })
      return out
    }
    if (tag === 'Map') {
      const out = keep(i, new Map<unknown, unknown>())
      for (let k = 0; k + 1 < rest.length; k += 2) out.set(at(rest[k]), at(rest[k + 1]))
      return out
    }
    if (tag === 'Set') {
      const out = keep(i, new Set<unknown>())
      for (const j of rest) out.add(at(j))
      return out
    }
    const read = TAGS[tag]
    const parts = rest.filter(isText)
    return read && parts.length === rest.length ? keep(i, read(...parts)) : bad()
  }

  return at(0)
}

/** The value serialized in JSON text. */
export const parse = (text: string): unknown => deserialize(JSON.parse(text))
