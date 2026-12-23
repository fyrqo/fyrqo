import { describe, expect, test } from 'bun:test'
import { route } from '../../src/openapi/route.ts'
import { s } from '../../src/openapi/schema.ts'
import type { LayoutModule, RouteDef } from '../../src/router/index.ts'
import { parseRules, pathRules } from '../../src/router/rules.ts'
import { cors } from '../../src/server/builtin-plugins.ts'
import { type AppOptions, createHandler, type Hooks } from '../../src/server/handler.ts'
import {
  definePlugin,
  lifecycle,
  type Plugin,
  pluginHost,
  serverLifecycle,
} from '../../src/server/plugins.ts'

/** An app with one endpoint at `/x` under one layout, the plugins and hooks given. */
function app(options: {
  plugins?: readonly Plugin[]
  hooks?: Hooks
  layout?: Partial<LayoutModule>
  endpoint?: RouteDef['endpoint']
  page?: RouteDef['page']
  /** The config's path rules, as the build resolves them. */
  paths?: ReturnType<typeof pathRules>
  data?: AppOptions['data']
}) {
  const layouts: LayoutModule[] = options.layout
    ? [{ default: () => null as never, ...options.layout }]
    : []
  const routes: RouteDef[] = [
    {
      id: '/x',
      pattern: '/x',
      layouts,
      ...(options.page ? { page: options.page } : {}),
      ...(options.endpoint || !options.page
        ? { endpoint: options.endpoint ?? { GET: () => new Response('ok') } }
        : {}),
    },
  ]
  const host = pluginHost(options.plugins, routes)
  return createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [...routes, ...(host?.routes ?? [])],
    plugins: host,
    lifecycle: serverLifecycle,
    options: {
      ...(options.paths ? { rules: options.paths } : {}),
      ...(options.data ? { data: options.data } : {}),
    },
    ...(options.hooks ? { hooks: options.hooks } : {}),
  })
}
const get = (h: ReturnType<typeof app>, path = '/x', init?: RequestInit) =>
  h(new Request(`http://localhost${path}`, init))

/** A plugin that records its hooks into `seen`. */
const recording = (name: string, seen: string[]) =>
  definePlugin({
    name,
    derive: () => {
      seen.push(`derive ${name}`)
      return {}
    },
    before: () => {
      seen.push(`before ${name}`)
    },
    after: ({ response }) => {
      seen.push(`after ${name}`)
      response.headers.append('x-after', name)
    },
  })

