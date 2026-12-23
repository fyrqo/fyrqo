import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { currentScope } from '#core'
import type { LayoutModule, PageModule, RequestContext, RouteDef } from '#router'
import { CACHE_TTL_MAX } from '../../src/config/defaults.ts'
import { URL_KEY } from '../../src/config/keys.ts'
import { route } from '../../src/openapi/route.ts'
import type { CacheEntry, CacheStore } from '../../src/server/cache.ts'
import { createHandler, type Hooks } from '../../src/server/handler.ts'
import { error, redirect, revalidatePath } from '../../src/server/index.ts'
import { definePlugin, type Plugin, pluginHost } from '../../src/server/plugins.ts'
import { SSRNode } from '../../src/server/runtime.ts'

/** Whom a cached copy is for: what goes out, what its render sees, and which build it belongs to. */

type Options = NonNullable<Parameters<typeof createHandler>[0]['options']>
const PUBLIC = 'public, max-age=0, s-maxage=60, stale-while-revalidate=86400'
const PRIVATE = 'private, no-cache'
const state = (r: Response) => r.headers.get('x-fyrqo-cache')
const text = async (r: Response): Promise<string> =>
  (await r.text()).match(/<p>(.*?)<\/p>/)?.[1] ?? ''
const page = (over: Partial<PageModule>): PageModule => ({
  revalidate: 60,
  default: (p) => new SSRNode(`<p>${String(p.data)}</p>`) as never,
  ...over,
})
const layout = (over: Partial<LayoutModule>): LayoutModule => ({
  default: (p) => p.children as never,
  ...over,
})

/** An app of one page at `/x`, or one endpoint. */
function app(
  leaf: Pick<RouteDef, 'page' | 'endpoint'>,
  more: {
    layouts?: LayoutModule[]
    hooks?: Hooks
    plugins?: Plugin[]
    options?: Options
    manifest?: { cacheId?: string }
  } = {},
) {
  const routes: RouteDef[] = [{ id: '/x', pattern: '/x', layouts: more.layouts ?? [], ...leaf }]
  return createHandler({
    manifest: { islands: {}, loader: '', ...more.manifest },
    routes,
    plugins: pluginHost(more.plugins, routes),
    ...(more.hooks ? { hooks: more.hooks } : {}),
    ...(more.options ? { options: more.options } : {}),
  })
}
const ask = (
  h: ReturnType<typeof app>,
  headers: Record<string, string> = {},
  platform?: unknown,
): Promise<Response> =>
  h(new Request('http://localhost/x', { headers: { accept: 'text/html', ...headers } }), platform)

const member = (ctx: { request: Request }): boolean => ctx.request.headers.get('x-member') === 'yes'
const MEMBER = { 'x-member': 'yes' }

