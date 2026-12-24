import { STATE_KEY } from '#config/keys'
import type { Scope } from '#core'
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
