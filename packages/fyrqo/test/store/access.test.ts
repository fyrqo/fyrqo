import '../dom/setup.ts'

import { describe, expect, test } from 'bun:test'
import { URL_KEY } from '#config/keys'
import { stringify } from '#config/serial'
import { createRoot, runInScope, signal } from '#core'
import {
  defineStore,
  memoryStorage,
  provideStore,
  readonly,
  useStore,
} from '../../src/store/index.ts'

let n = 0
const uid = (name: string) => `${name}-${n++}`

/** Runs `fn` with development checks on (`import.meta.env.DEV` is `process.env.DEV` under `bun test`). */
function inDev<T>(fn: () => T): T {
  const dev = process.env.DEV
  process.env.DEV = 'true'
  try {
    return fn()
  } finally {
    if (dev === undefined) delete process.env.DEV
    else process.env.DEV = dev
  }
}

const cart = (id: string, options = {}) =>
  defineStore(
    id,
    () => {
      const items = signal<string[]>([])
      return {
        items: readonly(items),
        add: (item: string) => {
          items.value = [...items.value, item]
        },
      }
    },
    { writable: false, ...options },
  )

describe('read-only stores', () => {
  test('readonly(signal) is the same signal; writable: false leaves only the store functions to change it', () => {
    const items = signal([1])
    expect(readonly(items)).toBe(items)
    const store = useStore(cart(uid('cart')))
    store.add('a')
    expect(store.items.value).toEqual(['a'])
    // @ts-expect-error: a read-only field
    store.items.value = []
    // @ts-expect-error: writable: false
    store.$patch({})
    // @ts-expect-error: writable: false
    store.$reset()
    // @ts-expect-error: writable: false
    store.$revert()
    expect(store.$dirty.value).toBe(false)
  })

  test('a saved copy still applies to a read-only store', () => {
    const storage = memoryStorage()
    const id = uid('readonly-saved')
    storage.set(`fyrqo:${id}`, {
      v: 1,
      f: 1,
      w: Date.now(),
      d: JSON.parse(stringify({ items: ['saved'] })),
    })
    const store = useStore(
      defineStore(id, () => ({ items: signal<string[]>([]) }), {
        writable: false,
        persist: { storage, sync: false },
      }),
    )
    expect(store.items.value).toEqual(['saved'])
  })
})

describe('route-scoped stores', () => {
  const at = (path: string) => history.replaceState(null, '', path)
  const leaveTo = (path: string) =>
    document.dispatchEvent(
      new CustomEvent('fyrqo:navigate-end', { detail: { to: new URL(path, location.href) } }),
    )

  test('in development, using one off its routes is an error that names it and the path', () => {
    const def = defineStore(uid('checkout'), () => ({ step: signal(1) }), {
      routes: ['/checkout', '/checkout/*'],
    })
    at('/shop')
    expect(() => inDev(() => useStore(def))).toThrow(
      `[fyrqo] useStore('${def.id}') on /shop: this store lives on /checkout, /checkout/* only`,
    )
    at('/checkout/pay')
    expect(inDev(() => useStore(def)).step.value).toBe(1)
  })

  test('the server checks the request path in development too', () => {
    const def = defineStore(uid('server-checkout'), () => ({ step: signal(1) }), {
      routes: ['/checkout/*'],
    })
    const scope = {
      data: new Map<unknown, unknown>([[URL_KEY, new URL('https://example.com/blog')]]),
    }
    expect(() => inDev(() => runInScope(scope, () => useStore(def)))).toThrow('on /blog')
  })

  test('also for an `app` store, which a page off its routes does not make', () => {
    let made = 0
    const setup = () => ({ step: signal(++made) })
    const def = defineStore(uid('app-checkout'), setup, {
      scope: 'app',
      handoff: false,
      routes: ['/checkout/*'],
    })
    const on = (path: string) => {
      const url = new URL(path, 'https://example.com')
      const scope = { data: new Map<unknown, unknown>([[URL_KEY, url]]) }
      return inDev(() => runInScope(scope, () => useStore(def)))
    }
    expect(() => on('/blog')).toThrow('on /blog')
    expect(made).toBe(0)
    expect(on('/checkout/pay').step.value).toBe(1)
    useStore(def).$dispose()
  })

  test('leaving its routes ends the instance and clears its saved copy; coming back starts clean', async () => {
    const storage = memoryStorage()
    const def = defineStore(uid('wizard'), () => ({ step: signal(1) }), {
      routes: ['/checkout/*'],
      persist: { storage, sync: false },
    })
    at('/checkout/address')
    const first = useStore(def)
    first.step.value = 2
    await new Promise((r) => setTimeout(r, 5))
    expect(await storage.get(`fyrqo:${def.id}`)).toBeDefined()
    leaveTo('/checkout/pay')
    expect(useStore(def)).toBe(first)
    leaveTo('/thanks')
    await new Promise((r) => setTimeout(r, 5))
    expect(await storage.get(`fyrqo:${def.id}`)).toBeUndefined()
    at('/checkout/address')
    const again = useStore(def)
    expect(again).not.toBe(first)
    expect(again.step.value).toBe(1)
  })
})

describe('provideStore', () => {
  const panel = (id: string) => defineStore(id, () => ({ open: signal(false) }))

  test('the components below get their own instance; the nearest provider wins; outside, the global one', () => {
    const def = panel(uid('panel'))
    const global = useStore(def)
    createRoot((dispose) => {
      const [outer, inner, after] = provideStore(def, () => {
        const outer = useStore(def)
        const inner = provideStore(def, () => useStore(def))
        return [outer, inner, useStore(def)]
      })
      expect(outer).not.toBe(global)
      expect(inner).not.toBe(outer)
      expect(after).toBe(outer)
      if (!outer) throw new Error('no instance')
      outer.open.value = true
      expect(global.open.value).toBe(false)
      dispose()
      // Ended with its provider.
      outer.$patch({ open: false })
      expect(outer.open.value).toBe(true)
    })
    expect(useStore(def)).toBe(global)
  })

  test('with a key, the provided instance is that keyed instance', () => {
    const def = panel(uid('keyed-panel'))
    const keyed = useStore(def, { key: 'left' })
    createRoot(() => {
      expect(provideStore(def, () => useStore(def), { key: 'left' })).toBe(keyed)
    })
  })
})
