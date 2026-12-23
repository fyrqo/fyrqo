/**
 * Fine-grained nested state (RFC 0016): `reactive(value)` reads and writes as plain JavaScript, and each property
 * has its own signal, made on its first read, so only what read a changed property updates. Arrays track by index
 * and by length; `Map` and `Set` by key and by size. `set` writes a whole value into one, property by property.
 *
 * A state is made of objects of its own. What the app puts in is copied on the way in, so a constant, a default or a
 * saved step never changes with the state. What was read from the state and is put back is recognized, so a row that
 * a `filter` kept is the same row.
 */
import { trust } from '#config/guards'
import { batch, computed, createRoot, type Signal, signal, untrack } from '#core'
import { alike, FIELDS, isPlainObject, keyOf, putField, UNDO, type Undo } from './shape.ts'

/** What reads which keys an object has (or how many entries a collection has) depends on. */
const KEYS: unique symbol = Symbol('fyrqo.keys')
/** What goes over a whole object depends on: any change in it. */
const ALL: unique symbol = Symbol('fyrqo.all')

/** What a state knows of the plain objects outside. */
interface State {
  /** By an object the app gave: the copy made of it. Given again, it is the same object in the state too. */
  readonly given: WeakMap<object, object>
  /** By an object of a plain copy of the state: the state's object it stands for. Only `set` goes by it. */
  readonly known: WeakMap<object, object>
  /** The outermost object. */
  root?: object
}
const newState = (): State => ({ given: new WeakMap(), known: new WeakMap() })
/** The values of an object by key, in order (a `Set`: its members by themselves). */
type Contents = Map<unknown, unknown>

/** One object of a state. */
interface Part {
  /** The object itself: the app reads its proxy. */
  readonly raw: object
  readonly state: State
  /** Whether it has more than data: getters and setters are code and stay what they are, a list can have names. */
  readonly extra: boolean
  /** Whether there may be objects in it. */
  nested: boolean
  proxy?: object
  /** A counter per key that was read, raised when it changes. */
  signals?: Map<unknown, Signal<number>>
  /** What a `Map` or `Set` answers to. */
  methods?: object
}

/** Every object of every state, by itself and by its proxy. */
const parts = new WeakMap<object, Part>()

const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null
const isName = (key: unknown): key is string | symbol =>
  typeof key === 'string' || typeof key === 'symbol'
const partOf = (v: unknown): Part | undefined => (isObject(v) ? parts.get(v) : undefined)

/** Subscribes the running computation to `key` of `part`. */
function track(part: Part, key: unknown): void {
  part.signals ??= new Map()
  let s = part.signals.get(key)
  if (!s) {
    s = signal(0)
    part.signals.set(key, s)
  }
  void s.value
}

/** Tells what read one of `keys` that it changed (`KEYS`: which keys there are), and what read all of `part`. */
function tell(part: Part, keys: unknown[]): void {
  const { signals } = part
  if (!signals) return
  keys.push(ALL)
  // An optimistic update has nothing to put back here: that it is taken back is one more change.
  const { update } = UNDO
  UNDO.update = undefined
  batch(() => {
    // `update`: an effect that writes a state does not follow it.
    for (const key of keys) signals.get(key)?.update((n) => n + 1)
  })
  UNDO.update = update
}

/** The object behind a reactive one (the value itself otherwise). */
export function toRaw<T>(value: T): T {
  const raw = partOf(value)?.raw
  // A proxy reads as the object it was made over: that object is a `T` too.
  return raw && trust<T>(raw) ? raw : value
}

const isCollection = (o: unknown): o is Map<unknown, unknown> | Set<unknown> =>
  o instanceof Map || o instanceof Set
const deep = (v: unknown): v is object => isPlainObject(v) || Array.isArray(v) || isCollection(v)

/** Only an object of the same kind is written into. */
const kind = (o: object): number =>
  Array.isArray(o) ? 1 : o instanceof Map ? 2 : o instanceof Set ? 3 : 0

