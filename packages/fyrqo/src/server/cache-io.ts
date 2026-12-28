/**
 * Reads and writes of the response cache's store. A cache is a help, never a condition: a store that fails, or does
 * not answer in time, costs a render and one line in the log, never the visitor's answer. Nobody waits for a write.
 */

import {
  CACHE_READ_TIMEOUT,
  CACHE_TTL_MAX,
  CACHE_WRITE_INTERVAL,
  CACHE_WRITE_TIMEOUT,
} from '#config/defaults'
import { isThenable } from '#core'
import type { RequestContext } from '#router'
import { type CacheEntry, type CacheStore, waitUntil } from './cache.ts'
import { platformOf } from './context-parts.ts'

/** The copy this instance made last for a key, until the store is done with it. */
export interface Writing {
  /** `undefined` once an invalidation dropped it. */
  entry: CacheEntry | undefined
  done: Promise<void>
  /** When the store is surely done with it: a host may end a request's work before that. */
  until: number
}

/** How long the work on one write can take (ms): its turn, the write, and a delete after it. */
const WORK = 2 * CACHE_WRITE_TIMEOUT + CACHE_WRITE_INTERVAL

export interface CacheIo {
  /** The copies on their way into the store, by cache key: until they are there, this instance answers from them. */
  writes: Map<string, Writing>
  /** The copy of `key`: not a promise when the store answers at once (in memory). */
  read(key: string, ctx: RequestContext): CacheEntry | undefined | Promise<CacheEntry | undefined>
  /** Stores a copy behind the answer; `ttl`: the seconds it can still be served. */
  write(key: string, entry: CacheEntry, ttl: number, ctx: RequestContext): void
  /** Takes a copy out of the store, behind the answers. This instance does not serve it any more. */
  drop(key: string, ctx: RequestContext): void
}

/** `work`, or an error when it takes more than `ms`. */
function answered<T>(work: PromiseLike<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`\`${what}\` took more than ${ms} ms`)), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

type Report = (error: unknown, ctx: RequestContext, label: string) => void

/** Reports that the store fails to read or write once, until it works again. */
function outages(report: Report) {
  const failing = new Set<'read' | 'write'>()
  return {
    failed(what: 'read' | 'write', error: unknown, ctx: RequestContext): undefined {
      if (failing.has(what)) return
      failing.add(what)
      report(
        error,
        ctx,
        `cache.store failed to ${what}, so pages are rendered for each request until it works again`,
      )
    },
    worked(what: 'read' | 'write'): void {
      if (failing.size > 0) failing.delete(what)
    },
  }
}

/** The store of one app's cache as its requests use it. `max` bounds the copies that wait for a slow store. */
export function cacheIo(store: CacheStore, max: number, report: Report): CacheIo {
  const writes = new Map<string, Writing>()
  /** When this instance last wrote a key, for a second, the oldest first (a clock nobody sets back). */
  const last = new Map<string, number>()
  const { failed, worked } = outages(report)

  /** The copy of `key` on its way into the store. */
  const own = (key: string): Writing | undefined => {
    const w = writes.size > 0 ? writes.get(key) : undefined
    return w && Date.now() < w.until ? w : undefined
  }
  /** What the store found for `key`, or the newer copy made while it was reading. */
  const newest = (key: string, found: CacheEntry | undefined): CacheEntry | undefined => {
    const made = own(key)
    return made ? made.entry : found
  }

  /** Gives the store a copy: what it answers, nothing when the copy is there already (in memory). */
  function send(key: string, entry: CacheEntry, ttl: number): Promise<void> | undefined {
    const sent = store.set(key, entry, { ttl: Math.min(ttl, CACHE_TTL_MAX) })
    if (!isThenable(sent)) return undefined
    const now = performance.now()
    last.delete(key)
    last.set(key, now)
    for (const [old, at] of last) {
      if (now - at < CACHE_WRITE_INTERVAL) break
      last.delete(old)
    }
    return answered(sent, CACHE_WRITE_TIMEOUT, 'set')
  }

  async function remove(key: string): Promise<void> {
    const gone = store.delete(key)
    if (isThenable(gone)) await answered(gone, CACHE_WRITE_TIMEOUT, 'delete')
  }

  /** Waits for the write of `key` before this one, and until a second has passed since. */
  async function turn(key: string, before: Writing | undefined): Promise<void> {
    if (before) await answered(before.done, CACHE_WRITE_TIMEOUT, 'set').catch(() => {})
    const at = last.get(key)
    const rest = at === undefined ? 0 : at + CACHE_WRITE_INTERVAL - performance.now()
    if (rest > 0) await new Promise((resolve) => setTimeout(resolve, rest))
  }

  return {
    writes,
    read(key, ctx) {
      const mine = own(key)
      if (mine) return mine.entry
      try {
        const found = store.get(key)
        if (isThenable(found))
          return answered(found, CACHE_READ_TIMEOUT, 'get').then(
            (entry) => {
              worked('read')
              return newest(key, entry)
            },
            (e) => newest(key, failed('read', e, ctx)),
          )
        worked('read')
        return found
      } catch (e) {
        return failed('read', e, ctx)
      }
    },
    write(key, entry, ttl, ctx) {
      const now = Date.now()
      // Those whose host ended the work before it was done.
      for (const [k, w] of writes) if (now >= w.until) writes.delete(k)
      const before = writes.get(key)
      if (!before && writes.size > max) return
      const mine: Writing = { entry, done: Promise.resolve(), until: now + WORK }
      let sent: Promise<void> | undefined
      if (!before && !last.has(key)) {
        try {
          sent = send(key, entry, ttl)
        } catch (e) {
          return failed('write', e, ctx)
        }
        if (!sent) return worked('write')
      }
      writes.set(key, mine)
      const run = async (): Promise<void> => {
        if (!sent) {
          await turn(key, before)
          // A newer copy took its place, or it was dropped.
          if (writes.get(key) !== mine || !mine.entry) return
          sent = send(key, mine.entry, ttl)
        }
        try {
          await sent
        } finally {
          // Dropped while the store was writing: it does not come back.
          if (!mine.entry) await remove(key)
        }
        worked('write')
      }
      mine.done = run()
        .catch((e) => failed('write', e, ctx))
        .finally(() => {
          if (writes.get(key) === mine) writes.delete(key)
        })
      waitUntil(platformOf(ctx), mine.done)
    },
    drop(key, ctx) {
      const before = writes.get(key)
      if (before) before.entry = undefined
      const mine: Writing = { entry: undefined, done: Promise.resolve(), until: Date.now() + WORK }
      // Until the store is done with it, this instance knows that there is no copy.
      if (before || writes.size <= max) writes.set(key, mine)
      mine.done = turn(key, before)
        .then(() => remove(key))
        .catch((e) => failed('write', e, ctx))
        .finally(() => {
          if (writes.get(key) === mine) writes.delete(key)
        })
      waitUntil(platformOf(ctx), mine.done)
    },
  }
}