describe('plugins (RFC 0031 §1)', () => {
  test('derive and before in order, after in reverse, around hooks.ts, layouts and the route', async () => {
    const seen: string[] = []
    const h = app({
      plugins: [recording('a', seen), recording('b', seen)],
      hooks: {
        before: [() => void seen.push('before hooks')],
        after: [() => void seen.push('after hooks')],
      },
      layout: { before: [() => void seen.push('before layout')] },
      endpoint: {
        GET: () => {
          seen.push('handler')
          return new Response('ok')
        },
      },
    })
    const res = await get(h)
    expect(await res.text()).toBe('ok')
    expect(seen).toEqual([
      'derive a',
      'before a',
      'derive b',
      'before b',
      'before hooks',
      'before layout',
      'handler',
      'after hooks',
      'after b',
      'after a',
    ])
    expect(res.headers.get('x-after')).toBe('b, a')
  })

  test('derive puts typed values on ctx for everything inside', async () => {
    const tenant = definePlugin({
      name: 'tenant',
      derive: (ctx) => ({ tenant: ctx.request.headers.get('x-tenant') ?? 'public' }),
      after: ({ ctx, response }) => {
        response.headers.set('x-tenant', ctx.tenant)
      },
    })
    const h = app({
      plugins: [tenant],
      endpoint: { GET: (ctx) => Response.json({ tenant: Reflect.get(ctx, 'tenant') }) },
    })
    const res = await get(h, '/x', { headers: { 'x-tenant': 'acme' } })
    expect(await res.json()).toEqual({ tenant: 'acme' })
    expect(res.headers.get('x-tenant')).toBe('acme')
  })

  test('a derive that returns a key ctx has is an error, never an overwrite', async () => {
    const bad = definePlugin({ name: 'bad', derive: () => ({ params: 1 }) })
    const res = await get(app({ plugins: [bad] }))
    expect(res.status).toBe(500)
  })

  test('a before that answers skips what is inside, and the after of the plugins entered still runs', async () => {
    const seen: string[] = []
    const gate = definePlugin({ name: 'gate', before: () => new Response('no', { status: 403 }) })
    const h = app({ plugins: [recording('a', seen), gate, recording('c', seen)] })
    const res = await get(h)
    expect(res.status).toBe(403)
    expect(seen).toEqual(['derive a', 'before a', 'after a'])
  })

  test('a before can add locals', async () => {
    const auth = definePlugin({ name: 'auth', before: () => ({ locals: { user: 'ada' } }) })
    const h = app({ plugins: [auth], endpoint: { GET: (ctx) => Response.json(ctx.locals) } })
    expect(await (await get(h)).json()).toEqual({ user: 'ada' })
  })

  test('a plugin that throws answers with the error page', async () => {
    const boom = definePlugin({
      name: 'boom',
      before: () => {
        throw new Error('boom')
      },
    })
    expect((await get(app({ plugins: [boom] }))).status).toBe(500)
  })

  test('a list that is another one than the build had stops the start and names what differs', () => {
    const list = (...names: string[]) => names.map((name) => definePlugin({ name }))
    const start = (listed: string[], built: string[]) => () =>
      pluginHost(list(...listed), [], built)
    expect(start(['login', 'audit'], ['login', 'audit'])).not.toThrow()
    expect(start([], [])()).toBeUndefined()
    expect(start(['audit'], ['login', 'audit'])).toThrow(
      '[fyrqo] `plugins` in fyrqo.config.ts gives another list here than in the build: without login. The list runs again when the server starts. Set the environment variables it reads as they were for the build, or build again with these.',
    )
    expect(start([], ['login'])).toThrow('without login')
    expect(start(['login'], [])).toThrow('with login, which the build did not have')
    expect(start(['admin'], ['login'])).toThrow(
      'without login and with admin, which the build did not have',
    )
    expect(start(['audit', 'login'], ['login', 'audit'])).toThrow('in the order audit, login')
    // A built-in plugin is part of the build: the list on the server doesn't decide about it.
    expect(() =>
      pluginHost([cors({ origins: ['https://a.example'] }), ...list('login')], [], ['login']),
    ).not.toThrow()
  })

  test('plugin routes are served, and a URL an app route has is refused', async () => {
    const health = definePlugin({
      name: 'statusPage',
      derive: () => ({ up: true }),
      routes: { '/_health': (ctx) => Response.json({ up: ctx.up }) },
    })
    const res = await get(app({ plugins: [health] }), '/_health')
    expect(await res.json()).toEqual({ up: true })
    const taken = definePlugin({ name: 'taken', routes: { '/x': () => new Response('') } })
    expect(() => app({ plugins: [taken] })).toThrow("route /x is src/routes//x's already")
    expect(() => app({ plugins: [health, health] })).toThrow('listed twice')
  })

  test('definePlugin checks its name, hooks, routes and Rust half', () => {
    expect(() => definePlugin({ name: 'a-b' })).toThrow('letters, digits')
    expect(() => definePlugin({ name: 'a', routes: { x: () => new Response('') } })).toThrow(
      'must start with `/`',
    )
    expect(() => definePlugin({ name: 'a', rust: { plugin: 'tenant' } })).toThrow('by path')
  })
})

/**
 * `rules` with a plugin's key, set as written: no plugin is installed for the framework's own types, so `Rules` has
 * the built-in keys alone here.
 */
function withRules<T extends object>(target: T, rules: Record<string, unknown>): T {
  return Object.assign(target, { rules })
}

/** `route({ rules })` with a plugin's key (see `withRules`). */
function ruled(rules: Record<string, unknown>, body = 'ok') {
  const handler = route({}, () => new Response(body))
  Object.assign(handler.openapi, { rules })
  return handler
}