/** How a getter, a setter or a hidden property of `o` is defined: that is copied, not its value. */
function special(o: object, key: PropertyKey): PropertyDescriptor | undefined {
  const d = Reflect.getOwnPropertyDescriptor(o, key)
  return d && !('value' in d && (d.enumerable || Array.isArray(o))) ? d : undefined
}

/** The setter that `o` has from its class for `key`. Not `__proto__`, which the last prototype has. */
const inherited = (o: object, key: PropertyKey): unknown => {
  const proto: object | null = Object.getPrototypeOf(o)
  return proto && (special(o, key)?.set ?? inherited(proto, key))
}

/** What `o` has besides plain values: objects (1), or also getters, hidden properties or names on a list (2). */
function level(o: object): number {
  if (Array.isArray(o)) return Object.keys(o).length > o.length ? 2 : 1
  if (isCollection(o)) return Reflect.ownKeys(o).length ? 2 : 1
  let most = 0
  for (const key of Reflect.ownKeys(o)) {
    if (special(o, key)) return 2
    if (isObject(Reflect.get(o, key))) most = 1
  }
  return most
}

/** What is in `of`: the items of a list, else each key and its value. Without what is code in the state's `raw`. */
function inside(of: object, raw: object): unknown[] {
  const extra = parts.get(raw)?.extra
  if (Array.isArray(of) && !extra) return of
  const out: unknown[] = []
  if (isCollection(of)) for (const [key, v] of of.entries()) out.push(key, v)
  else
    for (const key of Reflect.ownKeys(of))
      if (!extra || !special(raw, key)) out.push(key, Reflect.get(of, key))
  return out
}

const pairs = (all: unknown[]): Contents => {
  const out: Contents = new Map()
  for (let i = 0; i < all.length; i += 2) out.set(all[i], all[i + 1])
  return out
}
const contents = (of: object, raw: object): Contents => pairs(inside(of, raw))

/** The keys that `a` and `b` have another value for. */
const changes = (a: Contents, b: Contents): unknown[] =>
  [...new Set([...a.keys(), ...b.keys()])].filter(
    (key) => a.has(key) !== b.has(key) || !Object.is(a.get(key), b.get(key)),
  )

/** Another object of the kind of `from` that holds the same. If it is `extra`, its getters stay getters. */
function shell(from: object, extra: boolean): object {
  const out: object = Array.isArray(from)
    ? from.slice()
    : from instanceof Map
      ? new Map(from)
      : from instanceof Set
        ? new Set(from)
        : extra
          ? {}
          : { ...from }
  if (extra)
    for (const key of Reflect.ownKeys(from)) {
      const d = special(from, key)
      if (d) Reflect.defineProperty(out, key, d)
      else putField(out, key, Reflect.get(from, key))
    }
  const proto: object | null = Object.getPrototypeOf(from)
  return Object.getPrototypeOf(out) === proto ? out : Object.setPrototypeOf(out, proto)
}

/** Puts `part(v)` in the place of each object `v` in `out`. */
function nest(out: object, extra: boolean, part: (v: unknown) => unknown): void {
  if (isCollection(out)) {
    const all = [...out.entries()]
    out.clear()
    for (const [key, v] of all) put(out, part(key), part(v))
  } else if (Array.isArray(out) && !extra)
    out.forEach((v, i) => {
      if (isObject(v)) out[i] = part(v)
    })
  else
    for (const key of Reflect.ownKeys(out)) {
      const v: unknown = extra && special(out, key) ? undefined : Reflect.get(out, key)
      if (isObject(v)) Reflect.set(out, key, part(v))
    }
}

function put(to: Map<unknown, unknown> | Set<unknown>, key: unknown, value: unknown): void {
  if (to instanceof Map) to.set(key, value)
  else to.add(key)
}

/** Whether `raw`, the copy of `value`, still holds what that does: the same values, and the copies of its objects. */
function holds(raw: object, value: object, given: State['given'], seen = new Set()): boolean {
  if (seen.has(value)) return true
  seen.add(value)
  const mine = inside(raw, raw)
  const theirs = inside(value, raw)
  return (
    mine.length === theirs.length &&
    mine.every((a, i) => {
      const b = toRaw(theirs[i])
      const copy = isObject(b) && given.get(b)
      return Object.is(a, b) || (!!copy && copy === a && holds(copy, b, given, seen))
    })
  )
}

