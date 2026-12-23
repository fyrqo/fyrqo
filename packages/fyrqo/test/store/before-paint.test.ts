import '../dom/setup.ts'

import { describe, expect, spyOn, test } from 'bun:test'
import { BOOT_KEY, STORES_KEY } from '#config/keys'
import { stringify } from '#config/serial'
import { signal } from '#core'
import {
  beforePaint,
  cookie,
  json,
  local,
  media,
  ready,
  reflect,
  root,
  session,
  set,
  store,
} from '../../src/store/before-paint.ts'
import { bootValue, defineStore, useStore } from '../../src/store/index.ts'

let n = 0
const uid = (name: string) => `${name}-${n++}`

describe('fyrqo/before-paint', () => {
  test('storage reads never throw, and give null for what is missing or invalid', () => {
    localStorage.setItem('bp-a', 'x')
    sessionStorage.setItem('bp-b', '{"y":1}')
    localStorage.setItem('bp-bad', '{')
    expect(local('bp-a')).toBe('x')
    expect(local('bp-none')).toBeNull()
    expect(session('bp-b')).toBe('{"y":1}')
    expect(json('bp-b', 'session')).toEqual({ y: 1 })
    expect(json('bp-bad')).toBeNull()
    expect(json('bp-none')).toBeNull()
    // Storage blocked (a sandboxed frame, some privacy modes): reading `localStorage` itself throws.
    const own = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      get() {
        throw new DOMException('denied', 'SecurityError')
      },
      configurable: true,
    })
    try {
      expect(local('bp-a')).toBeNull()
      expect(json('bp-a')).toBeNull()
    } finally {
      if (own) Object.defineProperty(globalThis, 'localStorage', own)
    }
    expect(local('bp-a')).toBe('x')
  })

  test('store(id) reads what a persisted store saved, in its own format, and skips other versions', async () => {
    const id = uid('prefs')
    const prefs = defineStore(id, () => ({ mode: signal('system'), at: signal(new Date(0)) }), {
      persist: { version: 2, sync: false },
    })
    const s = useStore(prefs)
    s.mode.value = 'dark'
    s.at.value = new Date(5)
    await new Promise((r) => setTimeout(r, 5))
    expect(store(id, { version: 2 })).toEqual({ mode: 'dark', at: new Date(5) })
    expect(store(id)).toBeNull()
    expect(store(id, { version: 2, maxAge: -1 })).toBeNull()
    expect(store(uid('none'))).toBeNull()
    s.$dispose()
  })

  test('cookie, media and root', () => {
    // biome-ignore lint/suspicious/noDocumentCookie: the cookies `cookie()` reads, as a page would have them.
    document.cookie = 'bp-theme=dark%20blue'
    // biome-ignore lint/suspicious/noDocumentCookie: as above, with an invalid escape.
    document.cookie = 'bp-raw=%zz'
    expect(cookie('bp-theme')).toBe('dark blue')
    expect(cookie('bp-raw')).toBe('%zz')
    expect(cookie('bp-none')).toBeNull()
    expect(typeof media('(prefers-color-scheme: dark)')).toBe('boolean')
    expect(root()).toBe(document.documentElement)
  })

  test('ready runs at once on a parsed document, else when parsing ends', () => {
    let ran = 0
    ready(() => ran++)
    expect(ran).toBe(1)
    let state = 'loading'
    Object.defineProperty(document, 'readyState', { get: () => state, configurable: true })
    try {
      ready(() => ran++)
      expect(ran).toBe(1)
      state = 'interactive'
      document.dispatchEvent(new Event('readystatechange'))
      document.dispatchEvent(new Event('readystatechange'))
      expect(ran).toBe(2)
    } finally {
      Reflect.deleteProperty(document, 'readyState')
    }
  })

  test('set hands values to bootValue', () => {
    Reflect.deleteProperty(globalThis, BOOT_KEY)
    expect(bootValue('mode')).toBeUndefined()
    set('mode', 'dark')
    set('sidebar', { open: true })
    expect(bootValue('mode')).toBe('dark')
    expect(bootValue('sidebar')).toEqual({ open: true })
  })

  test('an exception skips only that script, and development shows it', () => {
    const dev = process.env.DEV
    process.env.DEV = 'true'
    const error = spyOn(console, 'error').mockImplementation(() => {})
    try {
      let after = false
      beforePaint(() => {
        throw new Error('boom')
      })()
      beforePaint(() => {
        after = true
      })()
      expect(after).toBe(true)
      expect(String(error.mock.calls[0]?.[1])).toContain('boom')
    } finally {
      error.mockRestore()
      if (dev === undefined) delete process.env.DEV
      else process.env.DEV = dev
    }
  })
})

