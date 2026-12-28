declare const __FYRQO_BROWSER__: true | undefined
// Before the imports, as in `reactive.ts`: the browser build leaves out what only a server needs.
const server = typeof __FYRQO_BROWSER__ === 'undefined'

import type { JSX } from './jsx.ts'
import {
  batch,
  Computation,
  createRoot,
  ERROR,
  getOwner,
  isSignal,
  type Owner,
  onCleanup,
  rootEach,
  runWithOwner,
  Signal,
  untrack,
} from './reactive.ts'

type Accessor<T> = () => T

/** A rendered row: its output, how to give it a new item and position, and what it owns. */
type Row<T, U> = [out: U, update: (item: T, index: number) => void, root: Owner | null]

/**
 * Maps a reactive list to rows matched by `key(item)`. A row is created once per key and kept while its key
 * stays in the list: a kept row is handed its (possibly new) item and position, a row whose key left is
 * disposed. Repeated keys are matched in order: the second row with a key is the second one created with it.
 */
function mapRows<T, U>(
  list: Accessor<readonly T[]>,
  key: (item: T) => unknown,
  make: (item: T, index: number, root: Owner | null) => Row<T, U>,
): Accessor<U[]> {
  let keys: unknown[] = []
  let rows: Row<T, U>[] = []
  onCleanup(() => {
    for (const r of rows) r[2]?.dispose()
  })
  const c = new Computation<U[]>(() => {
    // Read item by item, so a list that is changed in place (`push` on a `reactive` one) makes the rows again too.
    const next = [...(list() ?? [])]
    // Untracked: the rows' own reads belong to them. Batched: a row given a new item and position updates once.
    return untrack(() =>
      batch(() => {
        if (server && !rows.length) {
          keys = next.map(key)
          rows = rootEach(next, make)
          return rows.map((r) => r[0])
        }
        const reuse = new Map<unknown, Row<T, U>[]>()
        rows.forEach((r, i) => {
          // (`push` answers with a number, so a key that is known is not set again.)
          reuse.get(keys[i])?.push(r) ?? reuse.set(keys[i], [r])
        })
        keys = next.map((item) => key(item))
        rows = next.map((item, i): Row<T, U> => {
          const kept = reuse.get(keys[i])?.shift()
          if (kept) {
            kept[1](item, i)
            return kept
          }
          return createRoot(() => make(item, i, getOwner()))
        })
        for (const left of reuse.values()) for (const r of left) r[2]?.dispose()
        return rows.map((r) => r[0])
      }),
    )
  }, false)
  return () => c.value
}

/**
 * Maps a reactive list to rendered output, keyed by item identity. Each item is rendered once
 * and kept while it stays in the list; removed items are disposed.
 */
export function mapArray<T, U>(
  list: Accessor<readonly T[]>,
  map: (item: T, index: number) => U,
): Accessor<U[]> {
  return mapRows(
    list,
    (item) => item,
    (item, i, root) => [map(item, i), noop, root],
  )
}

function noop(): void {}

/** What a row shows. In the browser it keeps that while others come and go. */
const row = <U>(out: U): U => (server && SSR_HOOKS.suspend ? out : parts(out))

export interface ForProps<T, U extends JSX.Element> {
  each: readonly T[] | null | undefined
  fallback?: JSX.Element
  /**
   * Called once per item, with the item and its position **when its row was created**: a row is kept when the
   * list is reordered, so the number is not its current position. Use `key` for that.
   */
  children: (item: T, index: number) => U
}

/** `For` with a `key`: rows are matched by key, and the item and its position are accessors. */
export interface KeyedForProps<T, U extends JSX.Element> {
  each: readonly T[] | null | undefined
  /** What identifies an item: an item with the same key keeps its row (focus, input) and updates it in place. */
  key: (item: T) => unknown
  fallback?: JSX.Element
  /** Called once per key, with the current item and the row's current position. */
  children: (item: () => T, index: () => number) => U
}

/**
 * Renders `children` for each item of `each`. Rows are keyed by identity, or by `key` when given:
 * then `children` receives the item and its current position as accessors.
 */