/** The state's own object for `value`: the copy it made before if that still holds the same, or a new one. */
function adopt(value: object, state: State, seen: Map<object, object>): object {
  const done = seen.get(value)
  if (done) return done
  const copy = state.given.get(value)
  if (copy && holds(copy, value, state.given)) return copy
  const has = level(value)
  const raw = shell(value, has > 1)
  const part: Part = { raw, state, extra: has > 1, nested: has > 0 }
  parts.set(raw, part)
  state.root ??= raw
  // What an optimistic update makes goes with the place it was put in: only how the update leaves it is kept.
  const { update } = UNDO
  update?.marks.set(part, () => {
    const after = shell(raw, part.extra)
    update.made.set(raw, after)
    return left(raw, after, () => {})
  })
  state.given.set(value, raw)
  seen.set(value, raw)
  if (has) nest(raw, has > 1, (v) => own(v, state, seen))
  return raw
}

/** `value` as a state keeps it: an object of a state (or its proxy) as that object, another one as a copy. */
const own = (value: unknown, state: State, seen?: Map<object, object>): unknown =>
  partOf(value)?.raw ?? (deep(value) ? adopt(value, state, seen ?? new Map()) : value)

/** What `v` is looked up by in `part`: the state's object that it is a proxy of, or that is a copy of it. */
const find = (part: Part, v: unknown): unknown =>
  partOf(v)?.raw ?? ((isObject(v) && part.state.given.get(v)) || v)

/** Before a change: an optimistic update that is running learns how to take it back. */
function remember(part: Part): void {
  const { update } = UNDO
  if (!update || update.marks.has(part)) return
  const { raw, extra } = part
  const before = shell(raw, extra)
  update.marks.set(part, () => {
    const after = shell(raw, extra)
    return left(raw, after, (later) => undo(part, before, after, raw, update.made, later?.after))
  })
}

/** How an optimistic update left `raw`: `after` is a copy of it from then. */
const left = (raw: object, after: object, back: Undo['back']): Undo => ({
  after,
  same: () => alike(inside(raw, raw), inside(after, raw)),
  back,
})

/** Lets `run` change the state's own `list` from `at` on, and tells what read an item that is another one now. */
function relist<T>(part: Part, list: unknown[], at: number, run: () => T): T {
  const old = list.slice(at)
  const { length } = list
  remember(part)
  const out = run()
  const keys: unknown[] = []
  for (let i = at; i < Math.max(length, list.length); i++)
    if (!Object.is(old[i - at], list[i])) keys.push(String(i))
  if (list.length !== length) keys.push('length', KEYS)
  if (keys.length) tell(part, keys)
  return out
}

/** Makes `part` hold `next` (as `inside` gives it) and nothing else, in that order, and tells what read what differs. */
function refill(part: Part, next: unknown[]): void {
  const { raw } = part
  if (Array.isArray(raw)) {
    relist(part, raw, 0, () => {
      raw.length = 0
      raw.length = next.length
      next.forEach((v, i) => {
        raw[i] = v
      })
    })
    return
  }
  const had = inside(raw, raw)
  if (alike(had, next)) return
  const old = pairs(had)
  const now = pairs(next)
  const keys = [...now.keys()]
  const moved = !alike([...old.keys()], keys)
  const changed = changes(old, now)
  remember(part)
  if (isCollection(raw)) {
    raw.clear()
    for (const [key, v] of now) put(raw, key, v)
  } else {
    part.nested = true
    // The keys of an object stand in the order they came in: to change it, they come in again.
    if (moved) for (const key of old.keys()) if (isName(key)) Reflect.deleteProperty(raw, key)
    for (const key of moved ? keys : changed) if (isName(key)) putField(raw, key, now.get(key))
  }
  tell(part, moved ? [...changed, KEYS] : changed)
}

