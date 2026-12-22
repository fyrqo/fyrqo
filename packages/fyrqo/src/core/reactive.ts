/**
 * Fine-grained reactivity: push-pull, glitch-free, with ownership for disposal.
 *
 * Algorithm: a write marks direct observers DIRTY and their transitive observers CHECK.
 * Before reading or running, a CHECK node asks its sources to update first and only
 * re-runs if one of them actually changed. Effects are queued and flushed after the
 * outermost batch, so every effect sees a consistent graph. A write during an effect can queue it again.
 */

import { STATE_KEY } from '#config/keys'

const CYCLE = 'Reactive cycle: a computation depends on itself'
const CLEAN = 0
const CHECK = 1
const DIRTY = 2
type State = typeof CLEAN | typeof CHECK | typeof DIRTY

type Cleanup = () => void

/** Ownership scope: disposes child computations and cleanups, carries context values. */
export class Owner {
  owner: Owner | null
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

let currentOwner: Owner | null = null
let currentObserver: Computation<unknown> | null = null
let batchDepth = 0
const queue: Computation<unknown>[] = []

interface Source {
  observers: Set<Computation<unknown>>
}

function track(source: Source & object): void {
  const observer = currentObserver
  if (observer && !observer.disposed) {
    observer.sources.add(source)
    source.observers.add(observer)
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

const never = (): boolean => false
const same = <T>(equals: Equals<T> | undefined): ((a: T, b: T) => boolean) =>
  equals === false ? never : (equals ?? Object.is)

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
  observers: Set<Computation<unknown>> = new Set()
  private _value: T
  private readonly eq: (a: T, b: T) => boolean

  constructor(value: T, equals?: Equals<T>) {
    this._value = value
    this.eq = same(equals)
  }

  get value(): T {
    track(this)
    return this._value
  }

  set value(next: T) {
    if (this.eq(next, this._value)) return
    recorder?.(this, this._value)
    this._value = next
    batch(() => {
      for (const o of this.observers) o.mark(DIRTY)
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
  observers: Set<Computation<unknown>> = new Set()
  sources: Set<Source> = new Set()
  state: State = DIRTY
  // Only queued effects use this count. Reuse the queue to reset it without a map on every write.
  runs = 0
  readonly fn: (prev: T | undefined) => T
  readonly effect: boolean
  // Assigned on the first successful run. A first result of undefined is still a real value.
  declare private _value: T
  private initialized = false
  // A render-local snapshot is evaluated once, without attaching to process-wide sources.
  private readonly snapshot = rendering()
  private running = false
  private failure: { error: unknown } | undefined
  private readonly eq: (a: T, b: T) => boolean

  constructor(fn: (prev: T | undefined) => T, effect: boolean, equals?: Equals<T>) {
    super(currentOwner)
    this.fn = fn
    this.effect = effect
    this.eq = same(equals)
  }

  get value(): T {
    if (this.disposed) return this._value
    if (!this.snapshot && rendering()) return this.peek()
    this.update()
    track(this)
    return this.read()
  }

  peek(): T {
    // SSR must neither retain dependencies on shared signals nor cache request-specific results.
    if (!this.snapshot && rendering()) return untrack(() => this.fn(undefined))
    this.update()
    return this.read()
  }

  private read(): T {
    if (this.failure) throw this.failure.error
    return this._value
  }

  mark(state: State): void {
    if (this.state >= state || this.disposed) return
    const wasClean = this.state === CLEAN
    this.state = state
    if (!wasClean) return
    if (this.effect) queue.push(this as Computation<unknown>)
    for (const o of this.observers) o.mark(CHECK)
  }

  update(): void {
    if (this.running) throw new Error(CYCLE)
    if (this.state === CHECK) {
      for (const source of this.sources) {
        if (source instanceof Computation) source.update()
        if ((this.state as State) === DIRTY) break
      }
    }
    const run = this.state === DIRTY
    this.state = CLEAN
    if (run) this.run()
  }

  private detach(): void {
    for (const source of this.sources) source.observers.delete(this as Computation<unknown>)
    this.sources.clear()
  }

  private run(): void {
    this.reset()
    this.detach()
    const prevOwner = currentOwner
    const prevObserver = currentObserver
    currentOwner = this
    currentObserver = this.snapshot ? null : (this as Computation<unknown>)
    let next: T
    this.running = true
    try {
      next = this.fn(this._value)
    } catch (error) {
      if (this.effect) throw error
      // Notify dependants, but throw only when read, inside the caller's try/catch or boundary.
      this.failure = { error }
      for (const o of this.observers) o.state = DIRTY
      return
    } finally {
      this.running = false
      currentOwner = prevOwner
      currentObserver = prevObserver
    }
    if (this.failure || !this.initialized || !this.eq(next, this._value)) {
      this.failure = undefined
      this.initialized = true
      this._value = next
      for (const o of this.observers) o.state = DIRTY
    }
  }

  override dispose(): void {
    if (this.disposed) return
    super.dispose()
    this.detach()
    this.observers.clear()
  }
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

function flush(): void {
  if (!queue.length) return
  // An error no boundary takes is thrown once every queued effect has run: one failing effect
  // must not leave the others stale. (`flush` itself marks "none yet".)
  // Effects queued while it runs are appended, and this loop reaches them too.
  let error: unknown = flush
  for (const c of queue) {
    if (c.disposed) continue
    try {
      if (++c.runs > 100) throw new Error(CYCLE)
      c.update()
    } catch (e) {
      // Clean again, so the next change to what it read runs it again.
      c.state = CLEAN
      try {
        handleError(c, e)
      } catch (x) {
        if (error === flush) error = x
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
  if (rendering()) return () => {}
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
    if (source == null) continue
    for (const key of Reflect.ownKeys(source)) {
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

let scope: Scope | null = null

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

/** Where the server keeps the request's scope across `await` (its AsyncLocalStorage), when it has one. */
let lookup: (() => Scope | undefined) | undefined

/** Server only: how `currentScope` finds the request's scope after an `await`. */
export function setScopeLookup(fn: () => Scope | undefined): void {
  lookup = fn
}

/** A request may set up durable store observers. Only its render is a non-reactive snapshot. */
const rendering = (): boolean => scope !== null || lookup?.()?.data.has(STATE_KEY) === true

/** The active request or render scope (server only), or `null` in the browser. */
export function currentScope(): Scope | null {
  return scope ?? lookup?.() ?? null
}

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
