import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { PRERENDER_HEADER } from '#config/defaults'
import { deserialize } from '#config/serial'
import { signal } from '#core'
import type { PageModule, RouteDef } from '#router'
import { createHandler, type HookContext } from '../../src/server/handler.ts'
import { island, SSRNode } from '../../src/server/runtime.ts'
import { defineStore, memoryStorage, reactive, useStore } from '../../src/store/index.ts'

const KEY = 'k'.repeat(32)
let n = 0
const uid = (name: string) => `${name}-${n++}`
const manifest = { islands: { 'src/view.tsx': '/_fyrqo/view.js' }, loader: '' }
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

const counter = (id: string, options = {}) =>
  defineStore(id, () => ({ n: signal(0), secret: signal('') }), options)

/**
 * A page that is an island (state goes to the browser only with one), rendering what `render` gives: what the
 * compiler produces for a page component that uses a store.
 */
const view = (render: () => string): PageModule['default'] =>
  island('src/view.tsx', 'View', () => new SSRNode(render())) as PageModule['default']

/** A page that renders `n` of the store, after an `await` as an async loader would. */
const page = (def: ReturnType<typeof counter>, id = '/page'): RouteDef => ({
  id,
  pattern: id,
  layouts: [],
  page: {
    loader: async () => {
      await wait(1)
      useStore(def).n.value += 10
      return {}
    },
    default: view(() => `n=${useStore(def).n.value}`),
  },
})

/** The state a page hands to the browser. */
const handed = (html: string): Record<string, unknown> => {
  const json = /<script type="application\/json" id="fyrqo-state">(.*?)<\/script>/.exec(html)?.[1]
  const data: unknown = json ? deserialize(JSON.parse(json)) : {}
  return data && typeof data === 'object' ? { ...data } : {}
}

const app = (
  routes: RouteDef[],
  handle?: (ctx: HookContext) => void | Promise<void>,
  session = false,
) =>
  createHandler({
    manifest,
    routes,
    ...(handle
      ? {
          hooks: {
            handle: async ({ ctx, resolve }) => {
              await handle(ctx)
              return resolve(ctx)
            },
          },
        }
      : {}),
    ...(session
      ? {
          options: {
            session: { cookie: 'sid', secretEnv: 'FYRQO_TEST_STORE_SESSION' },
            builtins: [],
            trustedOrigins: [],
            dev: false,
          },
        }
      : {}),
  })

const get = (handler: ReturnType<typeof createHandler>, path: string, init?: RequestInit) =>
  handler(new Request(`http://localhost${path}`, init))

