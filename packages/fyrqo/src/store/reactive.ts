/**
 * Fine-grained nested state (RFC 0016): `reactive(value)` reads and writes as plain JavaScript, and each property
 * has its own signal, made on its first read, so only what read a changed property updates. Arrays track by index
 * and by length; `Map` and `Set` by key and by size. `set` writes a whole value into one, property by property.
 */
import { trust } from '#config/guards'
import { batch, computed, createRoot, type Signal, signal, untrack } from '#core'
import { FIELDS, isPlainObject, keyOf, putField } from './shape.ts'

/** What reads all of an object's keys (or a collection's entries) depends on. */
const ALL: unique symbol = Symbol('fyrqo.all')

const proxies = new WeakMap<object, object>()
const raws = new WeakMap<object, object>()
const versions = new WeakMap<object, Map<unknown, Signal<number>>>()

/** Subscribes the running computation to `key` of `target`. */
function track(target: object, key: unknown): void {
  const keys = versions.get(target) ?? new Map<unknown, Signal<number>>()
  versions.set(target, keys)
  const v = keys.get(key) ?? signal(0)
  keys.set(key, v)
  void v.value
}

/** Tells what read `key` of `target` that it changed. */
function trigger(target: object, key: unknown): void {
  const v = versions.get(target)?.get(key)
  if (v) v.value++
}

/** The object behind a reactive one (the value itself otherwise). */
export function toRaw<T>(value: T): T {
  if (!value || typeof value !== 'object') return value
  const raw = raws.get(value)
  // A proxy reads as the object it was made over: that object is a `T` too.
  return raw && trust<T>(raw) ? raw : value
}

const deep = (v: unknown): boolean =>
  isPlainObject(v) || Array.isArray(v) || v instanceof Map || v instanceof Set

const wrap = (v: unknown): unknown => (v && typeof v === 'object' && deep(v) ? make(v) : v)

/** The array methods that change it: run as one write, without subscribing to what they read. */
const MUTATORS = new Set<PropertyKey>([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
])
/** The array methods that look for an item: they compare raw items, so a reactive one is found too. */
const SEARCHES = new Set<PropertyKey>(['includes', 'indexOf', 'lastIndexOf'])

const objects: ProxyHandler<object> = {
  get(target, key, receiver) {
    if (Array.isArray(target)) {
      if (MUTATORS.has(key)) {
        const method: unknown = Reflect.get(Array.prototype, key)
        return typeof method === 'function'
          ? (...args: unknown[]) =>
              untrack(() => batch(() => Reflect.apply(method, receiver, args)))
          : undefined
      }
      if (SEARCHES.has(key)) {
        const method: unknown = Reflect.get(Array.prototype, key)
        return typeof method === 'function'
          ? (...args: unknown[]) => {
              track(target, 'length')
              for (let i = 0; i < target.length; i++) track(target, String(i))
              return Reflect.apply(method, target, args.map(toRaw))
            }
          : undefined
      }
    }
    const value: unknown = Reflect.get(target, key, receiver)
    if (typeof key === 'symbol') return value
    track(target, key)
    return wrap(value)
  },
  set(target, key, value: unknown) {
    const raw = toRaw(value)
    const had = Object.hasOwn(target, key)
    const old: unknown = Object.hasOwn(target, key) ? Reflect.get(target, key) : undefined
    const length = Array.isArray(target) ? target.length : 0
    if (!putField(target, key, raw)) return false
    batch(() => {
      if (!had) trigger(target, ALL)
      if (!had || !Object.is(old, raw)) trigger(target, key)
      if (!Array.isArray(target)) return
      // A longer array tells what read its length; a shorter one, also what read the items it lost.
      if (target.length !== length) trigger(target, 'length')
      for (let i = target.length; i < length; i++) trigger(target, String(i))
    })
    return true
  },
  deleteProperty(target, key) {
    if (!Object.hasOwn(target, key)) return true
    Reflect.deleteProperty(target, key)
    batch(() => {
      trigger(target, key)
      trigger(target, ALL)
    })
    return true
  },
  has(target, key) {
    track(target, key)
    return Reflect.has(target, key)
  },
  ownKeys(target) {
    track(target, Array.isArray(target) ? 'length' : ALL)
    return Reflect.ownKeys(target)
  },
}

