import '../dom/setup.ts'
import { describe, expect, test } from 'bun:test'
import { BUILD_KEY, NAVIGATION_KEY, STORES_KEY } from '#config/keys'
import { createRoot, effect, runInScope, signal } from '#core'
import { invalidate, mutation, resource, type StorageDriver } from '../../src/store/index.ts'

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
let n = 0
const uid = (name: string) => `${name}-${n++}`

/** A fetcher that answers after `ms`, records its calls and whether each one was aborted. */
function server<S, T>(ms: number, answer: (source: S) => T | Error) {
  const calls: { source: S; signal: AbortSignal }[] = []
  const fetch = async (source: S, { signal }: { signal: AbortSignal }): Promise<T> => {
    calls.push({ source, signal })
    await Bun.sleep(ms)
    const value = answer(source)
    if (value instanceof Error) throw value
    return value
  }
  return { calls, fetch }
}

describe('resource: source', () => {
  test('a new source value aborts the old request and drops its answer; no value is idle', async () => {
    const id = signal<number | null>(1)
    const api = server(20, (n: number) => `product ${n}`)
    const r = resource(() => id.value, api.fetch)
    expect(r.status.value).toBe('loading')
    id.value = 2
    expect(api.calls[0]?.signal.aborted).toBe(true)
    await tick(40)
    expect(r.data.value).toBe('product 2')
    expect(r.status.value).toBe('success')
    expect(api.calls.map((c) => c.source)).toEqual([1, 2])
    id.value = null
    expect([r.status.value, r.data.value, r.loading.value]).toEqual(['idle', undefined, false])
  })

  test('a resource disposed mid-fetch aborts it and writes nothing after', async () => {
    const api = server(20, () => 'late')
    const [r, dispose] = createRoot((d) => [resource(() => true, api.fetch), d] as const)
    dispose()
    expect(api.calls[0]?.signal.aborted).toBe(true)
    await tick(40)
    expect(r.data.value).toBe(undefined)
  })

  test('keepPrevious shows the last data while the next source loads', async () => {
    const id = signal(1)
    const api = server(10, (n: number) => n * 10)
    const r = resource(() => id.value, api.fetch, { keepPrevious: true })
    await tick(20)
    id.value = 2
    expect([r.data.value, r.status.value]).toEqual([10, 'loading'])
    await tick(20)
    expect(r.data.value).toBe(20)
    const plain = resource(() => id.value, api.fetch)
    await tick(20)
    id.value = 3
    expect(plain.data.value).toBe(undefined)
  })

  test('status: loading, success, refreshing, error; updatedAt moves on each answer', async () => {
    let fail = false
    const r = resource(async () => {
      await Bun.sleep(5)
      if (fail) throw new Error('down')
      return 'ok'
    })
    expect(r.status.value).toBe('loading')
    await tick(15)
    expect(r.status.value).toBe('success')
    const at = r.updatedAt.value
    expect(at).toBeGreaterThan(0)
    const again = r.refetch()
    expect([r.status.value, r.loading.value]).toEqual(['refreshing', true])
    await again
    expect(r.updatedAt.value).toBeGreaterThanOrEqual(at)
    fail = true
    await r.refetch()
    expect([r.status.value, r.data.value]).toEqual(['error', 'ok'])
    expect(r.error.value).toBeInstanceOf(Error)
  })

  test('on the server it fetches nothing and shows initial', () => {
    const api = server(1, () => 'fetched')
    const r = runInScope({ data: new Map() }, () =>
      resource(() => 'x', api.fetch, { initial: 'from loader', key: ['ssr'] }),
    )
    expect([r.data.value, r.status.value]).toEqual(['from loader', 'success'])
    expect(api.calls).toEqual([])
  })

  test('on the server it loads without initial, as the browser does first', () => {
    const api = server(1, () => 'fetched')
    const seen = [() => 'x', () => null].map((source) =>
      runInScope({ data: new Map() }, () => {
        const r = resource(source, api.fetch, { cacheKey: uid('ssr') })
        return [r.data.value, r.status.value, r.loading.value]
      }),
    )
    expect(seen).toEqual([
      [undefined, 'loading', true],
      [undefined, 'idle', false],
    ])
    expect(api.calls).toEqual([])
  })
})

