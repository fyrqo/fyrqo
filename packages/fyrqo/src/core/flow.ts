import type { JSX } from './jsx.ts'
import { Computation, createRoot, ERROR, onCleanup, Signal, untrack } from './reactive.ts'

type Accessor<T> = () => T

/**
 * Maps a reactive list to rendered output, keyed by item identity. Each item is rendered once
 * and kept while it stays in the list; removed items are disposed.
 */
export function mapArray<T, U>(
  list: Accessor<readonly T[]>,
  map: (item: T, index: number) => U,
): Accessor<U[]> {
  let items: T[] = []
  let mapped: U[] = []
  let disposers: (() => void)[] = []
  onCleanup(() => {
    for (const d of disposers) d()
  })
  const c = new Computation<U[]>(() => {
    const next = list() ?? []
    return untrack(() => {
      const nextMapped: U[] = new Array(next.length)
      const nextDisposers: (() => void)[] = new Array(next.length)
      const reuse = new Map<T, number[]>()
      for (let i = 0; i < items.length; i++) {
        const item = items[i] as T
        const slots = reuse.get(item)
        if (slots) slots.push(i)
        else reuse.set(item, [i])
      }
      for (let i = 0; i < next.length; i++) {
        const item = next[i] as T
        const old = reuse.get(item)?.shift()
        if (old !== undefined) {
          nextMapped[i] = mapped[old] as U
          nextDisposers[i] = disposers[old] as () => void
          disposers[old] = noop
        } else {
          nextMapped[i] = createRoot((dispose) => {
            nextDisposers[i] = dispose
            return map(item, i)
          })
        }
      }
      for (const d of disposers) d()
      items = next.slice()
      mapped = nextMapped
      disposers = nextDisposers
      return mapped
    })
  }, false)
  return () => c.value
}

function noop(): void {}

export interface ForProps<T, U extends JSX.Element> {
  each: readonly T[] | null | undefined
  fallback?: JSX.Element
  children: (item: T, index: number) => U
}

/** Renders `children` for each item of `each`, keyed by identity. */
export function For<T, U extends JSX.Element>(props: ForProps<T, U>): JSX.Element {
  const mapped = mapArray(
    () => props.each ?? [],
    (item, i) => props.children(item, i),
  )
  return (): JSX.Element => {
    const out = mapped()
    return out.length === 0 && props.fallback !== undefined ? props.fallback : out
  }
}

export interface ShowProps<T> {
  when: T | null | undefined | false
  fallback?: JSX.Element
  /** JSX, or a function of the truthy value: called again when `when` changes to another truthy value. */
  children: JSX.Element | ((value: NonNullable<T>) => JSX.Element)
}

/** Renders `children` when `when` is truthy, otherwise `fallback`. */
export function Show<T>(props: ShowProps<T>): JSX.Element {
  const when = new Computation(() => props.when, false)
  const condition = new Computation<boolean>(() => !!when.value, false)
  const view = new Computation<JSX.Element>(() => {
    if (!condition.value) return props.fallback
    const c = props.children
    // A function of the value reads it, so another truthy value (Bea after Ada) renders it again and disposes
    // the previous one; plain children only depend on the condition.
    if (typeof c === 'function' && c.length > 0) {
      const value = when.value as NonNullable<T>
      return untrack(() => (c as (v: NonNullable<T>) => JSX.Element)(value))
    }
    return c as JSX.Element
  }, false)
  return () => view.value
}

export interface ErrorBoundaryProps {
  /** Shown instead of `children` after an error. A function receives the error and a `reset`. */
  fallback: JSX.Element | ((error: unknown, reset: () => void) => JSX.Element)
  children: JSX.Element
}

/** Calls zero-argument functions (lazy children) until a value comes out. */
const resolveLazy = (out: unknown): unknown => {
  while (typeof out === 'function' && !(out as () => unknown).length) out = (out as () => unknown)()
  return out
}

const NONE = Symbol()

/**
 * Renders `fallback` instead of `children` when they throw: while rendering on the server,
 * or while rendering or updating in the browser. `reset()` renders `children` again.
 */
