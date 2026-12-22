/**
 * Updates of nested data held in a signal, immutable style (RFC 0016): each gives the signal a new value that
 * shares every part it didn't change, in one write, so only what reads the changed part updates.
 */
import { trust } from '#config/guards'
import { reconcile } from './reconcile.ts'
import { isPlainObject, isTree, keyOf, putField } from './shape.ts'

/** A value that can be read and written: a `signal`, a `linked` value. */
export interface Writable<T> {
  value: T
  peek(): T
}

type Depth = [never, 0, 1, 2, 3, 4, 5, 6, 7]

/** Every path into `T`: object keys and array indexes, up to eight deep. */
export type Path<T, D extends number = 8> = [D] extends [never]
  ? never
  : T extends readonly (infer U)[]
    ? [number] | [number, ...Path<NonNullable<U>, Depth[D]>]
    : T extends Date | Map<unknown, unknown> | Set<unknown> | ((...args: never[]) => unknown)
      ? never
      : T extends object
        ? {
            [K in keyof T & string]-?: [K] | [K, ...Path<NonNullable<T[K]>, Depth[D]>]
          }[keyof T & string]
        : never

/** The type of the value at `P` in `T`. */
export type At<T, P> = P extends [infer K, ...infer R]
  ? T extends readonly (infer U)[]
    ? R extends []
      ? U
      : At<NonNullable<U>, R>
    : K extends keyof T
      ? R extends []
        ? T[K]
        : At<NonNullable<T[K]>, R>
      : never
  : T

/** `node` with `value` at `path` from `i`: the parts on the path copied, a missing one made. */
function assignAt(node: unknown, path: readonly PropertyKey[], i: number, value: unknown): unknown {
  const key = path[i]
  if (key === undefined) return value
  const container: object = isTree(node) ? node : typeof key === 'number' ? [] : {}
  const old: unknown = Reflect.get(container, key)
  const next = assignAt(old, path, i + 1, value)
  if (container === node && Object.is(old, next) && Object.hasOwn(container, key)) return node
  const copy = Array.isArray(container) ? [...container] : { ...container }
  Reflect.set(copy, key, next)
  return copy
}

/**
 * Sets the value at a path, copying only the objects on it (and making the missing ones). The path and the value
 * are type-checked against the signal's type.
 *   setIn(user, ['address', 'city'], 'Paris')
 */
export function setIn<T, const P extends Path<T>>(
  target: Writable<T>,
  path: P,
  value: At<T, P>,
): void {
  const old = target.peek()
  const next = assignAt(old, path, 0, value)
  // Rebuilt along a path of `T` with a value of the type at that path: still a `T`.
  if (trust<T>(next)) target.value = next
}

/** Every part of `T` optional, deeply: what `merge` takes. */
export type DeepPartial<T> = T extends readonly (infer U)[]
  ? readonly DeepPartial<U>[]
  : T extends Date | Map<unknown, unknown> | Set<unknown> | ((...args: never[]) => unknown)
    ? T
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> | undefined }
      : T

/** Options of `merge`. */
export interface MergeOptions {
  /** Arrays in the partial: `replace` the old one (default), `concat` to it, or merge items `byKey`. */
  arrays?: 'replace' | 'concat' | 'byKey'
  /** The field that identifies an item for `arrays: 'byKey'`. Default `'id'`. */
  key?: string
}

const warn = (message: string): void => {
  // The build inlines `import.meta.env.DEV`, so production bundles drop the warning.
  if (import.meta.env.DEV) console.warn(`[fyrqo] merge: ${message}`)
}

function mergeValue(old: unknown, patch: unknown, options: Required<MergeOptions>): unknown {
  if (patch === undefined) return old
  if (Array.isArray(patch)) {
    if (!Array.isArray(old)) {
      if (old !== undefined && old !== null)
        warn('an array over a value that is not one; the array wins')
      return patch
    }
    if (options.arrays === 'concat') return [...old, ...patch]
    if (options.arrays === 'replace') return patch
    const out = [...old]
    for (const item of patch) {
      const k = keyOf(item, options.key)
      const at = k === undefined ? -1 : out.findIndex((o) => keyOf(o, options.key) === k)
      if (at < 0) out.push(item)
      else out[at] = mergeValue(out[at], item, options)
    }
    return out
  }
  if (!isPlainObject(patch)) return patch
  if (Array.isArray(old)) warn('an object over an array; the object wins')
  const base = isPlainObject(old) ? old : {}
  const out: Record<PropertyKey, unknown> = { ...base }
  for (const key of Reflect.ownKeys(patch))
    putField(
      out,
      key,
      mergeValue(Object.hasOwn(base, key) ? base[key] : undefined, patch[key], options),
    )
  return out
}

/**
 * Deep-merges a partial into the value: `undefined` leaves a part as it is, `null` sets it, a missing object is
 * made. Only what differs is copied.
 *   merge(user, { address: { zip: 'W1' } })
 */
export function merge<T>(
  target: Writable<T>,
  patch: DeepPartial<T>,
  options: MergeOptions = {},
): void {
  const old = target.peek()
  const merged = mergeValue(old, patch, {
    arrays: options.arrays ?? 'replace',
    key: options.key ?? 'id',
  })
  // A partial of `T` merged into a `T`: a `T`.
  if (trust<T>(merged)) target.value = reconcile(old, merged)
}

/** Options of `upsert` and `remove` by key. */
export interface KeyOptions {
  /** The field that identifies an item. Default `'id'`. */
  key?: string
}

/**
 * Replaces the items with `item`'s key by it (its fields over theirs), or adds it when none has that key. For a
 * partial update by key, `merge(list, [patch], { arrays: 'byKey' })`.
 *   upsert(todos, { id: 2, title: 'Write docs', done: true })
 */
export function upsert<U extends object>(
  target: Writable<U[]>,
  item: U,
  options: KeyOptions = {},
): void {
  const key = options.key ?? 'id'
  const k = keyOf(item, key)
  const list = target.peek()
  let found = false
  const next = list.map((old) => {
    if (k === undefined || keyOf(old, key) !== k) return old
    found = true
    return { ...old, ...item }
  })
  target.value = found ? next : [...list, item]
}

/**
 * Removes the items a test picks, or the items with a key.
 *   remove(todos, (t) => t.done)
 *   remove(todos, 2)
 */
export function remove<U>(
  target: Writable<U[]>,
  which: ((item: U, index: number) => boolean) | string | number,
  options: KeyOptions = {},
): void {
  const key = options.key ?? 'id'
  const list = target.peek()
  const next = list.filter((item, i) =>
    typeof which === 'function' ? !which(item, i) : keyOf(item, key) !== which,
  )
  if (next.length !== list.length) target.value = next
}

/**
 * Moves the item at `from` to `to` (both clamped to the list).
 *   move(todos, 0, 3)
 */
export function move<U>(target: Writable<U[]>, from: number, to: number): void {
  const list = target.peek()
  const last = list.length - 1
  const a = Math.max(0, Math.min(from, last))
  const b = Math.max(0, Math.min(to, last))
  if (a === b) return
  const next = [...list]
  next.splice(b, 0, ...next.splice(a, 1))
  target.value = next
}
