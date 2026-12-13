/** The shapes the store's helpers walk (`reconcile`, drafts, `merge`, `reactive`), one copy for all of them. */

/** An object literal's kind of object: its prototype is `Object.prototype` or none (not a class instance). */
export const isPlainObject = (v: unknown): v is Record<PropertyKey, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false
  const proto: unknown = Object.getPrototypeOf(v)
  return proto === Object.prototype || proto === null
}

/** A plain object or an array: data the helpers go into part by part. */
export const isTree = (v: unknown): v is Record<PropertyKey, unknown> | unknown[] =>
  Array.isArray(v) || isPlainObject(v)

/** An item's `key` field (`id` by default), `undefined` for an item that isn't a plain object. */
export const keyOf = (item: unknown, key: string): unknown =>
  isPlainObject(item) ? item[key] : undefined

/** A store field that is not a signal (a `reactive` object): its plain value, read and written whole. */
export interface Field {
  value: unknown
  peek(): unknown
}

/** The fields `reactive` objects offer stores, by object: stores read this, and don't load `reactive` itself. */
export const FIELDS = new WeakMap<object, Field>()

/** The field a store value offers (a `reactive` object), if it offers one. */
export const fieldOf = (v: unknown): Field | undefined =>
  v && typeof v === 'object' ? FIELDS.get(v) : undefined
