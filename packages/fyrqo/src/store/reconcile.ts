/**
 * `reconcile(old, next)` (RFC 0016): `next`, with every part that is deep-equal to the old value given back as the
 * old object. Equal data is the very same reference (nothing updates); one changed array item makes a new array
 * where only that item is new (only its row updates). Stores apply it to data that arrives from outside: the
 * server's snapshot, the saved copy and other tabs' changes, and resources to their results.
 */

export interface ReconcileOptions {
  /**
   * The field that identifies an array item, so a reordered list keeps its objects. Default `'id'`, used only when
   * the items have one; items without it are matched by position.
   */
  key?: string
}

/** Plain data: an array or an object made by `{}` / `JSON.parse`, the shapes reconcile looks into. */
const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (typeof v !== 'object' || v === null) return false
  const proto: unknown = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** `next`, sharing what is equal to `old`. */
export function reconcile<T>(old: unknown, next: T, options: ReconcileOptions = {}): T {
  const out = merge(old, next, options.key ?? 'id')
  return isNext(out, next) ? out : next
}

/**
 * The result has `next`'s shape: every part of it is `next`'s own, or an old part that is deep-equal to it. The
 * one place that says so to the type checker.
 */
const isNext = <T>(_value: unknown, _next: T): _value is T => true

function merge(old: unknown, next: unknown, key: string): unknown {
  if (Object.is(old, next)) return old
  if (Array.isArray(next)) return Array.isArray(old) ? mergeArray(old, next, key) : next
  if (next instanceof Date)
    return old instanceof Date && Object.is(old.getTime(), next.getTime()) ? old : next
  if (!isPlain(next) || !isPlain(old)) return next
  const keys = Object.keys(next)
  let same = keys.length === Object.keys(old).length
  const out: Record<string, unknown> = {}
  for (const k of keys) {
    const v = Object.hasOwn(old, k) ? merge(old[k], next[k], key) : next[k]
    if (!Object.hasOwn(old, k) || !Object.is(v, old[k])) same = false
    out[k] = v
  }
  return same ? old : out
}

const keyOf = (item: unknown, key: string): unknown => (isPlain(item) ? item[key] : undefined)

function mergeArray(old: unknown[], next: unknown[], key: string): unknown[] {
  const keys = next.map((item) => keyOf(item, key))
  // By key when every new item has one and no key repeats; by position otherwise.
  const keyed = !keys.includes(undefined)
  const unique = new Set(keys).size === keys.length
  // The build inlines `import.meta.env.DEV`, so production bundles drop the warning.
  if (import.meta.env.DEV && keyed && !unique)
    console.warn(`[fyrqo] reconcile: items share a ${key}; matched by position`)
  const byKey = keyed && unique ? new Map(old.map((item) => [keyOf(item, key), item])) : null
  let same = old.length === next.length
  const out = next.map((item, i) => {
    const before = byKey ? byKey.get(keys[i]) : old[i]
    const v = before === undefined ? item : merge(before, item, key)
    if (!Object.is(v, old[i])) same = false
    return v
  })
  return same ? old : out
}

/**
 * How data from outside is written under a `reconcile` option (`true` or absent: by `id`; `false`: as it comes),
 * shared by stores and resources.
 */
export function reconciler(
  option: boolean | ReconcileOptions | undefined,
): <T>(old: unknown, next: T) => T {
  if (option === false) return (_old, next) => next
  const options = option === true || option === undefined ? {} : option
  return (old, next) => reconcile(old, next, options)
}
