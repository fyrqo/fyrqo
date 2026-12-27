/**
 * Fine-grained reactivity: push-pull, glitch-free, with ownership for disposal.
 *
 * Algorithm: a write marks everything that depends on the signal as stale. Before reading or running, a stale
 * node asks its sources to update first and only re-runs if one of them changed since it last looked (`at`,
 * `seen`). Effects are queued and flushed after the outermost batch, so every effect sees a consistent graph.
 * What a node writes while it runs wakes everything that depends on it, except the node itself.
 *
 * On the server a signal knows nothing of the computeds that a request makes: they compare the times of the writes
 * when they are read. So a request leaves nothing behind on what it shares with others, however it ends.
 */

declare const __FYRQO_BROWSER__: true | undefined
// Before the imports: there the bundler writes the value in place of each use, and the browser build, which
// defines the constant, leaves out what only a server needs.
const server = typeof __FYRQO_BROWSER__ === 'undefined'

import { LIVE_PROPS, STATE_KEY } from '#config/keys'

type Cleanup = () => void

/** Ownership scope: disposes child computations and cleanups, carries context values. */
export class Owner {
  // `declare` where the constructor or the first run sets the field: no line for it in the emitted class.
  declare owner: Owner | null
  children: Owner[] | null = null
  cleanups: Cleanup[] | null = null
  context: Map<symbol, unknown> | null = null
  disposed = false

  constructor(owner: Owner | null) {
    this.owner = owner
    if (owner) {
      owner.children ??= []
      owner.children.push(this)
    }
  }

  /** Runs and clears child disposals and cleanups, keeping the owner itself alive. */
  reset(): void {
    const children = this.children
    const cleanups = this.cleanups
    this.children = null
    this.cleanups = null
    if (children) for (const child of children) child.dispose()
    if (cleanups) for (const fn of cleanups) fn()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.reset()
  }
}

/** A computed or an effect as the graph sees it, whatever the type of its value. */
type Observer = Omit<Computation<unknown>, 'fn' | 'eq'> & { readonly fn: unknown }

let currentOwner: Owner | null = null
let currentObserver: Observer | null = null
/** The computed or effect whose function runs: a write made meanwhile is its own. */
let writer: Observer | null = null
let batchDepth = 0
const queue: Observer[] = []
/** Counts the writes: the time that `at` and `seen` are in. */
let clock = 1

interface Source {
  observers: Set<Observer>
  /** When its value last changed. */
  at: number
  /** Server only: a computed made in a request. */
  inside?: boolean
}

function track(source: Source): void {
  const observer = currentObserver
  if (observer && !observer.disposed) {
    observer.sources.add(source)
    if (server && !observer.linked) return
    source.observers.add(observer)
    if (server && source.inside) follow(source)
  }
}

/**
 * When a new value counts as the old one, so nothing is told: `Object.is` by default, `false` to tell every time
 * (a value changed in place), or a comparison (`shallow` and `deep` from `fyrqo/store`).
 */
export type Equals<T> = false | ((a: T, b: T) => boolean)

/** Options of `signal` and `computed`. */
export interface SignalOptions<T> {
  equals?: Equals<T>
}

/** Whether a new value counts as the old one. */
const same = <T>(equals: Equals<T> | undefined, a: T, b: T): boolean =>
  equals !== false && (equals ?? Object.is)(a, b)

/** Told of each signal write while `recordWrites` runs, with the value the signal had before. */
type Recorder = <T>(signal: Signal<T>, prev: T) => void
let recorder: Recorder | undefined

/**
 * Runs `fn` and tells `record` of every signal it writes, so the writes can be undone (a mutation's optimistic
 * update, RFC 0016). Internal: `#core/reactive`, not the public API.
 */
export function recordWrites(fn: () => void, record: Recorder): void {
  const outer = recorder
  recorder = record
  try {
    fn()
  } finally {
    recorder = outer
  }
}