export function ErrorBoundary(props: ErrorBoundaryProps): JSX.Element {
  const failure = new Signal<unknown>(NONE)
  const reset = (): void => {
    failure.value = NONE
  }
  const fallback = (e: unknown): JSX.Element => {
    const f = props.fallback
    return typeof f === 'function' ? untrack(() => f(e, reset)) : f
  }
  const view = new Computation<JSX.Element>(() => {
    const e = failure.value
    if (e !== NONE) return fallback(e)
    try {
      // Resolve lazy children here, so their errors are caught by this boundary.
      return resolveLazy(props.children) as JSX.Element
    } catch (err) {
      return fallback(err)
    }
  }, false)
  view.context = new Map([
    [
      ERROR,
      (e: unknown) => {
        failure.value = e
      },
    ],
  ])
  return () => view.value
}

/* ---------------------------------------------------------------- async */

/** A promise's outcome, once known. */
export type Settled<T> =
  | { status: 'pending' }
  | { status: 'fulfilled'; value: T }
  | { status: 'rejected'; error: unknown }

const outcomes = new WeakMap<PromiseLike<unknown>, Settled<unknown>>()

/** True for promises and other thenables. */
export const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null)?.then === 'function'

/**
 * Tracks a promise's outcome so it can be read synchronously: `pending` until it settles.
 * `onSettle` runs when it settles (if it hasn't yet).
 */
export function settled<T>(promise: PromiseLike<T>, onSettle?: () => void): Settled<T> {
  let s = outcomes.get(promise)
  if (!s) {
    s = { status: 'pending' }
    outcomes.set(promise, s)
    promise.then(
      (value) => outcomes.set(promise, { status: 'fulfilled', value }),
      (error) => outcomes.set(promise, { status: 'rejected', error }),
    )
  }
  if (onSettle && s.status === 'pending') promise.then(onSettle, onSettle)
  return s as Settled<T>
}

/**
 * Hooks the server renderer installs while it renders (unset in the browser). `suspend` makes
 * the current region wait for a promise; `boundary` renders a Suspense region; `image` is the
 * state of the automatic image priority.
 */
export const SSR_HOOKS: {
  /** Returns the promise to use for this place in the tree, waiting for it if pending. */
  suspend?: (<T>(value: T) => T) | undefined
  boundary?: ((render: () => unknown, fallback: () => unknown) => unknown) | undefined
  /** `fyrqo/image`: the document's automatic priority choice (unset in islands and Suspense regions). */
  image?: { auto: boolean } | undefined
} = {}

export interface SuspenseProps {
  /** Shown while anything inside is waiting for data. */
  fallback?: JSX.Element
  children: JSX.Element
}

/**
 * Marks a region that may wait for data (`<Await>`, async components, `defer`red loader
 * values). On the server the page is sent at once with `fallback` here, and the finished
 * region streams in when its data arrives. Without a `<Suspense>`, the page waits for the data.
 * In the browser, each `<Await>` shows its own fallback while it waits.
 */
export function Suspense(props: SuspenseProps): JSX.Element {
  const children = (): unknown => resolveLazy(props.children)
  return (SSR_HOOKS.boundary?.(children, () => props.fallback) ?? children) as JSX.Element
}

export interface AwaitProps<T> {
  /** A promise (or a plain value) to wait for: a `defer`red loader value, a fetch... */
  value: T | PromiseLike<T>
  /** Shown while waiting. Without one, the nearest `<Suspense>` fallback is shown instead. */
  fallback?: JSX.Element
  /** Shown if the promise rejects. Without one, the error goes to the nearest ErrorBoundary. */
  error?: (error: unknown) => JSX.Element
  children: (value: T) => JSX.Element
}

/** Renders `children(value)` once `value` resolves; `fallback` until then. */
export function Await<T>(props: AwaitProps<T>): JSX.Element {
  const { suspend, boundary } = SSR_HOOKS
  const version = new Signal(0)
  const view = (): JSX.Element => {
    version.value
    const v = suspend ? suspend(props.value) : props.value
    const s: Settled<T> = isThenable(v)
      ? settled(v, () => version.value++)
      : { status: 'fulfilled', value: v }
    if (s.status === 'fulfilled') return untrack(() => props.children(s.value))
    if (s.status === 'rejected') {
      if (props.error) return untrack(() => (props.error as (e: unknown) => JSX.Element)(s.error))
      throw s.error
    }
    return props.fallback
  }
  // On the server: with its own fallback it is its own Suspense region.
  if (suspend)
    return (
      props.fallback !== undefined && boundary ? boundary(view, () => props.fallback) : view()
    ) as JSX.Element
  const c = new Computation(view, false)
  return () => c.value
}
