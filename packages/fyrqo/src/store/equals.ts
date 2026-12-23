/**
 * Comparisons for `signal(value, { equals })` and `computed(fn, { equals })` (RFC 0016). They live here, not in the
 * core runtime, so a page that never compares by value never loads them.
 */

/** Own keys, or array items, compared with `Object.is`: a copy with the same contents is equal. */
export function shallow<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (const k of ka)
    if (!Object.hasOwn(b, k) || !Object.is(Reflect.get(a, k), Reflect.get(b, k))) return false
  return true
}

/** Plain objects, arrays, dates, maps and sets compared all the way down (a set of objects in its order). */
export function deep<T>(a: T, b: T): boolean {
  return same(a, b, new Map())
}

function same(a: unknown, b: unknown, seen: Map<object, object>): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false
  // A cycle: equal if it pairs the same objects again.
  if (seen.get(a) === b) return true
  seen.set(a, b)
  if (a instanceof Date && b instanceof Date) return Object.is(a.getTime(), b.getTime())
  // The objects in a `Set`, or as keys of a `Map`, are others in a copy: then all is compared, in its order.
  if (a instanceof Set && b instanceof Set) {
    if (a.size !== b.size) return false
    for (const v of a) if (!b.has(v)) return same([...a], [...b], seen)
    return true
  }
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false
    for (const [k, v] of a)
      if (!b.has(k)) return same([...a], [...b], seen)
      else if (!same(v, b.get(k), seen)) return false
    return true
  }
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  for (const k of ka)
    if (!Object.hasOwn(b, k) || !same(Reflect.get(a, k), Reflect.get(b, k), seen)) return false
  return true
}