/**
 * Takes back what an update did to `part`, which held `before` and then `after`. What something else changed in `now`
 * since then stays. `made` has the objects the update made, as it left them. `later`: how an update that stays left it.
 */
function undo(
  part: Part,
  before: object,
  after: object,
  now: object,
  made: Map<object, object>,
  later?: unknown,
): void {
  // An object the update put in the place of another one: the old one is back, with what changed in the new one.
  const swap = (old: unknown, by: unknown): void => {
    const to = partOf(old)
    const left = isObject(by) && made.get(by)
    if (!to || !left || kind(left) !== kind(to.raw)) return
    if (!Object.is(keyOf(by, 'id'), keyOf(old, 'id'))) return
    made.delete(by)
    undo(to, shell(to.raw, to.extra), left, by, made)
  }
  if (Array.isArray(before) && Array.isArray(after) && Array.isArray(now)) {
    const gone = new Set(before)
    for (const v of after) gone.delete(v)
    if (before.length === after.length)
      for (const [i, v] of before.entries()) if (gone.has(v)) swap(v, after[i])
    refill(part, alike(now, after) ? before : rebase(now, before, after))
    return
  }
  const next = contents(before, part.raw)
  const at = contents(now, part.raw)
  for (const by of [now, later])
    if (isObject(by))
      for (const key of changes(contents(after, part.raw), contents(by, part.raw)))
        if (at.has(key)) next.set(key, at.get(key))
        else next.delete(key)
  for (const [key, v] of next) swap(v, at.get(key))
  refill(part, [...next].flat())
}

/** The list `now` without what an update put in, and with what it took out: it made `after` of `before`. */
function rebase(now: unknown[], before: unknown[], after: unknown[]): unknown[] {
  type Counts = Map<unknown, number>
  const count = (items: unknown[], by = 1, to: Counts = new Map()): Counts => {
    for (const v of items) to.set(v, (to.get(v) ?? 0) + by)
    return to
  }
  /** Counts one `v` off, if there is one left. */
  const take = (from: Counts, v: unknown): boolean => {
    const n = from.get(v) ?? 0
    from.set(v, n - 1)
    return n > 0
  }
  const added = count(after, 1, count(before, -1))
  const next = [...now]
    .reverse()
    .filter((v) => !take(added, v))
    .reverse()
  const gone = count(before, 1, count(after, -1))
  // What is there again (the server sent it) is not put in twice.
  const there = count(next)
  const ids = new Set(next.map((v) => keyOf(v, 'id')))
  for (const [i, v] of before.entries()) {
    const id = keyOf(v, 'id')
    if (!take(there, v) && take(gone, v) && (id === undefined || !ids.has(id))) next.splice(i, 0, v)
  }
  return next
}

/** Every object in `value`. */
function every(value: unknown, all = new Set<object>()): Set<object> {
  const o = toRaw(value)
  if (deep(o) && !all.has(o)) {
    all.add(o)
    if (parts.get(o)?.nested !== false) for (const v of inside(o, o)) every(v, all)
  }
  return all
}

/**
 * Writes `value` over what `top` holds. Each object in it is written into the one it stands for: the one it is a copy
 * of, else the item with the same `id`, or without ids the one in the same place. Without one it is new.
 */