describe('a route some requests are refused at', () => {
  const news = () => ({ page: page({ loader: () => 'members' }) })
  const data = () => ({ endpoint: { revalidate: 60, GET: () => Response.json('members') } })
  const refuse = (ctx: { request: Request }) =>
    member(ctx) ? undefined : new Response('no', { status: 403 })
  const gate = definePlugin({ name: 'gate', before: refuse })

  const covered: [string, () => ReturnType<typeof app>][] = [
    ['a guard of its own', () => app({ page: page({ guard: member }) })],
    ['a guard of its layout', () => app(news(), { layouts: [layout({ guard: member })] })],
    ['a guard of an endpoint', () => app({ endpoint: { ...data().endpoint, guard: member } })],
    ['a `before` of its own', () => app({ page: page({ before: [refuse] }) })],
    ['a `before` of its layout', () => app(data(), { layouts: [layout({ before: [refuse] })] })],
    ["the app's `before`", () => app(news(), { hooks: { before: [refuse] } })],
    ["a plugin's `before`", () => app(data(), { plugins: [gate] })],
  ]
  for (const [how, make] of covered)
    test(`${how}: only the server keeps the copy, and it asks every visitor`, async () => {
      const h = make()
      const first = await ask(h, MEMBER)
      expect([first.status, state(first)]).toEqual([200, 'MISS'])
      expect(first.headers.get('cache-control')).toBe(PRIVATE)
      const again = await ask(h, MEMBER)
      expect([state(again), again.headers.get('cache-control')]).toEqual(['HIT', PRIVATE])
      expect((await ask(h)).status).toBe(403)
    })

  test('an operation with `security`, its own or the app’s', async () => {
    const GET = () => Response.json('members')
    const api = { security: { bearer: { type: 'http', scheme: 'bearer' } } } as const
    const signedIn = { authorization: 'Bearer t0ken' }
    const own = app(
      {
        endpoint: {
          revalidate: 60,
          GET: route({ security: ['bearer'] }, GET),
        },
      },
      { options: { api: { ...api, securityCheck: 'enforce' } } },
    )
    expect((await ask(own, signedIn)).headers.get('cache-control')).toBe(PRIVATE)
    expect((await ask(own)).status).toBe(401)
    // Without `enforce` the app checks alone: the credential is needed all the same.
    const byApp = app(data(), { options: { api: { ...api, defaultSecurity: ['bearer'] } } })
    expect((await ask(byApp, signedIn)).headers.get('cache-control')).toBe(PRIVATE)
  })

  test('its own `cache` says otherwise, and a route nobody is refused at stays public', async () => {
    const own = app({ page: page({ guard: member, cache: 'public, max-age=30' }) })
    expect((await ask(own, MEMBER)).headers.get('cache-control')).toBe('public, max-age=30')
    expect((await ask(app(news()))).headers.get('cache-control')).toBe(PUBLIC)
    // `null` turns a plugin's hooks off for the route.
    const off = app(
      { page: Object.assign(page({}), { rules: { gate: null } }) },
      { plugins: [gate] },
    )
    const res = await ask(off)
    expect([res.status, res.headers.get('cache-control')]).toEqual([200, PUBLIC])
    // A plugin that only adds values or changes answers refuses nobody.
    const adds = definePlugin({ name: 'adds', derive: () => ({ adds: 1 }), after: () => undefined })
    const with1 = await ask(app(news(), { plugins: [adds] }))
    expect(with1.headers.get('cache-control')).toBe(PUBLIC)
  })

  test('a shared cache in front of the app gives a guest nothing a member was given', async () => {
    for (const leaf of [news(), data()]) {
      const h = app(leaf, { layouts: [layout({ guard: member })] })
      const kept = new Map<string, Response>()
      /** What a cache for everybody may do with an answer (RFC 9111 §3 and §4). */
      const through = async (headers: Record<string, string>): Promise<Response> => {
        const copy = kept.get('/x')
        if (copy) return copy.clone()
        const res = await ask(h, headers)
        const says = res.headers.get('cache-control') ?? ''
        const may = !/private|no-store|no-cache/.test(says) && /s-maxage=[1-9]/.test(says)
        if (may) kept.set('/x', res.clone())
        return res
      }
      expect((await through({})).status).toBe(403)
      expect(await (await through(MEMBER)).text()).toContain('members')
      const guest = await through({})
      expect(guest.status).toBe(403)
      expect(await guest.text()).not.toContain('members')
    }
  })
})

