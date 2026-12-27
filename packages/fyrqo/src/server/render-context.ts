import { STATE_KEY } from '#config/keys'
import type { Scope } from '#core'
import { CAUGHT } from '#core/flow'
import type { Owner } from '#core/reactive'
import type { LateValues } from './late.ts'

export type IslandStrategy = 'load' | 'idle' | 'visible' | 'interaction'

export interface IslandUse {
  id: string
  url: string
  strategy: IslandStrategy
  /** Its catalog chunk for the page's locale (`fyrqo/i18n`). */
  catalog?: string
}

export interface RenderContext {
  /** Maps island module ids to client chunk URLs. */
  resolveIsland: (id: string) => string | undefined
  /** Islands rendered so far, in order. */
  islands: IslandUse[]
  /** The browser hydrates all of it as one, as if it were the inside of an island (`fyrqo/vite`). */
  root?: boolean
  dev: boolean
  /** Bytes of an island's props past which `dev` warns (`app.islands.propsWarn`). `0`: never. Default 16 384. */
  propsWarn?: number
  /** Per-request scope; stores keep their server instances here. Created if omitted. */
  scope?: Scope
  /** An island's catalog chunk for the page's locale (`fyrqo/i18n`), if it has text in it. */
  resolveCatalog?: (id: string) => string | undefined
  /** What async components returned that still waits, and its places in their HTML. */
  late?: LateValues
}

export interface RenderOptions {
  /** Milliseconds to wait for data before giving up. Default 10 000. */
  timeout?: number
  /** Report a delayed region without discarding the already delivered shell. */
  onError?: (cause: unknown, id: number) => void
}

export interface RenderStream {
  /** The page with each pending Suspense region showing its fallback. */
  shell: string
  /** True if regions follow in `chunks`. */
  streaming: boolean
  /** Each finished region as HTML that replaces its fallback, in the order they finish. */
  chunks: () => AsyncGenerator<string>
}

/** Collects `{ storeId: snapshot }` for stores used during a render. */
export function collectState(scope: Scope): Record<string, unknown> | null {
  const entries = scope.data.get(STATE_KEY) as Map<string, () => unknown> | undefined
  if (!entries || entries.size === 0) return null
  const out: Record<string, unknown> = {}
  for (const [id, snapshot] of entries) out[id] = snapshot()
  return out
}

/** A region (a Suspense boundary, or the whole page) and the promises it waits for. */
export interface Region {
  pending: Set<PromiseLike<unknown>>
}

/** Thrown when data a page waits for takes longer than the render timeout. */
export class RenderTimeoutError extends Error {}

/** Waits for what a region waits for, until `deadline`. */
export const settle = (pending: Set<PromiseLike<unknown>>, deadline: number): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new RenderTimeoutError('The page took too long to load')),
      Math.max(0, deadline - Date.now()),
    )
    Promise.allSettled(pending).then(() => {
      clearTimeout(timer)
      resolve()
    })
  })

/** A part of the page that streams: a region, or what an `<ErrorBoundary>` shows in its place. */
export interface Part extends Position {
  render: () => unknown
  pending: Set<PromiseLike<unknown>>
}

/** A Suspense region sent as its fallback, to be rendered again and streamed when ready. */
export interface Deferred extends Part {
  id: number
}

export interface RenderState {
  /** Stream Suspense regions (true), or wait for everything (false). */
  stream: boolean
  deferred: Deferred[]
  ids: number
  /** Async component results by tree position. */
  calls: Map<string, unknown>
}

/** Where a render pass starts: its place in the tree, its island depth, and what is around it there. */
export interface Position {
  path: string
  counter: number
  depth: number
  /** Contexts and `<ErrorBoundary>`s. */
  owner: Owner | null
}

/** What the nearest `<ErrorBoundary>` around a part that failed shows in its place; nothing without one. */
export function caught({ path, counter, depth, owner }: Part, error: unknown): Part | undefined {
  for (let o = owner; o; o = o.owner) {
    const show = o.context?.get(CAUGHT)
    if (typeof show !== 'function') continue
    // It is outside of its boundary: an error of its own goes on to the next one. And its place in the tree is not the
    // part's: what that one called there is not what it calls.
    const at = { path: `${path}!`, counter, depth, owner: o.owner }
    return { ...at, render: () => show(error), pending: new Set() }
  }
  return undefined
}