function write(top: Part, value: object): void {
  const { state } = top
  const all = every(value)
  // One that is in another part of the state is not written into; one that was taken out of the state comes back.
  const here = top.raw === state.root ? undefined : every(top.raw)
  /** What is written into no more: what is in `value` itself, and what stands for an object in it. */
  const taken = new Set(all).add(top.raw)
  const placed = new Map([[value, top.raw]])
  /** The objects of `value` that have one to be written into. */
  const open = new Set<object>()
  const claim = (from: object, to: object): void => {
    if (taken.has(to) || placed.has(from)) return
    taken.add(to)
    placed.set(from, to)
    open.add(from)
  }
  for (const from of all) {
    const to = state.known.get(from)
    if (to && (!here || here.has(to))) claim(from, to)
  }
  const fill = (part: Part, from: object): void => {
    const { raw } = part
    let old: Contents | undefined
    let rows: Contents | undefined
    const at = (key: unknown): unknown => {
      old ??= contents(raw, raw)
      return old.get(key)
    }
    const place = (v: unknown, was?: () => unknown): unknown => {
      const o = toRaw(v)
      if (!deep(o) || partOf(o)?.state === state) return o
      if (!placed.has(o)) {
        const id = keyOf(o, 'id')
        // An id is one of its list: two fields of an object can have the same.
        if (id !== undefined && (Array.isArray(raw) || raw instanceof Set))
          rows ??= new Map([...raw].map((row) => [keyOf(row, 'id'), row]))
        // A row of another state is not written over with another row of it: it is put in instead.
        for (const to of [was?.(), rows?.get(id)].map(partOf))
          if (to && (to.state === state || !partOf(o)) && kind(to.raw) === kind(o))
            if (Object.is(keyOf(to.raw, 'id'), id)) claim(o, to.raw)
      }
      return placed.get(o) ?? own(o, state, placed)
    }
    const next = Array.isArray(from) ? from : inside(from, raw)
    refill(
      part,
      Array.isArray(raw)
        ? next.map((v, i) => place(v, () => raw[i]))
        : next.map((v, i) => place(v, i % 2 ? () => at(place(next[i - 1])) : undefined)),
    )
  }
  fill(top, value)
  // What is written adds the objects in it.
  for (const from of open) {
    const part = partOf(placed.get(from))
    if (part) fill(part, from)
  }
}

/** The array methods that change it: each is one write. */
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
/** The array methods that look for an item: they compare the state's objects, so a reactive one is found too. */
const SEARCHES = new Set<PropertyKey>(['includes', 'indexOf', 'lastIndexOf'])
/** The array methods that call a function with every item: one subscription does for all of them. */
const WHOLE = new Set<PropertyKey>(['filter', 'flatMap', 'forEach', 'map', 'reduce', 'reduceRight'])

/** Goes over `items`, subscribed to all of `part` (or only to which keys there are). */
function* walk<T>(
  part: Part,
  items: Iterable<T>,
  out: (item: T) => unknown,
  key: symbol = ALL,
): Generator<unknown> {
  track(part, key)
  for (const item of items) yield out(item)
}

/** A function of the app that is called with items of a state: it gets them reactive. */
const calling = (fn: unknown): unknown =>
  typeof fn === 'function'
    ? function (this: unknown, ...args: unknown[]): unknown {
        return Reflect.apply(fn, this, args.map(wrap))
      }
    : fn

/** The array method `fn` as a reactive list has it. */
function method(part: Part, list: unknown[], key: PropertyKey, fn: unknown): unknown {
  if (typeof fn !== 'function') return undefined
  const values = fn === Array.prototype.values
  const search = SEARCHES.has(key)
  const change = MUTATORS.has(key)
  // Any other one runs on the reactive list, and depends on what it reads (`find` up to the item found).
  if (!values && !search && !change && !WHOLE.has(key)) return fn
  return function (this: unknown, ...args: unknown[]): unknown {
    // On anything but this list (a draft of it) it is the plain method.
    if (partOf(this) !== part) return Reflect.apply(fn, this, args)
    if (values) return walk(part, list, wrap)
    if (change)
      return untrack(() => {
        remember(part)
        const given = args.map((v) => (key === 'sort' ? calling(v) : own(v, part.state)))
        // Only `push` and `pop` leave every item before the last where it is.
        const at = key === 'push' || key === 'pop' ? Math.max(list.length - 1, 0) : 0
        const out: unknown = relist(part, list, at, () => Reflect.apply(fn, list, given))
        return key === 'splice' && Array.isArray(out) ? out.map(wrap) : wrap(out)
      })
    track(part, ALL)
    const [first, ...rest] = args
    const out: unknown = Reflect.apply(fn, list, [
      search ? find(part, first) : calling(first),
      ...rest,
    ])
    return key === 'filter' && Array.isArray(out) ? out.map(wrap) : wrap(out)
  }
}