/** A writable reactive value. */
export class Signal<T> implements Source {
  observers: Set<Observer> = new Set()
  // Not the time it was made: whatever reads it looks at the clock later than that.
  at = 0
  // Not `declare`: with a line for it JavaScriptCore makes room inside the object for all four fields.
  private _value: T
  declare private readonly eq: Equals<T> | undefined

  constructor(value: T, equals?: Equals<T>) {
    this._value = value
    this.eq = equals
  }

  get value(): T {
    track(this)
    return this._value
  }

  set value(next: T) {
    if (same(this.eq, next, this._value)) return
    recorder?.(this, this._value)
    this._value = next
    this.at = ++clock
    batch(() => {
      for (const o of this.observers) o.mark(true)
    })
  }

  /** Reads without subscribing. */
  peek(): T {
    return this._value
  }

  /** Sets the value from the previous one. */
  update(fn: (prev: T) => T): void {
    this.value = fn(this._value)
  }

  /** Serializes to the plain value, so signals can be passed through JSON. */
  toJSON(): T {
    return this._value
  }
}

/** A derived value (when `effect` is false) or a side effect (when true). */
export class Computation<T> extends Owner implements Source {
  observers: Set<Observer> = new Set()
  sources: Set<Source> = new Set()
  // 0 before the first value, which is always a change.
  at = 0
  /**
   * When it last looked at its sources. Below 0: something it depends on was written since, so it looks again before
   * it is read, or runs. 0: it has to run.
   */
  seen = 0
  // Only queued effects use this count. Reuse the queue to reset it without a map on every write.
  runs = 0
  declare readonly fn: (prev: T | undefined) => T
  declare readonly effect: boolean
  /** Server only, an effect: the request it was made in, where it runs; `null` outside any. */
  declare readonly home: Scope | null
  /** Server only: made in a request. */
  declare inside: boolean
  /** Server only: what it reads knows of it, and marks it. Not a request's computed, unless an effect follows it. */
  declare linked: boolean
  /** Server only: its function asks for the request, so its value is one visitor's. */
  declare personal: true | undefined
  /** Server only: the computed that this one answers for, in one request. */
  declare of: Observer | undefined
  /** Server only: what `steps` found. */
  declare steps: boolean | undefined
  // Set by the first successful run (`at`). A first result of undefined is still a real value.
  private _value!: T
  private failure: { error: unknown } | undefined
  private running = false
  declare readonly eq: Equals<T> | undefined

  constructor(fn: (prev: T | undefined) => T, effect: boolean, equals?: Equals<T>) {
    super(currentOwner)
    this.effect = effect
    this.fn = fn
    this.eq = equals
    if (server) {
      const request = activeScope()
      this.inside = !!request
      this.linked = effect || !request
      if (effect) this.home = request
    }
  }

  get value(): T {
    if (server) {
      // In a request another one may answer for it.
      const c = own(this)
      if (c !== this) return c.value
    }
    if (!this.disposed) {
      // Before it updates: a write made while it does also reaches the one that reads it.
      if (!this.running) track(this)
      this.update()
      if (this.failure) throw this.failure.error
    }
    return this._value
  }

  peek(): T {
    return untrack(() => this.value)
  }

  /** Told of a write to something it depends on; `direct`: to a signal it read, so it has to run. */
  mark(direct?: boolean): void {
    if (this === writer) return
    const { seen } = this
    this.seen = direct ? 0 : seen > 0 ? -seen : seen
    if (seen > 0) {
      if (this.effect) queue.push(this)
      for (const o of this.observers) o.mark()
    }
  }

  /** Brings it up to date, and returns when its value last changed. `rounds`: how often it asked its sources so far. */
  update(rounds = 0): number {
    if (this.running) throw cycle([this])
    // Nothing marks a request's computed: it looks again after any write.
    if (this.seen > 0 && (!server || this.linked || this.seen === clock)) return this.at
    const { seen } = this
    const now = clock
    let run = !seen
    if (!run)
      for (const s of this.sources) {
        const at = s instanceof Computation ? (server ? own(s, this) : s).update() : s.at
        // (`seen` is negated here only: 0, before the first run, would become -0, which is no integer and slower.)
        run = at > (server ? Math.abs(seen) : -seen)
        if (run) break
      }
    // A computed among them wrote a signal, which may come before it here, or before one asked earlier: once more.
    const again = !run && now !== clock
    if (again && rounds < 100) return this.update(rounds + 1)
    this.seen = clock
    if (run || again) this.run(again)
    return this.at
  }