describe('what an endpoint says through `ctx`', () => {
  type Endpoint = NonNullable<RouteDef['endpoint']>
  type Says = (ctx: RequestContext) => void
  const counting = (says: Says, over: Partial<Endpoint> = {}, hooks?: Hooks) => {
    let n = 0
    const GET: Endpoint['GET'] = (ctx) => {
      says(ctx)
      return Response.json(++n)
    }
    return app({ endpoint: { ...over, GET } }, hooks ? { hooks } : {})
  }
  const isPrivate: Says = (ctx) => ctx.setHeader('cache-control', 'private')

  test('a cookie or `private`: the answer is one visitor’s, whatever the `cache` of the route', async () => {
    const cookie: Says = (ctx) => ctx.cookies.set('id', 'ada')
    for (const cache of [undefined, 'public, max-age=30'])
      for (const says of [cookie, isPrivate]) {
        const h = counting(says, { revalidate: 60, ...(cache ? { cache } : {}) })
        const answers = [await ask(h), await ask(h)]
        expect(answers.map(state)).toEqual([null, null])
        for (const res of answers)
          if (says === isPrivate) expect(res.headers.get('cache-control')).toBe('private')
          else expect(res.headers.get('set-cookie')).toContain('id=ada')
        const [first, second] = await Promise.all(answers.map((r) => r.json()))
        expect(second).toBeGreaterThan(first)
      }
  })

  test('another header stays with the copy', async () => {
    const h = counting((ctx) => ctx.setHeader('x-edition', '7'), { revalidate: 60 })
    for (const said of ['MISS', 'HIT']) {
      const res = await ask(h)
      expect([state(res), res.headers.get('x-edition'), await res.json()]).toEqual([said, '7', 1])
    }
  })

  test('without `revalidate` too, the handler or a hook wins over the `cache` of the route', async () => {
    const cache = 'public, max-age=30'
    const handler = counting(isPrivate, { cache })
    expect((await ask(handler)).headers.get('cache-control')).toBe('private')
    const hooks: Hooks = {
      handle: ({ ctx, resolve }) => {
        if (member(ctx)) ctx.setHeader('cache-control', 'private, no-store')
        return resolve(ctx)
      },
    }
    for (const revalidate of [undefined, 60]) {
      const h = counting(() => {}, { cache, ...(revalidate ? { revalidate } : {}) }, hooks)
      expect((await ask(h, MEMBER)).headers.get('cache-control')).toBe('private, no-store')
      expect((await ask(h)).headers.get('cache-control')).toBe(cache)
    }
  })
})