const objects: ProxyHandler<object> = {
  get(target, key, receiver) {
    const value: unknown = Reflect.get(target, key, receiver)
    const part = parts.get(target)
    if (!part) return value
    if (Array.isArray(target) && value === Reflect.get(Array.prototype, key)) {
      const run = method(part, target, key, value)
      if (run) return run
    }
    // What every object of its kind has (`Symbol.toPrimitive`) never changes.
    if (typeof key === 'symbol' && !Object.hasOwn(target, key)) return value
    track(part, key)
    return wrap(value)
  },
  set(target, key, value: unknown, receiver) {
    const part = parts.get(target)
    const had = Object.hasOwn(target, key)
    // A setter writes through the proxy, so what it writes is seen.
    if (!part || (had ? part.extra && special(target, key)?.set : inherited(target, key)))
      return Reflect.set(target, key, value, receiver)
    remember(part)
    const next = own(value, part.state)
    if (had && Object.is(Reflect.get(target, key), next)) return true
    const length = Array.isArray(target) ? target.length : 0
    if (!putField(target, key, next)) return false
    if (isObject(next)) part.nested = true
    const keys: unknown[] = [key]
    if (Array.isArray(target) && target.length !== length) {
      // A longer array tells what read its length; a shorter one, also what read the items it lost.
      keys.push('length', KEYS)
      for (let i = target.length; i < length; i++) keys.push(String(i))
    } else if (!had) keys.push(KEYS)
    tell(part, keys)
    return true
  },
  deleteProperty(target, key) {
    const part = parts.get(target)
    if (!part || !Object.hasOwn(target, key)) return true
    remember(part)
    if (!Reflect.deleteProperty(target, key)) return false
    tell(part, [key, KEYS])
    return true
  },
  has(target, key) {
    const part = parts.get(target)
    if (part) track(part, key)
    return Reflect.has(target, key)
  },
  ownKeys(target) {
    const part = parts.get(target)
    if (part) track(part, KEYS)
    return Reflect.ownKeys(target)
  },
}

/** The methods of a reactive `Map` or `Set`. */
function collection(part: Part, raw: Map<unknown, unknown> | Set<unknown>): object {
  const { state } = part
  const at = (key: unknown): unknown => (raw instanceof Map ? raw.get(key) : key)
  const entries = (): Generator<unknown> =>
    walk(part, raw.entries(), ([k, v]) => [wrap(k), wrap(v)])
  const values = (): Generator<unknown> => walk(part, raw.values(), wrap)
  const has = (key: unknown): boolean => {
    const k = find(part, key)
    track(part, k)
    return raw.has(k)
  }
  const get = (key: unknown): unknown => {
    const k = find(part, key)
    track(part, k)
    return wrap(at(k))
  }
  const add = (key: unknown, value: unknown): object => {
    remember(part)
    const known = find(part, key)
    const k = raw.has(known) ? known : own(key, state)
    const v = raw instanceof Map ? own(value, state) : k
    const had = raw.has(k)
    if (!had || !Object.is(at(k), v)) {
      put(raw, k, v)
      tell(part, had ? [k] : [k, KEYS])
    }
    return proxyOf(part)
  }
  const insert = (key: unknown, make: (key: unknown) => unknown): unknown => {
    if (!untrack(() => has(key))) add(key, make(key))
    return get(key)
  }
  return {
    get,
    has,
    set: add,
    add: (value: unknown) => add(value, value),
    getOrInsert: (key: unknown, value: unknown) => insert(key, () => value),
    getOrInsertComputed: insert,
    delete: (key: unknown) => {
      const k = find(part, key)
      const had = raw.has(k)
      if (had) {
        remember(part)
        raw.delete(k)
        tell(part, [k, KEYS])
      }
      return had
    },
    clear: () => {
      if (!raw.size) return
      const keys = [...raw.keys(), KEYS]
      remember(part)
      raw.clear()
      tell(part, keys)
    },
    forEach: (fn: (value: unknown, key: unknown, c: object) => void, self?: unknown) => {
      track(part, ALL)
      for (const [k, v] of raw.entries()) Reflect.apply(fn, self, [wrap(v), wrap(k), proxyOf(part)])
    },
    entries,
    keys: () => walk(part, raw.keys(), wrap, KEYS),
    values,
    [Symbol.iterator]: raw instanceof Map ? entries : values,
  }
}

