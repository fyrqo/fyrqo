/**
 * Copy-on-write drafts (RFC 0016): `signal.update(draft((d) => { d.address.city = 'Paris' }))` writes as if the
 * value were mutable, and gets a new value that shares every part it didn't touch. The value itself is never
 * changed, so a frozen one works too.
 */
import { trust } from '#config/guards'
import { alike, isTree } from './shape.ts'

type Shape = Record<PropertyKey, unknown>
type Collection = Map<unknown, unknown> | Set<unknown>

/** A draft of a plain object or array: its copy, made on its first write, and the drafts of the parts read. */
interface Node {
  readonly base: object
  /** What the recipe reads and writes. */
  readonly handle: object
  copy: Shape | unknown[] | undefined
  readonly children: Map<PropertyKey, Part>
  readonly revoke: () => void
  readonly scope: Scope
}

/** A `Map`, `Set` or `Date` met in a draft: a copy, kept when it ends up different from the original. */
interface Copied {
  readonly base: Collection | Date
  readonly handle: Collection | Date
  /** The drafts of a map's values read through it. */
  readonly children: Map<unknown, Part>
  readonly scope: Scope
  /** What it ended as. */
  end?: unknown
}

type Part = Node | Copied

interface Scope {
  changed: boolean
  /** Each part by its handle. `undefined`: something that was written into the draft and is looked through already. */
  readonly parts: Map<object, Part | undefined>
}

const isCollection = (v: unknown): v is Collection => v instanceof Map || v instanceof Set
const isCopied = (v: unknown): v is Collection | Date => isCollection(v) || v instanceof Date

const isNode = (p: Part): p is Node => 'revoke' in p

/** Reads `key` of a plain object or array. */
const at = (o: object, key: PropertyKey): unknown => Reflect.get(o, key)

const current = (n: Node): object => n.copy ?? n.base

function writable(n: Node): Shape | unknown[] {
  n.scope.changed = true
  n.copy ??= Array.isArray(n.base) ? [...n.base] : { ...n.base }
  return n.copy
}

/** The draft of `value`, the part `key` of `parent`, as it is read. */
function partOf<K>(children: Map<K, Part>, key: K, value: unknown, scope: Scope): unknown {
  let part = children.get(key)
  if (!part) {
    if (isTree(value)) part = node(value, scope)
    else if (isCopied(value)) part = copied(value, scope)
    else return value
    children.set(key, part)
  }
  return part.handle
}

function node(base: Shape | unknown[], scope: Scope): Node {
  const children = new Map<PropertyKey, Part>()
  // The proxy's target is an empty object or array, not `base`: a frozen base can't have its parts replaced by
  // drafts through a proxy over it.
  const { proxy, revoke } = Proxy.revocable<object>(Array.isArray(base) ? [] : {}, {
    get(_, key) {
      const from = current(n)
      const value = at(from, key)
      // Only an original part is drafted; a value written into the draft is the writer's own.
      if (n.copy && value !== at(n.base, key) && !children.has(key)) return value
      return Object.hasOwn(from, key) ? partOf(children, key, value, scope) : value
    },
    set(_, key, value: unknown) {
      const from = current(n)
      // Writing what is already there changes nothing (a draft of that part counts as it).
      if (
        Object.hasOwn(from, key) &&
        (Object.is(at(from, key), value) || children.get(key)?.handle === value)
      )
        return true
      const into = writable(n)
      children.delete(key)
      Reflect.set(into, key, value)
      return true
    },
    deleteProperty(_, key) {
      const into = writable(n)
      children.delete(key)
      Reflect.deleteProperty(into, key)
      return true
    },
    has: (_, key) => key in current(n),
    ownKeys: () => Reflect.ownKeys(current(n)),
    getOwnPropertyDescriptor(target, key) {
      const from = current(n)
      const own = Reflect.getOwnPropertyDescriptor(from, key)
      if (!own) return undefined
      // `length` is the target's own, and stays non-configurable; every other part is reported configurable, as
      // the empty target doesn't have it.
      const configurable = !(key === 'length' && Array.isArray(target))
      return { ...own, configurable, writable: true, value: at(from, key) }
    },
    defineProperty() {
      throw new TypeError('draft: defineProperty is not supported on a draft')
    },
    getPrototypeOf: () => Object.getPrototypeOf(base),
  })
  const n: Node = { base, handle: proxy, copy: undefined, children, revoke, scope }
  scope.parts.set(proxy, n)
  return n
}

/** A map whose values read as drafts; a set and a date as plain copies. */
function copied(base: Collection | Date, scope: Scope): Copied {
  const children = new Map<unknown, Part>()
  const handle =
    base instanceof Date
      ? new Date(base.getTime())
      : base instanceof Set
        ? new Set(base)
        : new DraftMap(base, children, scope)
  const c: Copied = { base, handle, children, scope }
  scope.parts.set(handle, c)
  return c
}