describe('the render everybody gets', () => {
  /** What a Worker hands the app: bindings, its context (with the caller's `props`) and the visitor's `cf`. */
  function worker() {
    const tasks: unknown[] = []
    const ctx = {
      own: tasks,
      waitUntil(this: { own: unknown[] }, task: unknown) {
        this.own.push(task)
      },
      passThroughOnException() {},
      props: { user: 'ada' },
    }
    const KV = { put: async (key: string) => `kept ${key}` }
    return {
      platform: { env: { KV }, ctx, cf: { country: 'IN' }, clientAddress: '9.9.9.9' },
      tasks,
    }
  }
  type Host = ReturnType<typeof worker>['platform']

  for (const dev of [false, true]) {
    const where = dev ? 'in dev' : 'in production'

    test(`has the host's platform and nothing of the visitor, ${where}`, async () => {
      const seen: unknown[] = []
      const loader: PageModule['loader'] = (ctx) => {
        const host = ctx.platform as unknown as Host
        host.ctx.waitUntil(host.env.KV.put('seen'))
        seen.push(
          Object.keys(host).sort(),
          Object.keys(host.ctx).sort(),
          ctx.request.headers.get('cookie'),
          ctx.cookies.get('id'),
          ctx.locals,
        )
        return 'posts'
      }
      const hooks: Hooks = {
        handle: ({ ctx, resolve }) => {
          Object.assign(ctx.locals, { user: 'ada' })
          return resolve(ctx)
        },
      }
      const page1 = app({ page: page({ loader }) }, { hooks, options: { dev } })
      const api = app(
        { endpoint: { revalidate: 60, GET: (ctx) => Response.json(loader?.(ctx as never)) } },
        { hooks, options: { dev } },
      )
      for (const h of [page1, api]) {
        const { platform, tasks } = worker()
        const res = await ask(h, { cookie: 'id=1' }, platform)
        expect([res.status, state(res)]).toEqual([200, dev ? null : 'MISS'])
        expect(await res.text()).toContain('posts')
        expect(await Promise.all(tasks)).toContain('kept seen')
        expect(seen.splice(0)).toEqual([
          ['ctx', 'env'],
          ['passThroughOnException', 'waitUntil'],
          null,
          undefined,
          {},
        ])
      }
    })

    test(`has what the plugins derive, made without the visitor, ${where}`, async () => {
      const asked: (string | null)[] = []
      const cms = definePlugin({
        name: 'cms',
        derive: async (ctx) => {
          asked.push(ctx.request.headers.get('cookie'))
          return { cms: { posts: async () => 'a, b' } }
        },
      })
      const posts = (ctx: object) =>
        (Reflect.get(ctx, 'cms') as { posts(): Promise<string> }).posts()
      const more = { plugins: [cms], options: { dev } }
      const h = app(
        { page: page({ loader: posts }) },
        { ...more, layouts: [layout({ loader: posts })] },
      )
      const res = await ask(h, { cookie: 'id=1' })
      expect([res.status, await text(res)]).toEqual([200, 'a, b'])
      const api = app(
        { endpoint: { revalidate: 60, GET: async (ctx) => Response.json(await posts(ctx)) } },
        more,
      )
      expect(await (await ask(api, { cookie: 'id=1' })).json()).toBe('a, b')
      // Once for the visitor, once for everybody.
      expect(asked).toEqual(['id=1', null, 'id=1', null])
    })
  }

  let logged: ReturnType<typeof spyOn>
  beforeEach(() => {
    logged = spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => logged.mockRestore())

  // Without a visitor there is no `cf`. A plugin may say so by failing, or with an answer it returns.
  const without: [string, () => unknown][] = [
    ['fails', () => (undefined as unknown as Host['cf']).country],
    ['returns `error()`', () => error(401, 'Who are you?')],
    ['returns `redirect()`', () => redirect('/login')],
  ]
  for (const [says, refuse] of without)
    test(`a plugin that ${says} without a visitor: each gets a render of their own, and the log says why`, async () => {
      const derive = (ctx: { platform: unknown }) => {
        const { cf } = ctx.platform as Partial<Host>
        return cf ? { country: cf.country } : (refuse() as { country: string })
      }
      const h = app(
        { page: page({ loader: (ctx) => String(Reflect.get(ctx, 'country')) }) },
        { plugins: [definePlugin({ name: 'geo', derive })] },
      )
      for (let n = 0; n < 2; n++) {
        const res = await ask(h, {}, worker().platform)
        expect([res.status, state(res), await text(res)]).toEqual([200, null, 'IN'])
      }
      expect(logged).toHaveBeenCalledTimes(1)
      expect(String(logged.mock.calls[0]?.[0])).toContain('`derive` failed without a visitor')
    })

  test('its audit events name no visitor', async () => {
    const events: { event: string; ip: string | null; user: unknown }[] = []
    const h = app(
      { page: page({ loader: (ctx) => ctx.audit('news.rendered') }) },
      {
        hooks: {
          audit: ({ event, ip, user }) => void events.push({ event, ip, user }),
          handle: ({ ctx, resolve }) => {
            Object.assign(ctx.locals, { user: { id: 'ada' } })
            return resolve(ctx)
          },
        },
      },
    )
    await ask(h, {}, worker().platform)
    expect(events).toEqual([{ event: 'news.rendered', ip: null, user: null }])
  })

  test('has no session, and says why', async () => {
    const h = app({ page: page({ loader: (ctx) => ctx.session.get('user') }) })
    expect((await ask(h)).status).toBe(500)
    expect(String(logged.mock.calls[0]?.[1])).toContain('rendered for everybody')
  })
})

describe('the address the render everybody gets sees', () => {
  const seen = (ctx: Pick<RequestContext, 'url' | 'request'>) => [
    ctx.url.pathname,
    new URL(ctx.request.url).pathname,
    Object(currentScope()?.data.get(URL_KEY)).pathname,
  ]
  /** What `/x/[id]` says of its address in each way to write it: as a page, then as an endpoint. */
  const asked = async (trailingSlash: 'never' | 'always' | 'ignore', path: string) => {
    const leaves: Pick<RouteDef, 'page' | 'endpoint'>[] = [
      { page: page({ loader: (ctx) => seen(ctx).join() }) },
      { endpoint: { revalidate: 60, GET: (ctx) => new Response(`<p>${seen(ctx).join()}</p>`) } },
    ]
    return Promise.all(
      leaves.map(async (leaf) => {
        const h = createHandler({
          manifest: { islands: {}, loader: '' },
          routes: [{ id: '/x/[id]', pattern: '/x/[id]', layouts: [], ...leaf }],
          options: { trailingSlash },
        })
        const res = await h(
          new Request(`http://localhost${path}`, { headers: { accept: 'text/html' } }),
        )
        return [state(res), await text(res)]
      }),
    )
  }
  const named = ['MISS', '/x/k1,/x/k1,/x/k1']

  test('is the one that names the copy, however the first visitor wrote it', async () => {
    expect(await asked('never', '/x/%6b1')).toEqual([named, named])
    expect(await asked('always', '/x/k1/')).toEqual([named, named])
    expect(await asked('ignore', '/x/k1/')).toEqual([named, named])
    expect(await asked('ignore', '/x/%6B1')).toEqual([named, named])
  })
})

describe('what a hook sets for one visitor', () => {
  const hooks: Hooks = {
    handle: ({ ctx, resolve }) => {
      ctx.setHeader('x-visitor', ctx.request.headers.get('x-member') ?? 'guest')
      return resolve(ctx)
    },
  }
  const options: Options = { rateLimit: { '/x': { limit: 9, window: 60 } } }

  test('stays off the copy everybody gets, which says how many requests are left', async () => {
    const leaves: Pick<RouteDef, 'page' | 'endpoint'>[] = [
      { page: page({}) },
      { endpoint: { revalidate: 60, GET: () => Response.json(1) } },
    ]
    for (const leaf of leaves) {
      const h = app(leaf, { hooks, options })
      for (const said of ['MISS', 'HIT']) {
        const res = await ask(h, MEMBER)
        expect([state(res), res.headers.get('cache-control')]).toEqual([said, PUBLIC])
        expect(res.headers.get('x-visitor')).toBeNull()
        expect(res.headers.get('ratelimit')).toContain('r=')
        expect(res.headers.get('ratelimit-policy')).toContain('q=9')
      }
    }
  })

  test('is on the answer that visitor alone gets', async () => {
    const loader: PageModule['loader'] = (ctx) => ctx.setHeader('cache-control', 'private')
    const h = app({ page: page({ loader }) }, { hooks, options })
    const res = await ask(h, MEMBER)
    expect([state(res), res.headers.get('x-visitor')]).toEqual([null, 'yes'])
  })
})

describe('a copy belongs to the build that made it', () => {
  function shared(keys = true) {
    const kept = new Map<string, CacheEntry>()
    const ttls: (number | undefined)[] = []
    const store: CacheStore = {
      get: async (key) => kept.get(key),
      set: async (key, entry, options) => {
        ttls.push(options?.ttl)
        kept.set(key, entry)
      },
      delete: async (key) => void kept.delete(key),
      ...(keys ? { keys: async () => kept.keys() } : {}),
    }
    return { store, kept, ttls }
  }
  const build = (id: string, store: CacheStore) => {
    const name = `made by ${id}, /_fyrqo/Cart-${id}.js`
    const more = { manifest: { cacheId: id }, options: { cache: { store } } }
    return {
      page: app({ page: page({ loader: () => name }) }, more),
      api: app({ endpoint: { revalidate: 60, GET: () => Response.json(name) } }, more),
    }
  }

  test('another build’s copy counts as missing, for a page and an endpoint; its own does not', async () => {
    const { store } = shared()
    const one = build('one', store)
    const two = build('two', store)
    for (const kind of ['page', 'api'] as const) {
      expect(state(await ask(one[kind]))).toBe('MISS')
      const after = await ask(two[kind])
      expect(state(after)).toBe('MISS')
      expect(await after.text()).toContain('Cart-two.js')
      // The servers of the earlier build that still run keep theirs, and a new server of a build finds its copy.
      expect(await (await ask(one[kind])).text()).toContain('Cart-one.js')
      const more = await ask(build('two', store)[kind])
      expect(state(more)).toBe('HIT')
    }
  })

  for (const keys of [true, false])
    test(`revalidatePath drops a build's copies, in a store ${keys ? 'with' : 'without'} keys()`, async () => {
      const { store, kept } = shared(keys)
      const { page, api } = build('three', store)
      await ask(page)
      await ask(api)
      expect([...kept.keys()]).toEqual(['three:localhost/x', 'three:GET localhost/x'])
      await revalidatePath('/x')
      expect(kept.size).toBe(0)
    })

  test('a copy with no end still leaves the store one day', async () => {
    const { store, ttls } = shared()
    const options = { cache: { store } }
    await ask(app({ page: page({ revalidate: { tags: ['news'] } }) }, { options }))
    await ask(app({ endpoint: { revalidate: 5, GET: () => Response.json(1) } }, { options }))
    expect(ttls).toEqual([CACHE_TTL_MAX, 5 + 86_400])
  })
})