const collections: ProxyHandler<object> = {
  get(target, key, receiver) {
    const part = parts.get(target)
    if (!part || !isCollection(target)) return undefined
    if (key === 'size') {
      track(part, KEYS)
      return target.size
    }
    part.methods ??= collection(part, target)
    if (key in target && Object.hasOwn(part.methods, key)) return Reflect.get(part.methods, key)
    // A getter of a class reads through the proxy, so what it reads is followed.
    const value: unknown = Reflect.get(target, key, receiver)
    const native: unknown = Reflect.get(target instanceof Map ? Map.prototype : Set.prototype, key)
    if (typeof value !== 'function' || value !== native || key === 'constructor') return value
    // Any other method of the language only reads (`union`, `isSubsetOf`): it runs on the members as they are read.
    return (...args: unknown[]) =>
      Reflect.apply(value, new Set(walk(part, target.values(), wrap)), args)
  },
}

const proxyOf = (part: Part): object => {
  if (!part.proxy) {
    part.proxy = new Proxy(part.raw, isCollection(part.raw) ? collections : objects)
    parts.set(part.proxy, part)
  }
  return part.proxy
}

/** A value as the app reads it: an object of the state as its proxy. */
const wrap = (v: unknown): unknown => {
  const part = partOf(v)
  return part ? proxyOf(part) : v
}

/** A plain copy of `value`, read through it (so a computation that makes it depends on every part). */
function plain(value: unknown, seen: Map<object, object>): unknown {
  const part = partOf(value)
  const from = toRaw(value)
  if (!deep(from)) return value
  const done = seen.get(from)
  if (done) return done
  if (part) track(part, ALL)
  const extra = !!part?.extra
  // Read through the proxy, a getter gives its value and follows what it reads.
  const out = part && extra && !kind(from) ? { ...proxyOf(part) } : shell(from, extra)
  seen.set(from, out)
  // Put back later (a default, a step of the history), it is known to be this object.
  part?.state.known.set(out, from)
  if (part?.nested !== false) nest(out, extra, (v) => plain(v, seen))
  return out
}

/**
 * Nested state that reads and writes as plain JavaScript; each property is its own signal, so only what read a
 * changed property updates. The state is a copy: `value` itself never changes. A store field can be one (it is saved
 * and restored whole).
 *   const user = reactive({ name: 'Ada', address: { city: 'London' } })
 *   user.address.city = 'Paris'
 */
export function reactive<T extends object>(value: T): T {
  const part = partOf(value) ?? partOf(adopt(value, newState(), new Map()))
  if (!part) return value
  const proxy = proxyOf(part)
  if (!FIELDS.has(proxy)) {
    // In a root of its own: the field outlives the island that made the object.
    const snapshot = createRoot(() => computed(() => plain(proxy, new Map())))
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
  // The proxy of a copy of a `T` reads as one.
  return trust<T>(proxy) ? proxy : value
}

/**
 * Writes `value` into a reactive object property by property: what is equal stays, so only what changed updates.
 * Array items with the same `id` (or at the same place, without ids) are written into, so they stay the same objects;
 * others are replaced. `value` itself never changes.
 *   set(user, await load())
 */
export function set(target: object, value: unknown): void {
  const part = partOf(target) ?? {
    raw: target,
    state: { ...newState(), root: target },
    extra: false,
    nested: true,
  }
  // Untracked: an effect that writes data in does not depend on what it wrote.
  batch(() =>
    untrack(() => {
      const other = partOf(value)
      // Another state is copied: the two share nothing.
      const from = other && other.state !== part.state ? plain(value, new Map()) : toRaw(value)
      if (deep(from) && from !== part.raw && kind(from) === kind(part.raw)) write(part, from)
    }),
  )
}