describe('resource: shared cache', () => {
  test('one key, one request: readers share data and state', async () => {
    const key = uid('product')
    const api = server(10, () => ({ id: 1, name: 'chair' }))
    const a = resource(() => 1, api.fetch, { key: (id) => [key, id] })
    const b = resource(() => 1, api.fetch, { key: (id) => [key, id] })
    expect(api.calls.length).toBe(1)
    expect(b.status.value).toBe('loading')
    await tick(20)
    expect(a.data.value).toBe(b.data.value)
    expect(b.data.value).toEqual({ id: 1, name: 'chair' })
  })

  test('a fresh entry is not fetched again; a stale one is, showing what it has', async () => {
    const key = uid('fresh')
    const api = server(5, () => 'v')
    resource(() => 1, api.fetch, { key: [key], staleTime: 60_000 })
    await tick(15)
    const again = resource(() => 1, api.fetch, { key: [key], staleTime: 60_000 })
    expect([api.calls.length, again.data.value, again.status.value]).toEqual([1, 'v', 'success'])
    const stale = resource(() => 1, api.fetch, { key: [key] })
    expect([api.calls.length, stale.status.value, stale.data.value]).toEqual([2, 'refreshing', 'v'])
  })

  test('initial with staleTime fetches nothing on start; without it, once', async () => {
    const api = server(5, () => 'fetched')
    const fresh = resource(() => 1, api.fetch, { initial: 'loader', staleTime: 1000 })
    expect([api.calls.length, fresh.data.value]).toEqual([0, 'loader'])
    const once = resource(() => 1, api.fetch, { initial: 'loader' })
    expect(api.calls.length).toBe(1)
    await tick(15)
    expect(once.data.value).toBe('fetched')
  })

  test('the data of a page that opens later is newer than what is in memory, until something newer comes', async () => {
    const key = uid('price')
    let price = 110
    const api = server(5, () => price)
    /** An island of the page that is open, with the data of its loader. */
    const mount = (initial?: number) =>
      createRoot(() =>
        resource(() => 1, api.fetch, {
          key: [key],
          staleTime: 60_000,
          ...(initial === undefined ? {} : { initial }),
        }),
      )
    const router = Reflect.get(globalThis, NAVIGATION_KEY)
    /** Client navigation puts in a page that the server answered with at this time. */
    const opens = (answered = performance.now()) =>
      Reflect.set(globalThis, NAVIGATION_KEY, { answered })
    try {
      const shown = mount(100)
      // A page that was fetched ahead: what it brings is as old as its answer.
      opens(performance.now() - 50)
      mount(80)
      expect([shown.data.value, shown.status.value, api.calls.length]).toEqual([80, 'success', 0])
      expect(Date.now() - shown.updatedAt.value).toBeGreaterThanOrEqual(50)
      // Asked for after the page came: newer than the page, also for an island that starts later on it.
      const page = performance.now()
      await tick(1)
      await shown.refetch()
      expect(mount(80).data.value).toBe(110)
      // So it is than a page that was fetched ahead before.
      opens(page)
      expect(mount(90).data.value).toBe(110)
      // An answer that was asked for before the page is older, though it comes later.
      price = 70
      const late = shown.refetch()
      expect(shown.status.value).toBe('refreshing')
      await tick(1)
      opens()
      mount(60)
      await late
      await tick(10)
      expect([shown.data.value, shown.status.value]).toEqual([60, 'success'])
      expect(api.calls.at(-1)?.signal.aborted).toBe(true)
    } finally {
      Reflect.set(globalThis, NAVIGATION_KEY, router)
    }
  })

  test('an `initial` that only stands in for the data does not take the place of data', async () => {
    const key = uid('orders')
    const api = server(5, () => ['chair'])
    const mount = () => createRoot(() => resource(() => 1, api.fetch, { key: [key], initial: [] }))
    const router = Reflect.get(globalThis, NAVIGATION_KEY)
    try {
      mount()
      await tick(15)
      Reflect.set(globalThis, NAVIGATION_KEY, { answered: performance.now() })
      const next = mount()
      expect([next.data.value, next.status.value]).toEqual([['chair'], 'refreshing'])
    } finally {
      Reflect.set(globalThis, NAVIGATION_KEY, router)
    }
  })

  test('invalidate by prefix or test refetches the entries in use, and marks the rest stale', async () => {
    const key = uid('todos')
    let version = 1
    const api = server(5, (list: string) => `${list} v${version}`)
    const a = resource(() => 'a', api.fetch, { key: (l) => [key, l], staleTime: 60_000 })
    const [, dispose] = createRoot(
      (d) =>
        [resource(() => 'b', api.fetch, { key: (l) => [key, l], staleTime: 60_000 }), d] as const,
    )
    await tick(15)
    dispose()
    version = 2
    await invalidate([key])
    expect(a.data.value).toBe('a v2')
    // The unused entry was not fetched, but is stale: the next reader fetches it.
    expect(api.calls.filter((c) => c.source === 'b').length).toBe(1)
    const b = resource(() => 'b', api.fetch, { key: (l) => [key, l], staleTime: 60_000 })
    await tick(15)
    expect(b.data.value).toBe('b v2')
    version = 3
    await invalidate((k) => k[0] === key && k[1] === 'a')
    expect([a.data.value, b.data.value]).toEqual(['a v3', 'b v2'])
    // Object keys match whatever the order of their fields.
    const obj = uid('obj')
    const page = server(5, (n: number) => `page ${n}`)
    resource(() => 1, page.fetch, { key: [obj, { page: 1, size: 10 }] })
    const same = resource(() => 1, page.fetch, { key: [obj, { size: 10, page: 1 }] })
    expect(page.calls.length).toBe(1)
    await tick(15)
    expect(same.data.value).toBe('page 1')
  })

  test('an unused entry is freed after gcTime, and past maxEntries the least recently used goes', async () => {
    // `Infinity`, which a timer takes for no wait, is as long as the page is open.
    for (const [gcTime, asked] of [[10, 2] as const, [Number.POSITIVE_INFINITY, 1] as const]) {
      const key = uid('gc')
      const api = server(1, (n: number) => n)
      const [, dispose] = createRoot(
        (d) =>
          [resource(() => 1, api.fetch, { key: [key], gcTime, staleTime: 60_000 }), d] as const,
      )
      await tick(5)
      dispose()
      await tick(20)
      resource(() => 1, api.fetch, { key: [key], staleTime: 60_000 })
      expect(api.calls.length).toBe(asked)
    }

    // One that is used again in time stays, for the next reader too.
    const back = server(1, (n: number) => n)
    const key = uid('back')
    const use = (): (() => void) =>
      createRoot((d) => {
        resource(() => 1, back.fetch, { key: [key], gcTime: 10, staleTime: 60_000 })
        return d
      })
    const dispose = use()
    await tick(5)
    dispose()
    use()
    await tick(20)
    use()
    expect(back.calls.length).toBe(1)

    const lru = uid('lru')
    const many = server(1, (n: number) => n)
    const disposers: (() => void)[] = []
    for (const i of [1, 2, 3])
      createRoot((d) => {
        resource(() => i, many.fetch, { key: (n) => [lru, n], maxEntries: 2, staleTime: 60_000 })
        disposers.push(d)
      })
    await tick(10)
    for (const d of disposers) d()
    // Entry 1 went when entry 3 came; 3 is still kept.
    resource(() => 3, many.fetch, { key: (n) => [lru, n], maxEntries: 2, staleTime: 60_000 })
    expect(many.calls.length).toBe(3)
    resource(() => 1, many.fetch, { key: (n) => [lru, n], maxEntries: 2, staleTime: 60_000 })
    expect(many.calls.length).toBe(4)
  })
})