describe('plugin rules: the four levels of the route rules (RFC 0019 §7, RFC 0031 §1)', () => {
  const seenRules: unknown[] = []
  const tenant = definePlugin({
    name: 'tenant',
    rules: s.object({ required: s.boolean().default(false) }),
    before: (_ctx, rule) => {
      seenRules.push(rule)
    },
  })

  test('layout, route, method: the most specific wins, and the schema parses it', async () => {
    seenRules.length = 0
    const h = app({
      plugins: [tenant],
      layout: withRules({}, { tenant: { required: true } }),
      endpoint: withRules(
        { GET: () => new Response('ok'), POST: ruled({ tenant: { required: true } }) },
        { tenant: {} },
      ),
    })
    await get(h)
    await get(h, '/x', {
      method: 'POST',
      body: '{}',
      headers: { 'content-type': 'application/json' },
    })
    expect(seenRules).toEqual([{ required: false }, { required: true }])
  })

  test("the config's path rules are the outermost level: under the layouts, by the request's path", async () => {
    seenRules.length = 0
    // `rules: { '/x': { tenant: { required: true } } }` in the config, as the build resolves it.
    const paths = pathRules(
      { '/x': parseRules({ tenant: { required: true } }, 'config', ['tenant']) },
      ['tenant'],
    )
    const outer = app({ plugins: [tenant], paths })
    await get(outer)
    const under = app({ plugins: [tenant], paths, layout: withRules({}, { tenant: null }) })
    await get(under)
    expect(seenRules).toEqual([{ required: true }])
    // A key that names no listed plugin is refused where the config is read, as a misspelt built-in key is.
    expect(() => pathRules({ '/x': parseRules({ tenant: {} }, 'config') }, [])).toThrow(
      '`rules.tenant` is not a rule',
    )
  })

  test('no level: undefined; null turns the hooks off, derive still runs', async () => {
    seenRules.length = 0
    await get(app({ plugins: [tenant] }))
    expect(seenRules).toEqual([undefined])
    const seen: string[] = []
    const off = recording('off', seen)
    const h = app({ plugins: [off], layout: withRules({}, { off: null }) })
    expect(await (await get(h)).text()).toBe('ok')
    expect(seen).toEqual(['derive off'])
  })

  test('a rule its schema refuses answers with the error page, naming the level it comes from', async () => {
    const errors: unknown[] = []
    const error = console.error
    console.error = (...args: unknown[]) => void errors.push(...args)
    try {
      const h = app({
        plugins: [tenant],
        endpoint: withRules({ GET: () => new Response('ok') }, { tenant: { required: 'yes' } }),
      })
      expect((await get(h)).status).toBe(500)
    } finally {
      console.error = error
    }
    expect(String(errors.find((e) => String(e).includes('plugin tenant')))).toContain(
      '`rules.tenant` of /x',
    )
  })

  test('a page POST takes the rules of its action', async () => {
    seenRules.length = 0
    const h = app({
      plugins: [tenant],
      page: withRules(
        { default: () => null as never, action: ruled({ tenant: { required: true } }, 'done') },
        { tenant: { required: false } },
      ),
    })
    await get(h, '/x', {
      method: 'POST',
      headers: { origin: 'http://localhost', 'content-type': 'application/json' },
      body: '{}',
    })
    expect(seenRules).toEqual([{ required: true }])
  })

  test('a plugin may not take a built-in rule key as its name', () => {
    expect(() => definePlugin({ name: 'rateLimit' })).toThrow('built-in key of `rules`')
  })
})

describe('plugins and what answers before the guards (RFC 0019, RFC 0031)', () => {
  test('a refused request (429, CSRF 403, 413) runs nothing of the plugins', async () => {
    const seen: string[] = []
    const plugins = [recording('a', seen)]
    const post = () => new Response('ok')
    // 413: a body over the endpoint's limit.
    const limited = app({ plugins, endpoint: withRules({ POST: post }, { bodyLimit: 2 }) })
    const big = { method: 'POST', body: 'too big', headers: { 'content-length': '7' } }
    expect((await get(limited, '/x', big)).status).toBe(413)
    // CSRF: a form posted from another site.
    const form = {
      method: 'POST',
      body: 'a=1',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://evil.example',
      },
    }
    expect((await get(app({ plugins, endpoint: { POST: post } }), '/x', form)).status).toBe(403)
    expect(seen).toEqual([])
    // 429: the first GET runs them, the second is over the limit and refused before them.
    const counted = app({
      plugins,
      endpoint: withRules({ GET: post }, { rateLimit: { limit: 1, window: 60 } }),
    })
    expect((await get(counted)).status).toBe(200)
    expect((await get(counted)).status).toBe(429)
    expect(seen).toEqual(['derive a', 'before a', 'after a'])
  })

  test('the plugins enter before the guards: a guard reads what they derived', async () => {
    const tenant = definePlugin({ name: 'tenant', derive: () => ({ tenant: 'acme' }) })
    const h = app({
      plugins: [tenant],
      endpoint: {
        guard: (ctx) => Reflect.get(ctx, 'tenant') === 'acme',
        GET: () => new Response('ok'),
      },
    })
    expect((await get(h)).status).toBe(200)
  })
})