class DraftMap extends Map<unknown, unknown> {
  readonly #base: Map<unknown, unknown>
  readonly #children: Map<unknown, Part>
  readonly #scope: Scope
  constructor(base: Map<unknown, unknown>, children: Map<unknown, Part>, scope: Scope) {
    // Filled after the fields exist: `Map`'s constructor would call the `set` below before they do.
    super()
    this.#base = base
    this.#children = children
    this.#scope = scope
    for (const [k, v] of base) super.set(k, v)
  }
  #read(key: unknown, value: unknown): unknown {
    if (value !== this.#base.get(key) && !this.#children.has(key)) return value
    return partOf(this.#children, key, value, this.#scope)
  }
  override get(key: unknown): unknown {
    return this.#read(key, super.get(key))
  }
  override set(key: unknown, value: unknown): this {
    this.#children.delete(key)
    return super.set(key, value)
  }
  override delete(key: unknown): boolean {
    this.#children.delete(key)
    return super.delete(key)
  }
  override clear(): void {
    this.#children.clear()
    super.clear()
  }
  override *entries(): MapIterator<[unknown, unknown]> {
    for (const [k, v] of super.entries()) yield [k, this.#read(k, v)]
  }
  override *values(): MapIterator<unknown> {
    for (const [k, v] of super.entries()) yield this.#read(k, v)
  }
  override [Symbol.iterator](): MapIterator<[unknown, unknown]> {
    return this.entries()
  }
  override forEach(fn: (value: unknown, key: unknown, map: Map<unknown, unknown>) => void): void {
    for (const [k, v] of this.entries()) fn(v, k, this)
  }
}

/** The keys and values of `all`, after one another (a set has each member twice). A draft map's are not drafts. */
function flat(all: Collection): unknown[] {
  const out: unknown[] = []
  const add = (v: unknown, k: unknown): void => {
    out.push(k, v)
  }
  if (all instanceof Map) Map.prototype.forEach.call(all, add)
  else all.forEach(add)
  return out
}

/** Puts in the place of the keys and values of `all` what they end as. Those of `base` hold no draft. */
function tidy(all: Collection, scope: Scope, base?: Collection): void {
  const old = flat(all)
  const next = old.map((v, i) =>
    base?.has(v) || (base instanceof Map && i % 2 && base.get(old[i - 1]) === v)
      ? v
      : settle(v, scope),
  )
  if (alike(old, next)) return
  all.clear()
  for (let i = 0; i < next.length; i += 2)
    if (all instanceof Map) all.set(next[i], next[i + 1])
    else all.add(next[i])
}

/** What a map, a set or a date ends as. */
function ended({ base, handle, children, scope }: Copied): unknown {
  if (base instanceof Date || handle instanceof Date)
    return Number(base) === Number(handle) ? base : handle
  // A plain map out of the draft one.
  const out = handle instanceof Map ? new Map(Map.prototype.entries.call(handle)) : handle
  tidy(out, scope, base)
  if (out instanceof Map)
    for (const [key, child] of children)
      if (out.get(key) === child.base) out.set(key, result(child))
  return out.size === base.size && alike(flat(base), flat(out)) ? base : out
}

/** The value a part ends as: its original when nothing in it changed. */
function result(part: Part): unknown {
  if (isNode(part)) return finish(part)
  part.end ??= ended(part)
  return part.end
}

/** What was written into a draft, or returned in its place, with any draft in it replaced by its result. */
function settle(value: unknown, scope: Scope): unknown {
  if (!value || typeof value !== 'object') return value
  const { parts } = scope
  const part = parts.get(value)
  if (part) return result(part)
  if (parts.has(value)) return value
  parts.set(value, undefined)
  if (isCollection(value)) tidy(value, scope)
  else if (isTree(value))
    for (const key of Reflect.ownKeys(value)) {
      const v = at(value, key)
      const s = settle(v, scope)
      if (s !== v) Reflect.set(value, key, s)
    }
  return value
}

function finish(n: Node): unknown {
  const { base, copy, children, scope } = n
  if (copy)
    for (const key of Reflect.ownKeys(copy)) {
      const v = at(copy, key)
      const s = v === at(base, key) ? v : settle(v, scope)
      if (s !== v) Reflect.set(copy, key, s)
    }
  for (const [key, child] of children) {
    const value = result(child)
    if (value !== child.base && at(current(n), key) === child.base)
      Reflect.set(writable(n), key, value)
  }
  return current(n)
}

/**
 * Turns a function that changes a draft into one that gives the next value: what it didn't touch is shared with
 * the previous value, and nothing changed gives the previous value back. It may return a new value instead, but
 * not change the draft and return one.
 *   user.update(draft((d) => { d.address.city = 'Paris' }))
 */
export function draft<T>(recipe: (draft: T) => T | undefined): (value: T) => T {
  return (value) => {
    if (!isTree(value) && !isCopied(value)) {
      const out = recipe(value)
      return out === undefined ? value : out
    }
    const scope: Scope = { changed: false, parts: new Map() }
    const root = isTree(value) ? node(value, scope) : copied(value, scope)
    const { handle } = root
    try {
      // The draft reads and writes as the value it was made from.
      const out = recipe(trust<T>(handle) ? handle : value)
      const other = out !== undefined && out !== handle
      if (other && scope.changed)
        throw new Error('draft: change the draft or return a new value, not both')
      const next = other ? settle(out, scope) : result(root)
      // The finished draft is a value of the type it was made from.
      return trust<T>(next) ? next : value
    } finally {
      for (const part of scope.parts.values()) if (part && isNode(part)) part.revoke()
    }
  }
}