describe('resource: a saved copy (`cacheKey`)', () => {
  /** The copies in a storage, without the list of their names. */
  const copies = (cacheKey: string, keys: Iterable<string> = Object.keys(sessionStorage)) =>
    [...keys].filter((k) => k.startsWith(`resource:${cacheKey}`) && !k.endsWith(':'))
  /** The page's stores of `cacheKey`, by id. */
  const stores = (cacheKey: string): Map<unknown, unknown> => {
    const map: unknown = Reflect.get(Object(Reflect.get(globalThis, STORES_KEY)), 'stores')
    const found = map instanceof Map ? [...map] : []
    return new Map(found.filter(([id]) => String(id).startsWith(`persisted:resource:${cacheKey}`)))
  }

  test('each value of the source has an entry and a copy of its own', async () => {
    const cacheKey = uid('product')
    const id = signal(1)
    const api = server(5, (n: number) => `product ${n}`)
    const r = resource(() => id.value, api.fetch, { cacheKey })
    await tick(15)
    expect(r.data.value).toBe('product 1')
    id.value = 2
    expect([r.data.value, r.status.value]).toEqual([undefined, 'loading'])
    await tick(15)
    expect(r.data.value).toBe('product 2')
    await r.refetch()
    expect(api.calls.map((c) => c.source)).toEqual([1, 2, 2])
    // Back to the first: shown at once, and fetched again.
    id.value = 1
    expect([r.data.value, r.status.value]).toEqual(['product 1', 'refreshing'])
    await tick(15)
    expect(copies(cacheKey).length).toBe(2)
    // Another reader of the same product shares its entry, `invalidate` reaches both products.
    const other = resource(() => 1, api.fetch, { cacheKey, staleTime: 60_000 })
    expect(other.data.value).toBe('product 1')
    const before = api.calls.length
    await invalidate([cacheKey])
    expect(api.calls.length).toBe(before + 1)
  })

  test('a fixed key fetches again for another value of the source, and development says so', async () => {
    const warnings: string[] = []
    const original = console.warn
    const dev = process.env.DEV
    process.env.DEV = 'true'
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '))
    try {
      const key = uid('fixed')
      const id = signal({ id: 1 })
      const api = server(5, (p: { id: number }) => `product ${p.id}`)
      const r = resource(() => id.value, api.fetch, { key })
      await tick(15)
      // Another object that says the same: nothing to fetch.
      id.value = { id: 1 }
      await tick(15)
      expect([api.calls.length, warnings.length]).toEqual([1, 0])
      id.value = { id: 2 }
      expect(r.status.value).toBe('refreshing')
      await tick(15)
      expect(r.data.value).toBe('product 2')
      await r.refetch()
      expect(api.calls.map((c) => c.source.id)).toEqual([1, 2, 2])
      expect(warnings.length).toBe(1)
      expect(warnings[0]).toContain(`resource ["${key}"]: its source gave another value`)
    } finally {
      console.warn = original
      if (dev === undefined) delete process.env.DEV
      else process.env.DEV = dev
    }
  })

  test('a fixed key: another value after none, and values that point back to themselves', async () => {
    const id = signal<number | null>(1)
    const api = server(1, (n: number) => `product ${n}`)
    const r = resource(() => id.value, api.fetch, { key: uid('dialog'), staleTime: 60_000 })
    await tick(10)
    for (const next of [null, 2, null, 2]) {
      id.value = next
      await tick(10)
    }
    // Fetched for 2 though the answer for 1 was fresh, and not again for the same value.
    expect([r.data.value, api.calls.map((c) => c.source)]).toEqual(['product 2', [1, 2]])

    interface Node {
      name: string
      parent?: Node
      children: Node[]
    }
    const node = (name: string): Node => {
      const parent: Node = { name: 'root', children: [] }
      const child: Node = { name, parent, children: [] }
      parent.children.push(child)
      return child
    }
    const at = signal(node('a'))
    const tree = server(1, (n: Node) => n.name)
    const open = resource(() => at.value, tree.fetch, { key: uid('tree') })
    await tick(10)
    at.value = node('a')
    await tick(10)
    at.value = node('b')
    await tick(10)
    expect([open.data.value, tree.calls.length]).toEqual(['b', 2])
  })

  test('keys of large numbers, maps and sets are told apart', async () => {
    const api = server(1, (of: unknown) => String(of))
    const values = [
      1n,
      2n,
      new Set(['a']),
      new Set(['b']),
      new Map([['a', 1]]),
      new Map([['a', 2]]),
    ]
    const name = uid('kinds')
    const all = values.map((v) => resource(() => v, api.fetch, { key: (v) => [name, v] }))
    await tick(15)
    expect(api.calls.length).toBe(values.length)
    expect(all.map((r) => r.data.value)).toEqual(values.map(String))
  })

  test('an entry that is freed gives up the store of its copy, and the newest copies stay', async () => {
    const cacheKey = uid('search')
    const q = signal('a')
    const api = server(0, (text: string) => `results for ${text}`)
    const options = { key: (text: string) => [cacheKey, text], cacheKey, maxEntries: 3, gcTime: 30 }
    const [r, dispose] = createRoot(
      (d) => [resource(() => q.value, api.fetch, options), d] as const,
    )
    for (const letter of 'bcdefghij') {
      await tick(2)
      q.value = letter
    }
    await tick(10)
    expect(r.data.value).toBe('results for j')
    // The one in use, the three that may be used again, and the list of the names.
    expect(stores(cacheKey).size).toBe(5)
    dispose()
    await tick(60)
    expect(stores(cacheKey).size).toBe(1)
    expect(copies(cacheKey).map((k) => k.at(-3))).toEqual(['h', 'i', 'j'])
    // A later visit shows a copy at once.
    const again = resource(() => 'i', api.fetch, options)
    expect([again.data.value, again.status.value]).toEqual(['results for i', 'refreshing'])
  })

  test('the oldest copies go over visits too, and in a storage that takes its time', async () => {
    const cacheKey = uid('found')
    const saved = new Map<string, unknown>()
    const later =
      <A extends unknown[], R>(run: (...args: A) => R) =>
      async (...args: A): Promise<R> => {
        await tick(1)
        return run(...args)
      }
    const storage: StorageDriver = {
      get: later((key: string) => saved.get(key)),
      set: later((key: string, value: unknown) => void saved.set(key, value)),
      remove: later((key: string) => void saved.delete(key)),
    }
    const api = server(1, (text: string) => `results for ${text}`)
    const visit = async (texts: string): Promise<void> => {
      const q = signal('')
      const options = { cacheKey, storage, maxEntries: 3, gcTime: 1 }
      const dispose = createRoot((d) => {
        resource(() => q.value || null, api.fetch, options)
        return d
      })
      for (const text of texts) {
        q.value = text
        await tick(12)
      }
      dispose()
      await tick(12)
      // The next page starts with what is saved.
      const all: unknown = Reflect.get(Object(Reflect.get(globalThis, STORES_KEY)), 'stores')
      if (all instanceof Map) for (const id of stores(cacheKey).keys()) all.delete(id)
    }
    await visit('abcd')
    await visit('be')
    const left = copies(cacheKey, saved.keys()).map((k) => k.at(-3))
    expect(left.sort()).toEqual(['b', 'd', 'e'])
  })

  test('a copy is for the build that saved it, or for its own `version`', async () => {
    const cacheKey = uid('news')
    /** A visit with the browser code of build `build`: what the page shows first. */
    const visit = async (build: number, options: { version?: number } = {}) => {
      Reflect.set(globalThis, BUILD_KEY, build)
      const [r, dispose] = createRoot(
        (d) => [resource(async () => 'answer', { cacheKey, gcTime: 1, ...options }), d] as const,
      )
      const first = r.data.value
      await tick(10)
      dispose()
      await tick(10)
      return first
    }
    try {
      expect([await visit(101), await visit(101), await visit(102), await visit(102)]).toEqual([
        undefined,
        'answer',
        undefined,
        'answer',
      ])
      const own = { version: 2 }
      expect([await visit(102, own), await visit(103, own)]).toEqual([undefined, 'answer'])
    } finally {
      Reflect.deleteProperty(globalThis, BUILD_KEY)
    }
  })
})