describe('lifecycle (RFC 0031 §5)', () => {
  test('nothing to start: no start or stop on the handler', () => {
    const h = app({ plugins: [definePlugin({ name: 'a' })] })
    expect(h.start).toBeUndefined()
    expect(h.stop).toBeUndefined()
    expect(lifecycle([{ name: 'a' }])).toBeUndefined()
  })

  test('onStart in order, plugins before hooks.ts; onStop in reverse, once', async () => {
    const seen: string[] = []
    const part = (name: string) =>
      definePlugin({
        name,
        onStart: ({ env }) => void seen.push(`start ${name} ${String(env.MODE)}`),
        onStop: () => void seen.push(`stop ${name}`),
      })
    const h = app({
      plugins: [part('a'), part('b')],
      hooks: {
        onStart: () => void seen.push('start hooks'),
        onStop: () => void seen.push('stop hooks'),
      },
    })
    await h.start?.({ MODE: 'test' })
    await h.start?.({ MODE: 'again' })
    await h.stop?.()
    await h.stop?.()
    expect(seen).toEqual([
      'start a test',
      'start b test',
      'start hooks',
      'stop hooks',
      'stop b',
      'stop a',
    ])
  })

  test('on Workers, where the first request starts the app, onStart uses stores that are bindings', async () => {
    const saved = new Map<string, string>()
    const KV = {
      get: async (key: string) => saved.get(key) ?? null,
      put: async (key: string, text: string) => void saved.set(key, text),
      delete: async (key: string) => void saved.delete(key),
    }
    const h = app({
      plugins: [definePlugin({ name: 'warm', onStart: ({ kv }) => kv.set('plugin', 1) })],
      hooks: { onStart: ({ env, kv }) => kv.set('hooks', env.MODE) },
      data: { kv: { driver: 'cloudflare-kv', binding: 'KV' } },
    })
    const res = await h(new Request('http://localhost/x'), { env: { KV, MODE: 'test' } })
    expect(res.status).toBe(200)
    expect([...saved]).toEqual([
      ['plugin', '1'],
      ['hooks', '"test"'],
    ])
  })

  test('a throw in onStart stops the start: what started stops again, and the error names the plugin', async () => {
    const seen: string[] = []
    const ok = definePlugin({
      name: 'ok',
      onStart: () => void seen.push('start ok'),
      onStop: () => void seen.push('stop ok'),
    })
    const bad = definePlugin({
      name: 'bad',
      onStart: () => {
        throw new Error('no database')
      },
      onStop: () => void seen.push('stop bad'),
    })
    const h = app({ plugins: [ok, bad] })
    await expect(h.start?.({})).rejects.toThrow('onStart of plugin bad failed: no database')
    expect(seen).toEqual(['start ok', 'stop ok'])
  })

  test('a host that never calls start: the first request does, and a failed start answers 503', async () => {
    const seen: string[] = []
    const ok = definePlugin({ name: 'ok', onStart: () => void seen.push('start') })
    expect(await (await get(app({ plugins: [ok] }))).text()).toBe('ok')
    expect(seen).toEqual(['start'])
    const bad = definePlugin({
      name: 'bad',
      onStart: () => {
        throw new Error('down')
      },
    })
    const errors: unknown[] = []
    const error = console.error
    console.error = (...args: unknown[]) => void errors.push(...args)
    try {
      const res = await get(app({ plugins: [bad] }))
      expect(res.status).toBe(503)
      expect(res.headers.get('retry-after')).toBe('5')
    } finally {
      console.error = error
    }
    expect(String(errors[0])).toContain('onStart of plugin bad failed')
  })
})