  /** Brings the computeds it read up to date: a write reaches it only through those that are. */
  refresh(): void {
    for (const s of this.sources) if (s instanceof Computation) (server ? own(s, this) : s).update()
  }

  private detach(): void {
    for (const source of this.sources) {
      source.observers.delete(this)
      if (server && source.inside) unfollow(source)
    }
    // Quicker than `clear`, which makes a new table in V8 and JavaScriptCore. An empty set can stay.
    if (this.sources.size) this.sources = new Set()
  }

  /** `stuck`: its sources write what another of them reads, without an end. It keeps them, for the next change. */
  private run(stuck: boolean): void {
    const prevOwner = currentOwner
    const prevObserver = currentObserver
    const prevWriter = writer
    const before = server ? asked : 0
    let failure: { error: unknown } | undefined
    let next = this._value
    if (!stuck) this.detach()
    // Its cleanups' writes are its own too.
    writer = this
    try {
      if (stuck) throw cycle([this])
      this.reset()
      this.running = true
      currentOwner = this
      currentObserver = this
      next = this.fn(next)
    } catch (error) {
      if (this.effect) throw error
      // Its dependants see a change, but it throws only when read, inside the caller's try/catch or boundary.
      failure = { error }
    } finally {
      this.running = false
      currentOwner = prevOwner
      currentObserver = prevObserver
      writer = prevWriter
      if (this.seen > 0 && this.seen < clock) {
        // What it wrote itself does not wake it. What a computed writes because of that does.
        this.seen = clock
        this.refresh()
      }
    }
    const c = server && asked !== before ? asks(this, before) : this
    if (failure || c.failure || !c.at || !same(c.eq, next, c._value)) {
      c._value = next
      c.failure = failure
      c.at = clock
    }
  }

  override dispose(): void {
    this.detach()
    super.dispose()
  }
}

/* What only a server needs: the browser build leaves these functions out.
 *
 * A computed is everybody's until its function asks for the request (`currentScope`). From then on its value is one
 * visitor's: each request has its own, kept in the request's scope. A page also works out for itself, once, what was
 * made outside any request (a module's computeds, an `app` store's). */

/** Counts how often something asked for the current request. */
let asked = 0

/** Something that is told of writes reads this computed of a request: from now on what the computed reads marks it. */
function follow(c: Source): void {
  if (!(c instanceof Computation) || c.linked) return
  c.linked = true
  // It looks again: nothing marked it so far.
  c.seen = -Math.abs(c.seen)
  for (const source of c.sources) {
    source.observers.add(c)
    if (source.inside) follow(source)
  }
}

/** When nothing follows this computed of a request any longer, what it reads knows nothing of it again. */
function unfollow(c: Source): void {
  if (!(c instanceof Computation) || !c.linked || c.observers.size) return
  c.linked = false
  for (const source of c.sources) {
    source.observers.delete(c)
    if (source.inside) unfollow(source)
  }
}

/** A computed for one request, or for one read outside any, in place of `c`. */
function copy<T>(c: Computation<T>): Computation<T> {
  const made = runWithOwner(null, () => new Computation(c.fn, false, c.eq))
  made.inside = true
  made.linked = false
  made.of = c
  return made
}

/** What `request` has in place of `c`. */
function standIn<T>(c: Computation<T>, request: Scope): Computation<T> {
  const known = request.data.get(c)
  if (known instanceof Computation) return known
  const made = copy(c)
  request.data.set(c, made)
  return made
}

/**
 * Something asked for the request while `c` ran (`before`: the count until then), so what it found is one visitor's.
 * Returns the computed that keeps it.
 */