describe('request scope', () => {
  test('a hook, a loader, the page and the state handed to the browser share one instance', async () => {
    const def = counter(uid('shared'))
    const handler = app([page(def)], async (ctx) => {
      await wait(1)
      useStore(def).n.value = Number(ctx.request.headers.get('x-n'))
    })
    const html = await (await get(handler, '/page', { headers: { 'x-n': '1' } })).text()
    expect(html).toContain('n=11')
    expect(handed(html)[def.id]).toEqual({ n: 11, secret: '' })
  })

  test('client navigation wakes islands after the store state without waiting for the router', async () => {
    const def = counter(uid('router'))
    const handler = createHandler({
      routes: [page(def)],
      manifest: { ...manifest, router: '/router.js', loader: 'L' },
      options: { navigation: 'client' },
    })
    const html = await (await get(handler, '/page')).text()
    expect(handed(html)[def.id]).toEqual({ n: 10, secret: '' })
    expect(html).toContain('<script type="module" src="/router.js"></script>')
    expect(html).toContain('</script><script type="module" async>L</script></body>')
  })

  test('each request starts its `reactive` state from the constant it is made with', async () => {
    const CART = { rows: [{ name: 'pen', tags: ['new'] }], owner: { name: '' } }
    const def = defineStore(uid('constant'), () => ({ cart: reactive(CART) }))
    const change = (cart: typeof CART): void => {
      cart.rows.push({ name: `row ${cart.rows.length}`, tags: [] })
      cart.rows[0]?.tags.push('seen')
      cart.owner.name += 'Ada'
    }
    const route: RouteDef = {
      id: '/cart',
      pattern: '/cart',
      layouts: [],
      page: {
        loader: () => change(useStore(def).cart),
        default: view(() => {
          // A component's own state, made from the same constant.
          const mine = reactive(CART)
          change(mine)
          return JSON.stringify([useStore(def).cart, mine])
        }),
      },
    }
    const handler = app([route])
    const cart = structuredClone(CART)
    change(cart)
    for (let request = 0; request < 2; request++) {
      const html = await (await get(handler, '/cart')).text()
      expect(html).toContain(JSON.stringify([cart, cart]))
      expect(handed(html)[def.id]).toEqual({ cart })
    }
    expect(CART).toEqual({ rows: [{ name: 'pen', tags: ['new'] }], owner: { name: '' } })
  })

  test('concurrent requests never see each other’s instance', async () => {
    const def = counter(uid('isolated'))
    const handler = app([page(def)], async (ctx) => {
      const own = Number(ctx.request.headers.get('x-n'))
      useStore(def).n.value = own
      await wait(own % 3)
    })
    const texts = await Promise.all(
      [1, 2, 3, 4, 5, 6].map(async (i) =>
        (await get(handler, '/page', { headers: { 'x-n': String(i) } })).text(),
      ),
    )
    expect(texts.map((html) => /n=(\d+)/.exec(html)?.[1])).toEqual([
      '11',
      '12',
      '13',
      '14',
      '15',
      '16',
    ])
  })

  test('an endpoint gets the instance its hook used', async () => {
    const def = counter(uid('endpoint'))
    const handler = app(
      [
        {
          id: '/api',
          pattern: '/api',
          layouts: [],
          endpoint: {
            GET: async () => {
              await wait(1)
              return Response.json(useStore(def).n.value)
            },
          },
        },
      ],
      () => {
        useStore(def).n.value = 7
      },
    )
    expect(await (await get(handler, '/api')).json()).toBe(7)
  })

  test('a store only the hooks used is not handed to the browser; handoff picks what may go', async () => {
    const hooks = counter(uid('hooks-only'))
    const picked = counter(uid('picked'), { handoff: ['n'] })
    const none = counter(uid('none'), { handoff: false })
    const handler = app(
      [
        {
          id: '/p',
          pattern: '/p',
          layouts: [],
          page: {
            default: view(() => {
              useStore(picked).secret.value = 'token'
              useStore(none).n.value = 1
              return 'ok'
            }),
          },
        },
      ],
      () => {
        useStore(hooks).n.value = 1
      },
    )
    const state = handed(await (await get(handler, '/p')).text())
    expect(state).toEqual({ [picked.id]: { n: 0 } })
  })

  test('a page made for every visitor says so with the state of its stores', async () => {
    const def = counter(uid('everybody'))
    const kept: RouteDef = { ...page(def, '/kept') }
    if (kept.page) kept.page.revalidate = 60
    const handler = app([page(def), kept])
    const start = '<script type="application/json" id="fyrqo-state"'
    for (const [path, header, tag] of [
      ['/page', '', `${start}>`],
      ['/page', '1', `${start} data-everybody>`],
      ['/kept', '', `${start} data-everybody>`],
    ] as const) {
      const res = await get(handler, path, { headers: header ? { [PRERENDER_HEADER]: '1' } : {} })
      expect(await res.text()).toContain(tag)
    }
  })

  test('scope browser: the server renders the defaults and hands nothing over', async () => {
    const def = counter(uid('browser-only'), { scope: 'browser' })
    const handler = app([page(def)], () => {
      useStore(def).n.value = 5
    })
    const html = await (await get(handler, '/page')).text()
    expect(html).toContain('n=0')
    expect(handed(html)).toEqual({})
  })
})

describe('app scope', () => {
  const dev = process.env.DEV
  afterEach(() => {
    if (dev === undefined) delete process.env.DEV
    else process.env.DEV = dev
  })

  test('one instance for every request; in rendering, nothing goes to the browser and development warns', async () => {
    process.env.DEV = 'true'
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const def = counter(uid('flags'), { scope: 'app' })
    const handler = app([
      {
        id: '/hit',
        pattern: '/hit',
        layouts: [],
        page: { default: view(() => `n=${++useStore(def).n.value}`) },
      },
    ])
    expect(await (await get(handler, '/hit')).text()).toContain('n=1')
    const html = await (await get(handler, '/hit')).text()
    expect(html).toContain('n=2')
    expect(handed(html)).toEqual({})
    expect(warn.mock.calls.filter(([m]) => String(m).includes(def.id))).toHaveLength(1)
    warn.mockRestore()
    useStore(def).$dispose()
  })

  test('with handoff, only those fields go', async () => {
    const def = counter(uid('public'), { scope: 'app', handoff: ['n'] })
    useStore(def).secret.value = 'shared secret'
    const handler = app([page(def)])
    expect(handed(await (await get(handler, '/page')).text())[def.id]).toEqual({ n: 10 })
    useStore(def).$dispose()
  })

  test('$queue runs read-modify-write steps one at a time; a step that throws lets the next run', async () => {
    const def = counter(uid('queue'), { scope: 'app' })
    const store = useStore(def)
    const step = () =>
      store.$queue(async () => {
        const read = store.n.value
        await wait(1)
        store.n.value = read + 1
        return store.n.value
      })
    const failing = store.$queue(async () => {
      throw new Error('step failed')
    })
    const results = await Promise.allSettled([step(), failing, step(), step()])
    expect(results.map((r) => (r.status === 'fulfilled' ? r.value : 'failed'))).toEqual([
      1,
      'failed',
      2,
      3,
    ])
    store.$dispose()
  })

  test('saved with a server driver; a restart (a new instance) starts from the saved copy, else from setup', async () => {
    const storage = memoryStorage()
    const saved = counter(uid('saved'), { scope: 'app', persist: { storage } })
    const first = useStore(saved)
    first.n.value = 4
    await wait(5)
    first.$dispose()
    const again = useStore(saved)
    await again.$ready
    expect(again).not.toBe(first)
    expect(again.n.value).toBe(4)
    again.$dispose()

    const plain = counter(uid('plain'), { scope: 'app' })
    useStore(plain).n.value = 4
    useStore(plain).$dispose()
    expect(useStore(plain).n.value).toBe(0)
  })
})

