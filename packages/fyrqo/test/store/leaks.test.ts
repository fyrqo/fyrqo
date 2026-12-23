/**
 * Stores and resources let go of what is disposed (RFC 0017): keyed instances and resources with requests in
 * flight, made and disposed many times, leave the heap where it was.
 */
import '../dom/setup.ts'
import { describe, expect, test } from 'bun:test'
import { computed, createRoot, type ReadonlySignal, runInScope, signal } from '#core'
import { defineStore, resource, type StorageDriver, useStore } from '../../src/store/index.ts'
import { growth, MAX_GROWTH, released } from '../core/leak.ts'

/** Storage that keeps nothing: what a store saves is not what is measured, its own parts are. */
const nowhere: StorageDriver = { get: () => undefined, set: () => {}, remove: () => {} }

/** A fetcher that never answers on its own: the request stays in flight until it is aborted. */
const pending = (_: number, { signal: abort }: { signal: AbortSignal }): Promise<number> =>
  new Promise((_resolve, reject) =>
    abort.addEventListener('abort', () => reject(abort.reason), { once: true }),
  )

describe('leaks (RFC 0017)', () => {
  test('keyed store instances, saved and subscribed to, then disposed, leave nothing', async () => {
    const def = defineStore('leak-keyed', () => ({ n: signal(0) }), {
      persist: { storage: nowhere, sync: false },
    })
    let i = 0
    const objects = await growth(() => {
      const store = useStore(def, { key: String(i++) })
      store.$subscribe(() => {})
      store.n.value = 1
      store.$dispose()
    })
    expect(objects).toBeLessThan(MAX_GROWTH)
  })

  test('a disposed keyed instance is collected', async () => {
    const def = defineStore('leak-keyed-ref', () => ({ n: signal(0) }))
    expect(
      await released(() => {
        const store = useStore(def, { key: 'one' })
        store.$dispose()
        return store
      }),
    ).toBe(true)
  })

  test('an `app` store keeps nothing of the request that used it first and left something in it', async () => {
    const def = defineStore(
      'leak-app',
      () => ({ count: signal(0), notes: signal<ReadonlySignal<string>[]>([]) }),
      { scope: 'app', handoff: false },
    )
    expect(
      await released(() => {
        const scope = { data: new Map() }
        runInScope(scope, () =>
          createRoot(() => {
            const { count, notes } = useStore(def)
            notes.value = [computed(() => `${count.value} notes`)]
            return notes.value[0]?.value
          }),
        )
        return scope
      }),
    ).toBe(true)
    const store = useStore(def)
    store.count.value = 1
    expect(store.notes.value[0]?.value).toBe('1 notes')
    store.$dispose()
  })

  test('resources with a request in flight, disposed with their scope, abort it and leave nothing', async () => {
    let aborted = 0
    let i = 0
    const objects = await growth(() =>
      createRoot((dispose) => {
        resource(
          () => i++,
          (n, ctx) => {
            ctx.signal.addEventListener('abort', () => aborted++, { once: true })
            return pending(n, ctx)
          },
        )
        dispose()
      }),
    )
    expect(objects).toBeLessThan(MAX_GROWTH)
    expect(aborted).toBe(i)
  })

  test('shared resources, one key each, stay within the cache bound however many keys there were', async () => {
    let i = 0
    const objects = await growth(() =>
      createRoot((dispose) => {
        const n = i++
        resource(() => n, pending, { key: (k) => ['leak', k] })
        dispose()
      }),
    )
    expect(objects).toBeLessThan(MAX_GROWTH)
  })
})