function asks<T>(c: Computation<T>, before: number): Computation<T> {
  // What an effect asks for is nothing to the computed whose write woke it.
  if (c.effect) asked = before
  if (c.effect || c.personal) return c
  c.personal = true
  if (c.of) c.of.personal = true
  // A change for what reads it, also with an equal value: that is one visitor's now, too.
  c.at = 0
  const request = activeScope()
  if (!request || c.of) return c
  if (c.inside) {
    request.data.set(c, c)
    return c
  }
  // Made outside any request it keeps nothing of this one: the request's own computed takes it all.
  const to = copy(c)
  if (!request.data.has(c)) request.data.set(c, to)
  to.sources = c.sources
  to.children = c.children
  to.cleanups = c.cleanups
  to.seen = c.seen
  for (const source of c.sources) {
    source.observers.delete(c)
    if (source.inside) unfollow(source)
  }
  c.sources = new Set()
  c.children = c.cleanups = null
  c.seen = 0
  return to
}

/** The effects of each request's stores, by its data. */
const effects = /* @__PURE__ */ new WeakMap<Scope['data'], Owner[]>()

/** The effects of the current owner, a store, belong to the current request, if there is one. */
export function ownEffects(): void {
  const data = activeScope()?.data
  const own = currentOwner?.children?.filter((c) => c instanceof Computation && c.effect)
  if (data && own?.length) effects.set(data, [...(effects.get(data) ?? []), ...own])
}

/** Whether a store of the request with this `data` has effects. */
export const hasEffects = (data: Scope['data']): boolean => effects.has(data)

/** Ends the effects of the stores of a request that is over. */
export function endEffects(data: Scope['data']): void {
  for (const effect of effects.get(data) ?? []) effect.dispose()
  effects.delete(data)
}

