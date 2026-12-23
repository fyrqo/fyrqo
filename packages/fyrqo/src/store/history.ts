/**
 * Undo and redo for a store (RFC 0016): `defineStore(id, setup, { history: history({ limit: 50 }) })`. Its own module,
 * so a page whose stores have no history never loads it. Kept in memory only, never saved.
 */
import { STORE_HISTORY_GROUP_MS, STORE_HISTORY_LIMIT } from '#config/defaults'
import { batch, computed, effect, signal } from '#core'
import { deep } from './equals.ts'
import type { HistoryControls, HistoryHost, StoreHistory } from './store.ts'

type Data = Record<string, unknown>

export interface HistoryOptions<K extends string = string> {
  /** The most steps kept; the oldest goes first. */
  limit?: number
  /** Only these fields are undone and redone (default: all). */
  fields?: K[]
  /** Changes this close together (ms) are one step, as typing a word is. */
  groupMs?: number
}

/** Undo and redo for the store it is given to: `$undo()`, `$redo()`, `$canUndo`, `$canRedo`, `$batch(fn)`. */
export function history<K extends string = never>(
  options: HistoryOptions<K> = {},
  // Names that are only known to be strings cannot be checked: any store takes them.
): StoreHistory<string extends K ? never : K> {
  return { attach: (host) => attach(host, options) }
}

function attach({ fields, patch, known }: HistoryHost, options: HistoryOptions): HistoryControls {
  const limit = options.limit ?? STORE_HISTORY_LIMIT
  const groupMs = options.groupMs ?? STORE_HISTORY_GROUP_MS
  const only = options.fields
  const tracked = only ? fields.filter(([k]) => only.includes(k)) : fields
  // A step holds the fields it changed, each as it was on the other side of the step. The others are not touched: they
  // may have changed since, on another tab too.
  const past: Data[] = []
  const future: Data[] = []
  // Bumped whenever either list changes, for `canUndo` and `canRedo`.
  const version = signal(0)
  // What each field held when the effect last looked.
  for (const [k, f] of tracked) known[k] = f.peek()
  // When the open step last changed: a change less than `groupMs` after it joins it (`groupMs: 0` never groups).
  // 0: the next change starts a step.
  let lastAt = 0
  let forced = false

  effect(() => {
    const before: Data = {}
    for (const [k, f] of tracked) {
      const now = f.value
      // Equal to what is known: an undo or redo writing it, or a write that changed nothing.
      if (!deep(now, known[k])) before[k] = known[k]
      known[k] = now
    }
    if (Object.keys(before).length === 0) return
    const now = Date.now()
    // A change that joins the open step leaves what the step already holds.
    const open = forced || now - lastAt >= groupMs ? undefined : past.pop()
    past.push({ ...before, ...open })
    if (past.length > limit) past.shift()
    future.length = 0
    forced = false
    lastAt = now
    version.update((n) => n + 1)
  })

  // Moves one step from one list to the other, writing the state it arrives at.
  const step = (from: Data[], to: Data[]): void => {
    const target = from.pop()
    if (!target) return
    to.push(Object.fromEntries(Object.keys(target).map((k) => [k, known[k]])))
    Object.assign(known, target)
    lastAt = 0
    patch(target)
    version.update((n) => n + 1)
  }

  return {
    undo: () => step(past, future),
    redo: () => step(future, past),
    canUndo: computed(() => version.value >= 0 && past.length > 0),
    canRedo: computed(() => version.value >= 0 && future.length > 0),
    batch: (fn) => {
      forced = true
      try {
        return batch(fn)
      } finally {
        forced = false
        lastAt = 0
      }
    },
  }
}