describe('persist.reflect', () => {
  test('reflect: attributes, omitted values, booleans and CSS properties', () => {
    const el = document.createElement('div')
    reflect(el, 'data-mode', 'dark')
    expect(el.getAttribute('data-mode')).toBe('dark')
    reflect(el, { attribute: 'data-mode', omit: ['system'] }, 'system')
    expect(el.hasAttribute('data-mode')).toBe(false)
    reflect(el, 'data-open', true)
    expect(el.getAttribute('data-open')).toBe('')
    reflect(el, 'data-open', false)
    expect(el.hasAttribute('data-open')).toBe(false)
    reflect(el, { property: '--width' }, 240)
    expect(el.style.getPropertyValue('--width')).toBe('240')
    reflect(el, { property: '--width' }, undefined)
    expect(el.style.getPropertyValue('--width')).toBe('')
  })

  test('the store keeps <html> in step with its reflected fields', () => {
    const html = document.documentElement
    const s = useStore(
      defineStore(uid('reflected'), () => ({ mode: signal('system'), width: signal(200) }), {
        persist: {
          sync: false,
          reflect: {
            mode: { attribute: 'data-mode', omit: ['system'] },
            width: { property: '--w' },
          },
        },
      }),
    )
    expect(html.hasAttribute('data-mode')).toBe(false)
    expect(html.style.getPropertyValue('--w')).toBe('200')
    s.mode.value = 'dark'
    expect(html.getAttribute('data-mode')).toBe('dark')
    s.$dispose()
    html.removeAttribute('data-mode')
    html.style.removeProperty('--w')
  })
})

describe('persist.source', () => {
  /** A page whose server state has `data` for `id`, and a saved copy with `saved`. */
  function page(id: string, data: Record<string, unknown> | null, saved: Record<string, unknown>) {
    localStorage.setItem(
      `fyrqo:${id}`,
      JSON.stringify({ v: 1, f: 1, w: Date.now(), d: JSON.parse(stringify(saved)) }),
    )
    const el = document.createElement('script')
    el.id = 'fyrqo-state'
    el.type = 'application/json'
    el.textContent = data ? stringify({ [id]: data }) : '[{}]'
    document.body.append(el)
    Reflect.deleteProperty(globalThis, STORES_KEY)
    return () => el.remove()
  }
  const cart = (
    id: string,
    source?: 'storage' | 'server' | ((a: unknown, b: unknown) => Record<string, unknown>),
  ) =>
    defineStore(id, () => ({ items: signal<string[]>([]) }), {
      persist: { sync: false, ...(source ? { source } : {}) },
    })
  const saved = (id: string) => store(id)

  test("'storage' (the default): the saved copy over the server's, and development says what changes", async () => {
    const dev = process.env.DEV
    process.env.DEV = 'true'
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const id = uid('prefs-src')
    const done = page(id, { items: ['server'] }, { items: ['saved'] })
    try {
      expect(useStore(cart(id)).items.value).toEqual(['saved'])
      expect(String(warn.mock.calls[0]?.[0])).toContain(
        `store '${id}': the saved copy changes items`,
      )
    } finally {
      done()
      warn.mockRestore()
      if (dev === undefined) delete process.env.DEV
      else process.env.DEV = dev
    }
  })

  test("'server': the server's snapshot, which replaces the saved copy; without one, the saved copy", async () => {
    const id = uid('cart-src')
    let done = page(id, { items: ['server'] }, { items: ['stale'] })
    const s = useStore(cart(id, 'server'))
    expect(s.items.value).toEqual(['server'])
    await new Promise((r) => setTimeout(r, 5))
    expect(saved(id)).toEqual({ items: ['server'] })
    s.$dispose()
    done()
    done = page(id, null, { items: ['offline'] })
    expect(useStore(cart(id, 'server')).items.value).toEqual(['offline'])
    done()
    // The first visit: there is no copy yet, and a prerendered page may be next.
    const first = uid('cart-first')
    done = page(first, { items: ['server'] }, {})
    localStorage.removeItem(`fyrqo:${first}`)
    useStore(cart(first, 'server'))
    await new Promise((r) => setTimeout(r, 5))
    expect(saved(first)).toEqual({ items: ['server'] })
    done()
  })

  test('a function decides from both, and what it chose is saved', async () => {
    const id = uid('notes-src')
    const done = page(id, { items: ['a'] }, { items: ['b'] })
    const s = useStore(
      cart(id, (server, local) => ({
        items: [...(Object(server).items ?? []), ...(Object(local).items ?? [])],
      })),
    )
    expect(s.items.value).toEqual(['a', 'b'])
    await new Promise((r) => setTimeout(r, 5))
    expect(saved(id)).toEqual({ items: ['a', 'b'] })
    done()
  })
})
