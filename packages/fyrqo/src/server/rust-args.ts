/**
 * What goes from TypeScript to Rust as JSON: all of a value, or the reason why not. JSON itself makes `{}` of a `Map` and
 * `null` of `NaN` without a word. `crates/fyrqo/src/js/crossing.rs` says the same on the Rust server.
 */
import { isRecord } from '#config/guards'

/** How many levels of lists and objects a value has at most: far more than data, and less than either side can read. */
const MAX_LEVELS = 100

/** What an object is that JSON has no form for: `is of the class Map`. */
function kindOf(value: object): string {
  // Bun gives a file the prototype of a `Blob`.
  if (value instanceof File) return 'is of the class File'
  const name: unknown = Object.getPrototypeOf(value)?.constructor?.name
  return typeof name === 'string' && name ? `is of the class ${name}` : 'is no plain object'
}

/** How strict the look at a value is. */
export type Crossing =
  /** Plain data only. What stands on a request can be a database pool: its fields are not for Rust. */
  | 'plain'
  /** As `JSON.stringify`: an instance goes with its own fields, a member that is a function is left out. */
  | 'json'

/** Whether an object without fields is all in its JSON: `new String('')`, an empty `Uint8Array`, `{}` of another realm. */
const isWhole = (value: object): boolean =>
  value instanceof String ||
  value instanceof Number ||
  value instanceof Boolean ||
  (ArrayBuffer.isView(value) && !(value instanceof DataView)) ||
  Object.getPrototypeOf(value).constructor?.name === 'Object'

/** Whether an object that is no list is refused for its class. */
function classRefused(value: object, how: Crossing): string | undefined {
  const proto: unknown = Object.getPrototypeOf(value)
  if (proto === null || proto === Object.prototype) return undefined
  if (how === 'plain') return kindOf(value)
  // Its message is no field of its own, so it would be lost.
  if (value instanceof Error) return 'is an Error'
  return Object.keys(value).length === 0 && !isWhole(value) ? kindOf(value) : undefined
}

/** The reason a member gives its holder: the whole value names the member that leads there, those in it add nothing. */
const within = (key: string | number, why: string, level: number): string =>
  level === 0 ? `has \`${key}\`, which ${why},` : why

/**
 * Why a value cannot go to Rust as JSON, or `undefined` when it can. A value that says what its JSON is (`toJSON`, as a
 * `Date` has) can. It runs on every argument of every call, so it makes no lists of entries on its way.
 */
export function notJson(value: unknown, how: Crossing, level = 0): string | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? undefined : `is ${value}`
  if (value === null || value === undefined) return undefined
  if (typeof value === 'function' || typeof value === 'symbol') return `is a ${typeof value}`
  if (typeof value === 'bigint') return 'toJSON' in BigInt.prototype ? undefined : 'is a bigint'
  if (typeof value !== 'object') return undefined
  const inside = level + 1
  if (Array.isArray(value)) {
    if ('toJSON' in value) return undefined
    if (level >= MAX_LEVELS) return `is nested deeper than ${MAX_LEVELS} levels`
    for (let i = 0; i < value.length; i++) {
      const item: unknown = value[i]
      const why = typeof item === 'string' ? undefined : notJson(item, how, inside)
      if (why) return within(i, why, level)
    }
    return undefined
  }
  if (!isRecord(value)) return undefined
  if (typeof value.toJSON === 'function') {
    // Bun's `toJSON` of a form has its fields, and `{}` for a file.
    if (how === 'json' && value instanceof FormData)
      for (const [key, item] of value)
        if (typeof item !== 'string') return within(key, kindOf(item), level)
    return undefined
  }
  if (level >= MAX_LEVELS) return `is nested deeper than ${MAX_LEVELS} levels`
  const refused = classRefused(value, how)
  if (refused) return refused
  for (const key in value) {
    const item = value[key]
    if (typeof item === 'string') continue
    if (how === 'json' && (typeof item === 'function' || typeof item === 'symbol')) continue
    const why = notJson(item, how, inside)
    // An inherited member is not in the JSON.
    if (why && Object.hasOwn(value, key)) return within(key, why, level)
  }
  return undefined
}

/**
 * Whether a value came from JSON that JavaScript reads and Rust does not: half of a character of two units (`"\ud83c"`),
 * or a number beyond all numbers (`1e400`).
 */
export function onlyJavaScriptReads(value: unknown): boolean {
  if (typeof value === 'string') return /\p{Surrogate}/u.test(value)
  if (typeof value === 'number') return !Number.isFinite(value)
  if (Array.isArray(value)) return value.some(onlyJavaScriptReads)
  return isRecord(value) && Object.entries(value).flat().some(onlyJavaScriptReads)
}

/**
 * The arguments of a call of the Rust function `name`, which takes `count`. JavaScript gives a callback more than that
 * (`list.map(slug)`): those are not looked at, as Rust doesn't read them.
 * `to`: the language, for the message.
 */
export function rustArgs(
  name: string,
  args: unknown[],
  count = args.length,
  to = 'Rust',
): unknown[] {
  for (let i = 0; i < Math.min(count, args.length); i++) {
    const why = notJson(args[i], 'json')
    if (why)
      throw new TypeError(
        `${name}: argument ${i + 1} ${why} and cannot go to ${to}: pass plain data`,
      )
  }
  return args
}