describe('session scope', () => {
  const wizard = counter(uid('wizard'), { scope: 'session' })
  const routes: RouteDef[] = [
    {
      id: '/step',
      pattern: '/step',
      layouts: [],
      endpoint: {
        POST: () => {
          useStore(wizard).n.value += 1
          return Response.redirect('http://localhost/show', 303)
        },
      },
    },
    {
      id: '/show',
      pattern: '/show',
      layouts: [],
      page: { default: view(() => `n=${useStore(wizard).n.value}`) },
    },
  ]
  const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? ''

  test('changed in an action that redirects: saved, and the next request of that session starts from it', async () => {
    process.env.FYRQO_TEST_STORE_SESSION = KEY
    try {
      const handler = app(routes, undefined, true)
      const first = await get(handler, '/step', {
        method: 'POST',
        headers: { origin: 'http://localhost' },
      })
      expect(first.status).toBe(303)
      const cookie = cookieOf(first)
      expect(cookie).toStartWith('sid=')
      const second = await get(handler, '/step', {
        method: 'POST',
        headers: { origin: 'http://localhost', cookie },
      })
      const html = await (
        await get(handler, '/show', { headers: { cookie: cookieOf(second) || cookie } })
      ).text()
      expect(html).toContain('n=2')
      expect(handed(html)[wizard.id]).toEqual({ n: 2, secret: '' })
      // Another visitor, or the same one once the session expired: the defaults.
      expect(await (await get(handler, '/show')).text()).toContain('n=0')
      expect(
        await (await get(handler, '/show', { headers: { cookie: 'sid=expired' } })).text(),
      ).toContain('n=0')
    } finally {
      delete process.env.FYRQO_TEST_STORE_SESSION
    }
  })

  test('an unchanged store writes nothing, so a visitor without a session gets no cookie', async () => {
    process.env.FYRQO_TEST_STORE_SESSION = KEY
    try {
      const res = await get(app(routes, undefined, true), '/show')
      expect(res.headers.get('set-cookie')).toBeNull()
    } finally {
      delete process.env.FYRQO_TEST_STORE_SESSION
    }
  })

  test('an async schema: `$ready` waits for the session copy, and only a change is saved', async () => {
    process.env.FYRQO_TEST_STORE_SESSION = KEY
    try {
      const form = defineStore(uid('form'), () => ({ name: signal(''), city: signal('') }), {
        scope: 'session',
        schema: {
          '~standard': {
            version: 1,
            vendor: 'test',
            validate: async (value) => {
              await wait(5)
              return { value: Object(value) }
            },
          },
        },
      })
      const answer = async (change: { name?: string; city?: string }) => {
        const store = useStore(form)
        await store.$ready
        store.$patch(change)
        return Response.json(store.$snapshot())
      }
      const handler = app(
        [
          {
            id: '/form',
            pattern: '/form',
            layouts: [],
            endpoint: {
              GET: () => answer({}),
              PUT: () => answer({ name: 'Ada' }),
              PATCH: () => answer({ city: 'Paris' }),
            },
          },
        ],
        undefined,
        true,
      )
      const ask = (method: string, cookie = '') =>
        get(handler, '/form', { method, headers: { origin: 'http://localhost', cookie } })
      const first = await ask('PUT')
      const second = await ask('PATCH', cookieOf(first))
      expect(await second.json()).toEqual({ name: 'Ada', city: 'Paris' })
      const third = await ask('GET', cookieOf(second))
      expect(await third.json()).toEqual({ name: 'Ada', city: 'Paris' })
      // Only read: nothing to save, so no cookie.
      expect(third.headers.get('set-cookie')).toBeNull()
    } finally {
      delete process.env.FYRQO_TEST_STORE_SESSION
    }
  })

  test('without sessions it lives for the request, and development says so', async () => {
    const dev = process.env.DEV
    process.env.DEV = 'true'
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const handler = app(routes)
      await get(handler, '/step', { method: 'POST', headers: { origin: 'http://localhost' } })
      expect(await (await get(handler, '/show')).text()).toContain('n=0')
      expect(warn.mock.calls.some(([m]) => String(m).includes("scope: 'session'"))).toBe(true)
    } finally {
      warn.mockRestore()
      if (dev === undefined) delete process.env.DEV
      else process.env.DEV = dev
    }
  })
})