/** The methods of a reactive `Map` or `Set`. */
function collection(target: Map<unknown, unknown> | Set<unknown>, proxy: object) {
  const changed = (key: unknown, added: boolean): void =>
    batch(() => {
      trigger(target, key)
      if (added) trigger(target, ALL)
    })
  const entries = function* (): Generator<[unknown, unknown]> {
    track(target, ALL)
    for (const [k, v] of target.entries()) yield [wrap(k), wrap(v)]
  }
  return {
    get: (key: unknown) => {
      track(target, toRaw(key))
      return target instanceof Map ? wrap(target.get(toRaw(key))) : undefined
    },
    has: (key: unknown) => {
      track(target, toRaw(key))
      return target.has(toRaw(key))
    },
    set: (key: unknown, value: unknown) => {
      const k = toRaw(key)
      const v = toRaw(value)
      if (!(target instanceof Map)) return proxy
      const had = target.has(k)
      const old = target.get(k)
      target.set(k, v)
      if (!had || !Object.is(old, v)) changed(k, !had)
      return proxy
    },
    add: (value: unknown) => {
      const v = toRaw(value)
      if (target instanceof Set && !target.has(v)) {
        target.add(v)
        changed(v, true)
      }
      return proxy
    },
    delete: (key: unknown) => {
      const k = toRaw(key)
      const had = target.delete(k)
      if (had) changed(k, true)
      return had
    },
    clear: () => {
      const keys = [...target.keys()]
      target.clear()
      batch(() => {
        for (const k of keys) trigger(target, k)
        trigger(target, ALL)
      })
    },
    forEach: (fn: (value: unknown, key: unknown, c: object) => void) => {
      for (const [k, v] of entries()) fn(v, k, proxy)
    },
    entries,
    keys: function* () {
      for (const [k] of entries()) yield k
    },
    values: function* () {
      for (const [, v] of entries()) yield v
    },
    [Symbol.iterator]:
      target instanceof Map
        ? entries
        : function* () {
            for (const [k] of entries()) yield k
          },
  }
}

const collections: ProxyHandler<object> = {
  get(target, key) {
    if (!(target instanceof Map || target instanceof Set)) return Reflect.get(target, key)
    if (key === 'size') {
      track(target, ALL)
      return target.size
    }
    const methods = methodsOf.get(target)
    return methods && Object.hasOwn(methods, key)
      ? Reflect.get(methods, key)
      : Reflect.get(target, key, target)
  },
}
const methodsOf = new WeakMap<object, object>()

function make<T extends object>(value: T): T {
  const known = proxies.get(value)
  // The proxy made over a `T` reads as one.
  if (known && trust<T>(known)) return known
  const isCollection = value instanceof Map || value instanceof Set
  const proxy = new Proxy<T>(value, isCollection ? collections : objects)
  if (value instanceof Map || value instanceof Set) methodsOf.set(value, collection(value, proxy))
  proxies.set(value, proxy)
  raws.set(proxy, value)
  return proxy
}

/** A plain copy of `value`, read through it (so a computation that makes it reads every part). */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(plain)
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [k, plain(v)]))
  if (value instanceof Set) return new Set([...value].map(plain))
  if (!isPlainObject(value)) return value
  const out: Record<PropertyKey, unknown> = {}
  for (const key of Reflect.ownKeys(value)) putField(out, key, plain(value[key]))
  return out
}

/**
 * Nested state that reads and writes as plain JavaScript; each property is its own signal, so only what read a
 * changed property updates. A store field can be one (it is saved and restored whole).
 *   const user = reactive({ name: 'Ada', address: { city: 'London' } })
 *   user.address.city = 'Paris'
 */
export function reactive<T extends object>(value: T): T {
  const proxy = make(value)
  if (!FIELDS.has(proxy)) {
    // In a root of its own: the field outlives the island that made the object.
    const snapshot = createRoot(() => computed(() => plain(proxy)))
    FIELDS.set(proxy, {
      get value() {
        return snapshot.value
      },
      set value(next: unknown) {
        set(proxy, next)
      },
      peek: () => snapshot.peek(),
    })
  }
  return proxy
}

/**
 * Writes `value` into a reactive object property by property: what is equal stays, so with `reconcile` only what
 * changed updates. Array items with the same `id` (or at the same place, without ids) are written into; others are
 * replaced.
 *   set(user, reconcile(toRaw(user), next))
 */
export function set(target: object, value: unknown): void {
  // Untracked: an effect that writes data in does not depend on what it wrote.
  batch(() => untrack(() => write(target, value)))
}

const same = (a: unknown, b: unknown): boolean => keyOf(a, 'id') === keyOf(b, 'id')

function write(target: object, value: unknown): void {
  const into = (key: PropertyKey, next: unknown): void => {
    const old: unknown = Object.hasOwn(target, key) ? Reflect.get(target, key) : undefined
    const raw = toRaw(old)
    if (Object.is(raw, next)) return
    const nested =
      old &&
      typeof old === 'object' &&
      next &&
      typeof next === 'object' &&
      same(raw, next) &&
      ((Array.isArray(raw) && Array.isArray(next)) || (isPlainObject(raw) && isPlainObject(next)))
    if (nested) write(old, next)
    else if (raws.has(target)) Reflect.set(target, key, next)
    else putField(target, key, next)
  }
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) into(String(i), item)
    Reflect.set(target, 'length', value.length)
    return
  }
  if (!isPlainObject(value)) return
  for (const key of Reflect.ownKeys(target))
    if (!Object.hasOwn(value, key)) Reflect.deleteProperty(target, key)
  for (const key of Reflect.ownKeys(value)) into(key, value[key])
}