describe('resource: retries and refetching', () => {
  test('a failed fetch is tried again with its delay, and retries stop on abort', async () => {
    let tries = 0
    const r = resource(
      async () => {
        tries++
        if (tries < 3) throw new Error('flaky')
        return 'ok'
      },
      { retry: { count: 3, delay: () => 5 } },
    )
    await tick(30)
    expect([tries, r.data.value, r.error.value]).toEqual([3, 'ok', undefined])

    let stopped = 0
    const [, dispose] = createRoot(
      (d) =>
        [
          resource(
            async () => {
              stopped++
              throw new Error('down')
            },
            { retry: { count: 5, delay: () => 10 } },
          ),
          d,
        ] as const,
    )
    await tick(2)
    dispose()
    await tick(40)
    expect(stopped).toBe(1)
  })

  test('focus and reconnect refetch stale data, once while a request runs', async () => {
    const api = server(10, () => 'v')
    const r = resource(() => 1, api.fetch, { refetchOn: { focus: true, reconnect: true } })
    await tick(20)
    dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(api.calls.length).toBe(2)
    expect(r.status.value).toBe('refreshing')
    await tick(20)
    const fresh = server(1, () => 'v')
    resource(() => 1, fresh.fetch, { staleTime: 60_000, refetchOn: { reconnect: true } })
    await tick(5)
    dispatchEvent(new Event('online'))
    expect(fresh.calls.length).toBe(1)
  })

  test('interval refetches while the page is shown, and stops with its owner', async () => {
    const api = server(1, () => 'v')
    const [, dispose] = createRoot(
      (d) => [resource(() => 1, api.fetch, { refetchOn: { interval: 10 } }), d] as const,
    )
    await tick(35)
    const seen = api.calls.length
    expect(seen).toBeGreaterThanOrEqual(3)
    dispose()
    await tick(30)
    expect(api.calls.length).toBe(seen)
  })
})

