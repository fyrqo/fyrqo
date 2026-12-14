/**
 * Copy-on-write drafts (RFC 0016): `signal.update(draft((d) => { d.address.city = 'Paris' }))` writes as if the
 * value were mutable, and gets a new value that shares every part it didn't touch. The value itself is never
 * changed, so a frozen one works too.
 */
import { trust } from '#config/guards'
import { isTree } from './shape.ts'

type Shape = Record<PropertyKey, unknown>

/** A draft of a plain object or array: its copy, made on its first write, and the drafts of the parts read. */
interface Node {
  readonly base: object
  copy: Shape | unknown[] | undefined
  readonly children: Map<PropertyKey, Part>
  readonly proxy: object
  readonly revoke: () => void
  readonly scope: Scope
}

/** A `Map`, `Set` or `Date` met in a draft: a copy, kept when it ends up different from the original. */
interface Copied {
  readonly base: Map<unknown, unknown> | Set<unknown> | Date
  readonly copy: Map<unknown, unknown> | Set<unknown> | Date
  /** The drafts of a map's values read through it. */
  readonly children: Map<unknown, Part>
  readonly scope: Scope
}

type Part = Node | Copied

interface Scope {
  changed: boolean
  readonly nodes: Map<object, Node>
}

const isCopied = (v: unknown): v is Map<unknown, unknown> | Set<unknown> | Date =>
  v instanceof Map || v instanceof Set || v instanceof Date

const isNode = (p: Part): p is Node => 'proxy' in p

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
  const known = children.get(key)
  if (known) return isNode(known) ? known.proxy : known.copy
  if (isTree(value)) {
    const n = node(value, scope)
    children.set(key, n)
    return n.proxy
  }
  if (isCopied(value)) {
    const c = copied(value, scope)
    children.set(key, c)
    return c.copy
  }
  return value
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
      const known = children.get(key)
      if (
        Object.hasOwn(from, key) &&
        (Object.is(at(from, key), value) || (known && isNode(known) && known.proxy === value))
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
  const n: Node = { base, copy: undefined, children, proxy, revoke, scope }
  scope.nodes.set(proxy, n)
  return n
}

/** A map whose values read as drafts; a set and a date as plain copies. */
function copied(base: Map<unknown, unknown> | Set<unknown> | Date, scope: Scope): Copied {
  const children = new Map<unknown, Part>()
  if (base instanceof Date) return { base, copy: new Date(base.getTime()), children, scope }
  if (base instanceof Set) return { base, copy: new Set(base), children, scope }
  return { base, copy: new DraftMap(base, children, scope), children, scope }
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

/** A map or set with the same entries as `base`: then the original is kept. */
function sameCollection(
  base: Map<unknown, unknown> | Set<unknown>,
  next: Map<unknown, unknown> | Set<unknown>,
): boolean {
  if (base.size !== next.size) return false
  if (base instanceof Set) {
    for (const v of base) if (!next.has(v)) return false
    return true
  }
  if (!(next instanceof Map)) return false
  for (const [k, v] of base)
    if (!next.has(k) || !Object.is(Map.prototype.get.call(next, k), v)) return false
  return true
}

/** The value a part ends as: its original when nothing in it changed. */
function result(part: Part): unknown {
  if (isNode(part)) return finish(part)
  const { base, copy, children, scope } = part
  if (base instanceof Date)
    return copy instanceof Date && copy.getTime() === base.getTime() ? base : copy
  if (copy instanceof Map) {
    // A plain map out of the draft one, its values finished.
    const out = new Map<unknown, unknown>()
    for (const [k, v] of Map.prototype.entries.call(copy)) {
      const child = children.get(k)
      const drafted = child && (v === child.base || (isNode(child) && v === child.proxy))
      out.set(k, drafted ? result(child) : settle(v, scope))
    }
    return base instanceof Map && sameCollection(base, out) ? base : out
  }
  return base instanceof Set && copy instanceof Set && sameCollection(base, copy) ? base : copy
}

/** A value written into a draft, with any draft inside it replaced by its result. */
function settle(value: unknown, scope: Scope | undefined): unknown {
  if (!scope || !value || typeof value !== 'object') return value
  const n = scope.nodes.get(value)
  if (n) return finish(n)
  if (!isTree(value)) return value
  for (const key of Reflect.ownKeys(value)) {
    const v = at(value, key)
    const s = settle(v, scope)
    if (s !== v) Reflect.set(value, key, s)
  }
  return value
}

function finish(n: Node): unknown {
  let out = n.copy
  for (const [key, child] of n.children) {
    const value = result(child)
    if (out) {
      const slot = at(out, key)
      if (slot === child.base || (isNode(child) && slot === child.proxy))
        Reflect.set(out, key, value)
    } else if (value !== child.base) {
      out = Array.isArray(n.base) ? [...n.base] : { ...n.base }
      Reflect.set(out, key, value)
    }
  }
  if (!out) return n.base
  if (n.copy)
    for (const key of Reflect.ownKeys(out)) {
      const v = at(out, key)
      const s = settle(v, n.scope)
      if (s !== v) Reflect.set(out, key, s)
    }
  return out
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
    const scope: Scope = { changed: false, nodes: new Map() }
    const root: Part = isTree(value) ? node(value, scope) : copied(value, scope)
    const handle = isNode(root) ? root.proxy : root.copy
    try {
      // The draft reads and writes as the value it was made from.
      const out = recipe(trust<T>(handle) ? handle : value)
      if (out !== undefined && out !== handle) {
        if (scope.changed)
          throw new Error('draft: change the draft or return a new value, not both')
        return out
      }
      const next = result(root)
      // The finished draft is a value of the type it was made from.
      return trust<T>(next) ? next : value
    } finally {
      for (const n of scope.nodes.values()) n.revoke()
    }
  }
}