export function For<T, U extends JSX.Element>(props: KeyedForProps<T, U>): JSX.Element
export function For<T, U extends JSX.Element>(props: ForProps<T, U>): JSX.Element
export function For<T, U extends JSX.Element>(
  props: ForProps<T, U> | KeyedForProps<T, U>,
): JSX.Element {
  const each = (): readonly T[] => props.each ?? []
  let mapped: Accessor<U[]>
  if ('key' in props) {
    const keyed = props
    mapped = mapRows(each, keyed.key, (item, i, root) => {
      const current = new Signal(item)
      const index = new Signal(i)
      return [
        row(
          keyed.children(
            () => current.value,
            () => index.value,
          ),
        ),
        (next, at) => {
          current.value = next
          index.value = at
        },
        root,
      ]
    })
  } else {
    const plain = props
    mapped = mapArray(each, (item, i) => row(plain.children(item, i)))
  }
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

/** Server only: calls zero-argument functions (lazy children) until a value comes out. */
const resolveLazy = (out: unknown): unknown => {
  while (typeof out === 'function' && !out.length) out = out()
  return out
}

/** The functions that `parts` has made. */
const made = new WeakSet<object>()

/** Whether something in a drawn value can change by itself. */
export const changes = (value: unknown): boolean =>
  Array.isArray(value) ? value.some(changes) : typeof value === 'function' || isSignal(value)

/**
 * A drawn value whose functions and signals are each a computed of their own, down to the last one. The place that
 * shows them reads them one after the other: when one changes, the others keep what they made, and the components in
 * them their state. What a place writes while it is drawn does not draw it again either. `fail`: a boundary, which gets
 * their errors.
 */
export function parts<T>(value: T, fail?: (error: unknown) => void): T
export function parts(value: unknown, fail?: (error: unknown) => void): unknown {
  if (Array.isArray(value)) return value.map((v) => parts(v, fail))
  const read = isSignal(value) ? () => value.value : value
  if (typeof read !== 'function' || made.has(read)) return value
  const c = new Computation<unknown>(() => {
    try {
      return parts(read(), fail)
    } catch (e) {
      if (!fail) throw e
      return fail(e)
    }
  }, false)
  const part = (): unknown => c.value
  made.add(part)
  return part
}

/**
 * Server only: the context key of what an `ErrorBoundary` shows for an error. The server asks for it when a region
 * inside fails that went out as its fallback before.
 */
export const CAUGHT: unique symbol = Symbol('fyrqo.caught')

/**
 * Renders `fallback` instead of `children` when they throw: while rendering on the server, also in a `Suspense`
 * region that streams later, or while rendering or updating in the browser. `reset()` renders `children` again.
 */
export function ErrorBoundary(props: ErrorBoundaryProps): JSX.Element {
  // `[error]` after an update failed, `[]` otherwise. `reset()` writes a new `[]`, which always differs, so it
  // renders the children again even when the first render failed and nothing was stored.
  const failure = new Signal<unknown[]>([])
  let failed = false
  const reset = (): void => {
    if (failed) failure.value = []
  }
  const fallback = (e: unknown): JSX.Element => {
    failed = true
    const f = props.fallback
    return typeof f === 'function' ? untrack(() => f(e, reset)) : f
  }
  const fail = (e: unknown): void => {
    failure.value = [e]
  }
  const view = new Computation<JSX.Element>(() => {
    const f = failure.value
    failed = false
    if (f.length) return fallback(f[0])
    if (server && SSR_HOOKS.attempt)
      return SSR_HOOKS.attempt(() => props.children, fallback) as JSX.Element
    try {
      // Lazy children begin here, so an error in them shows the fallback at once. What they return is a part of its own.
      const children: unknown = props.children
      const lazy = typeof children === 'function' && !children.length
      return parts(lazy ? children() : children, fail) as JSX.Element
    } catch (err) {
      return fallback(err)
    }
  }, false)
  view.context = new Map<symbol, unknown>([[ERROR, fail]])
  if (server) view.context.set(CAUGHT, fallback)
  const shown = () => view.value
  // In a list in the browser: a boundary around it would call it itself, and make this one anew with each failure.
  return server && SSR_HOOKS.attempt ? shown : [shown]
}
/* ---------------------------------------------------------------- async */

/** A promise's outcome, once known. */
export type Settled<T> =
  { status: 'pending' } | { status: 'fulfilled'; value: T } | { status: 'rejected'; error: unknown }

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
 * the current region wait for a promise; `boundary` renders a Suspense region; `attempt` renders the
 * children of an ErrorBoundary; `image` is the state of the automatic image priority; `rendering` is
 * there on every server.
 */
export const SSR_HOOKS: {
  /** Returns the promise to use for this place in the tree, waiting for it if pending. */
  suspend?: (<T>(value: T) => T) | undefined
  boundary?: ((render: () => unknown, fallback: () => unknown) => unknown) | undefined
  attempt?: ((children: () => unknown, instead: (error: unknown) => unknown) => unknown) | undefined
  /** `fyrqo/image`: the document's automatic priority choice (unset in islands and Suspense regions). */
  image?: { auto: boolean } | undefined
  /** Whether the code that asks belongs to a page's render, also after an `await`. */
  rendering?: () => boolean
  /** The owner of the code that runs, also after an `await` in an async component. */
  around?: () => Owner | null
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
  const children = (): unknown => (server ? resolveLazy(props.children) : props.children)
  return ((server && SSR_HOOKS.boundary?.(children, () => props.fallback)) ||
    children) as JSX.Element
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
  // The value last rendered, and the promise that settled last: only the current value's outcome renders the
  // region again. A late answer to an older request must not replace what the newer one rendered (and what was
  // typed into it), and the region renders again only when its value or that outcome changes.
  let current: unknown
  const done = new Signal<unknown>(undefined)
  const view = (v: T | PromiseLike<T>): JSX.Element => {
    const s: Settled<T> = isThenable(v)
      ? settled(
          v,
          current === v
            ? undefined
            : () => {
                if (current === v) done.value = v
              },
        )
      : { status: 'fulfilled', value: v }
    current = v
    if (s.status === 'fulfilled') return untrack(() => props.children(s.value))
    if (s.status === 'rejected') {
      if (props.error) return untrack(() => (props.error as (e: unknown) => JSX.Element)(s.error))
      throw s.error
    }
    // The server renders the fallback of a region by itself.
    return server && SSR_HOOKS.boundary ? undefined : props.fallback
  }
  // On the server: with its own fallback it is its own Suspense region.
  if (server && SSR_HOOKS.suspend) {
    const { suspend, boundary } = SSR_HOOKS
    const render = (): JSX.Element => view(suspend(props.value))
    return (
      props.fallback !== undefined && boundary ? boundary(render, () => props.fallback) : render()
    ) as JSX.Element
  }
  const value = new Computation(() => props.value, false)
  const c = new Computation(() => {
    done.value
    return view(value.value)
  }, false)
  return () => c.value
}