describe('mutation', () => {
  const list = (items: string[]) => signal(items)

  test('optimistic, then kept when the write works; pending, data and invalidate', async () => {
    const key = uid('items')
    const items = list(['a'])
    let saved = ['a']
    const r = resource(
      () => 1,
      async () => [...saved],
      { key: [key] },
    )
    await tick(5)
    const add = mutation(
      async (item: string) => {
        await Bun.sleep(5)
        saved = [...saved, item]
        return saved.length
      },
      { optimistic: (item) => items.update((l) => [...l, item]), invalidate: [[key]] },
    )
    const done = add.run('b')
    expect([items.value, add.pending.value]).toEqual([['a', 'b'], true])
    expect(await done).toBe(2)
    expect([items.value, add.pending.value, add.data.value]).toEqual([['a', 'b'], false, 2])
    expect(r.data.value).toEqual(['a', 'b'])
  })

  test('a write that worked lets go of the pages fetched ahead of it', async () => {
    const before = Reflect.get(globalThis, NAVIGATION_KEY)
    let dropped = 0
    Reflect.set(globalThis, NAVIGATION_KEY, { drop: () => dropped++ })
    try {
      const save = mutation(async (ok: boolean) => {
        if (!ok) throw new Error('refused')
      })
      await save.run(true)
      expect(dropped).toBe(1)
      await save.run(false)
      expect(dropped).toBe(1)
    } finally {
      Reflect.set(globalThis, NAVIGATION_KEY, before)
    }
  })

  test('a failed write undoes its own change only, after another one worked', async () => {
    const items = list(['a'])
    const write = (ms: number, ok: boolean) =>
      mutation(
        async (_: string) => {
          await Bun.sleep(ms)
          if (!ok) throw new Error('refused')
        },
        { optimistic: (item) => items.update((l) => [...l, item]) },
      )
    const failing = write(20, false)
    const working = write(5, true)
    const a = failing.run('x')
    const b = working.run('y')
    expect(items.value).toEqual(['a', 'x', 'y'])
    await b
    expect(await a).toBe(undefined)
    expect(failing.error.value).toBeInstanceOf(Error)
    expect(items.value).toEqual(['a', 'y'])
  })

  test('two failing writes each undo only their own change, in either order', async () => {
    const items = list(['a'])
    const fail = (ms: number) =>
      mutation(
        async (_: string) => {
          await Bun.sleep(ms)
          throw new Error('no')
        },
        { optimistic: (item) => items.update((l) => [...l, item]) },
      )
    const first = fail(20).run('x')
    const second = fail(5).run('y')
    await second
    expect(items.value).toEqual(['a', 'x'])
    await first
    expect(items.value).toEqual(['a'])
  })

  test('data the server sent during a write is not undone when the write fails', async () => {
    const items = list(['a'])
    const save = mutation(
      async (_: string) => {
        await Bun.sleep(10)
        throw new Error('no')
      },
      { optimistic: (item) => items.update((l) => [...l, item]) },
    )
    const run = save.run('x')
    items.value = ['a', 'from server']
    await run
    expect(items.value).toEqual(['a', 'from server'])
  })

  test('an effect that runs one runs again for what it reads, not for what the mutation does', async () => {
    const text = signal('a')
    const items = list([])
    const sent: string[] = []
    const save = mutation(async (t: string) => sent.push(t), {
      optimistic: (t) => {
        items.value = [...items.value, t]
      },
    })
    const stop = createRoot((dispose) => {
      effect(() => {
        // Bounded: one that followed the mutation would never end.
        if (sent.length < 9) void save.run(text.value)
      })
      return dispose
    })
    await tick()
    text.value = 'b'
    await tick()
    expect([sent, items.value]).toEqual([
      ['a', 'b'],
      ['a', 'b'],
    ])
    stop()
  })
})