/** Whether the function of `c` takes the value before: then its value depends on all that happened. */
const steps = <T>(c: Computation<T>): boolean =>
  // `length` does not count a parameter with a default (`(sum = 0) => …`), the text shows it.
  (c.steps ??= c.fn.length > 0 || !/^[^(]*\(\s*\)/.test(String(c.fn)))

/** The computed that answers for `c` in the current request. `reader`: what reads it. */
function own<T>(c: Computation<T>, reader: Observer | null = writer): Computation<T> {
  if (c.of || c.disposed) return c
  if (!c.personal) {
    // Also in a page everybody's: what depends on the values before (`linked`), and what that reads.
    if (!c.inside && (!reader || reader.inside) && !steps(c)) {
      const page = activeScope()
      if (rendering(page)) return standIn(c, page)
    }
    // Only a run shows whether it asks for the request.
    if (c.seen !== clock) c.update()
    if (!c.personal) return c
  }
  asked++
  const request = activeScope()
  if (request) return standIn(c, request)
  return c.inside ? copy(c) : c
}

/** Context key under which an `ErrorBoundary` registers its handler. */
export const ERROR: unique symbol = Symbol('fyrqo.error')

/** Passes an error to the nearest boundary above `owner`, or rethrows it. */
export function handleError(owner: Owner | null, e: unknown): void {
  for (let o = owner; o; o = o.owner) {
    const h = o.context?.get(ERROR) as ((e: unknown) => void) | undefined
    if (h) {
      h(e)
      return
    }
  }
  throw e
}

/** Names what a cycle goes through, by the start of its code. */
const cycle = (of: Observer[]): Error =>
  new Error(`Reactive cycle: ${of.map((c) => String(c.fn).slice(0, 80))}`)

/** Server only: whoever wrote, an effect runs in the request it was made in, or outside any. */
const atHome = (c: Observer, what: 'update' | 'refresh'): unknown => within(c.home, () => c[what]())

function flush(): void {
  if (!queue.length) return
  // An error no boundary takes is thrown once every queued effect has run: one failing effect
  // must not leave the others stale. (`flush` itself marks "none yet".)
  // Effects queued while it runs are appended, and this loop reaches them too.
  let error: unknown = flush
  let here: Scope | null | undefined
  if (server) here = activeScope()
  for (const c of queue) {
    if (c.disposed) continue
    try {
      if (++c.runs > 100) {
        // Stopped as if it had run: the next change to what it read runs it again.
        if (server && c.home !== here) atHome(c, 'refresh')
        else c.refresh()
        c.seen = clock
        throw cycle(queue.slice(-5))
      }
      if (server && c.home !== here) atHome(c, 'update')
      else c.update()
    } catch (e) {
      try {
        handleError(c, e)
      } catch (e) {
        if (error === flush) error = e
      }
    }
  }
  for (const c of queue) c.runs = 0
  queue.length = 0
  if (error !== flush) throw error
}

/** Creates a writable signal. */
export function signal<T>(value: T, options?: SignalOptions<T>): Signal<T> {
  return new Signal(value, options?.equals)
}

/** A read-only reactive value. */
export interface ReadonlySignal<T> {
  readonly value: T
  peek(): T
}

/** Creates a lazily evaluated, cached derived value. */
export function computed<T>(
  fn: (prev: T | undefined) => T,
  options?: SignalOptions<T>,
): ReadonlySignal<T> {
  return new Computation(fn, false, options?.equals)
}

/** Runs `fn` now and again whenever a signal it read changes. Returns a disposer. */
export function effect(fn: () => void): () => void {
  if (server && rendering(activeScope())) return () => {}
  const c = new Computation<void>(fn, true)
  try {
    batch(() => c.update())
  } catch (error) {
    c.dispose()
    throw error
  }
  return () => c.dispose()
}

/** Groups writes so effects run once, after the outermost batch completes. */
export function batch<T>(fn: () => T): T {
  batchDepth++
  try {
    return fn()
  } finally {
    try {
      if (batchDepth === 1) flush()
    } finally {
      batchDepth--
    }
  }
}

/** Reads signals inside `fn` without subscribing the current computation. */
export function untrack<T>(fn: () => T): T {
  const prev = currentObserver
  currentObserver = null
  try {
    return fn()
  } finally {
    currentObserver = prev
  }
}

/** Registers a cleanup that runs when the current owner re-runs or is disposed. */
export function onCleanup(fn: Cleanup): void {
  register(currentOwner, fn)
}

function register(owner: Owner | null, fn: Cleanup): void {
  if (!owner) return
  owner.cleanups ??= []
  owner.cleanups.push(fn)
}

/** Creates a detached ownership scope. Everything created inside lives until `dispose`. */
export function createRoot<T>(
  fn: (dispose: () => void) => T,
  owner: Owner | null = currentOwner,
): T {
  const root = new Owner(null)
  root.owner = owner
  return runWithOwner(root, () => untrack(() => fn(() => root.dispose())))
}

/**
 * What `make` returns for each item, each made in a root of its own: `createRoot` for a list that a server draws,
 * without a function per item. The caller tracks nothing.
 */
export function rootEach<T, U>(
  items: readonly T[],
  make: (item: T, index: number, root: Owner) => U,
): U[] {
  const around = currentOwner
  const made: U[] = []
  try {
    let i = 0
    for (const item of items) {
      const root = new Owner(null)
      root.owner = around
      currentOwner = root
      made.push(make(item, i++, root))
    }
  } finally {
    currentOwner = around
  }
  return made
}

/** Returns the active owner, for libraries that need to re-enter it later. */
export function getOwner(): Owner | null {
  return currentOwner
}

/** Runs `fn` with `owner` as the active owner. */
export function runWithOwner<T>(owner: Owner | null, fn: () => T): T {
  const prev = currentOwner
  currentOwner = owner
  try {
    return fn()
  } finally {
    currentOwner = prev
  }
}

/** True for objects with a reactive `.value` (signals and computeds). */
export function isSignal(v: unknown): v is ReadonlySignal<unknown> {
  return v instanceof Signal || v instanceof Computation
}

/**
 * Merges prop objects into one whose getters resolve lazily, last source wins. Keeps reactive
 * getters on the sources reactive.
 */
export function mergeProps<T extends object[]>(...sources: T): UnionToIntersection<T[number]> {
  const target: Record<PropertyKey, unknown> = {}
  for (const source of sources) {
    // `{...(busy && props)}` spreads `false`, which has nothing.
    const props = Object(source)
    if (props[LIVE_PROPS]) return props[LIVE_PROPS].merge(...sources)
    for (const key of Reflect.ownKeys(props)) {
      Object.defineProperty(target, key, {
        enumerable: true,
        configurable: true,
        get() {
          for (const s of sources)
            if (s != null && Object.hasOwn(s, key)) return Reflect.get(s, key)
          return undefined
        },
      })
    }
  }
  // The rest parameter is local. Reverse it once after collecting keys in declaration order.
  sources.reverse()
  return target as UnionToIntersection<T[number]>
}

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (
  x: infer I,
) => void
  ? I
  : never

/**
 * A render scope. The server runs each request's render inside a fresh scope so module-level
 * state (stores) is isolated per request. In the browser there is no scope.
 */
export interface Scope {
  readonly data: Map<unknown, unknown>
}

/** `null`: ask `lookup`; `false`: outside any request. */
let scope: Scope | null | false = null

/** Runs `fn` with `s` as the active scope. */
export function runInScope<T>(s: Scope, fn: () => T): T {
  const prev = scope
  scope = s
  try {
    return fn()
  } finally {
    scope = prev
  }
}

/** The server's part of `within`: `fn` in the request `s`, or outside any, through its `await`s too. */
type Carrier = <T>(s: Scope | null, fn: () => T) => T
let carrier: Carrier | undefined

/** Server only: how `within` changes what `lookup` finds. Internal: `#core/reactive`, not the public API. */
export function setScopeCarrier(fn: Carrier): void {
  carrier = fn
}

/** Server only: runs `fn` in the request `s` whatever the current one is, or outside any (`null`). */
function within<T>(s: Scope | null, fn: () => T): T {
  const prev = scope
  const before = asked
  scope = carrier ? null : (s ?? false)
  try {
    return carrier ? carrier(s, fn) : fn()
  } finally {
    scope = prev
    asked = before
  }
}

/**
 * On the server, runs `fn` outside any request and any component: what it makes belongs to neither. In the browser
 * just runs it. Internal: `#core/reactive`, not the public API.
 */
export const outside = <T>(fn: () => T): T =>
  server ? within(null, () => runWithOwner(null, fn)) : fn()

/** Where the server keeps the request's scope across `await` (its AsyncLocalStorage), when it has one. */
let lookup: (() => Scope | undefined) | undefined

/** Server only: how `currentScope` finds the request's scope after an `await`. */
export function setScopeLookup(fn: () => Scope | undefined): void {
  lookup = fn
}

/** Server only: whether `request` renders a page. Before that, it may set up durable store observers. */
const rendering = (request: Scope | null): request is Scope =>
  !!scope || !!request?.data.has(STATE_KEY)

/** The active request or render scope (server only), or `null` in the browser. */
export function currentScope(): Scope | null {
  if (server) asked++
  return (scope ?? lookup?.()) || null
}

/**
 * Server only: `currentScope` for what gives every visitor the same: the computed that calls it stays everybody's.
 * Internal: `#core/reactive`, not the public API.
 */
export const activeScope = (): Scope | null => (scope ?? lookup?.()) || null

/**
 * Runs `fn` after the current client render has been inserted into the document. Return a
 * function to clean up when the owner is disposed. Does nothing during server rendering.
 */
export function onMount(fn: () => undefined | (() => void)): void {
  if (currentScope() || typeof document === 'undefined') return
  const owner = currentOwner
  queueMicrotask(() => {
    if (owner?.disposed) return
    try {
      const cleanup = runWithOwner(owner, () => untrack(fn))
      if (typeof cleanup === 'function') register(owner, cleanup)
    } catch (error) {
      handleError(owner, error)
    }
  })
}
