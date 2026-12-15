/**
 * What a Cloudflare Worker runs in its global scope, run here in a fresh process with the operations Workers forbid
 * there watched: loading the modules a Worker bundle has, then making the handler (`createHandler`, as the built
 * `entry.js` does at its top level) with every opt-in feature that has start-time code, and `configure()` of the
 * Worker entry. In that scope Workers throw on random values, timers and I/O ("Disallowed operation called within
 * global scope"), so the Worker fails to start: store sync once made its instance id there.
 *
 * Run by `global-scope.test.ts` (`bun global-scope.ts`): a process of its own, so no module is loaded before the
 * watch starts. Prints `{ calls }` as JSON: each forbidden operation called, with where from.
 */

import type { App, AppOptions, Hooks } from '#server'

/** A forbidden operation called, and the stack it was called from. */
export interface Call {
  what: string
  stack: string
}

const calls: Call[] = []
/** Set while the Worker's global scope is simulated: the runner's own calls after it don't count. */
let watching = false

/** Wraps `target[key]` so that a call while watching is recorded; it still runs. */
function watch(target: object, key: string, what: string): void {
  const original: unknown = Reflect.get(target, key)
  if (typeof original !== 'function') throw new Error(`${what} is not a function here`)
  const wrapped = function (this: unknown, ...args: unknown[]): unknown {
    if (watching) calls.push({ what, stack: new Error(what).stack ?? '' })
    return Reflect.apply(original, this, args)
  }
  Object.defineProperty(target, key, { value: wrapped, configurable: true, writable: true })
  if (Reflect.get(target, key) !== wrapped) throw new Error(`${what} could not be watched`)
}

/** The operations Workers refuse in the global scope (`connect` is `cloudflare:sockets`', not a global here). */
const FORBIDDEN: [object, string, string][] = [
  [crypto, 'getRandomValues', 'crypto.getRandomValues'],
  [crypto, 'randomUUID', 'crypto.randomUUID'],
  [globalThis, 'setTimeout', 'setTimeout'],
  [globalThis, 'setInterval', 'setInterval'],
  [globalThis, 'fetch', 'fetch'],
]

/** Loads what a Worker bundle has and makes its handlers, as its global scope does. */
async function globalScope(): Promise<void> {
  // The modules the generated server entry and Worker entry import (`@fyrqo/*` resolve to these areas).
  const { createHandler, memorySessionStore, definePlugin, pluginHost, serverLifecycle } =
    await import('#server')
  const { jobsHost, job } = await import('#jobs')
  const { memoryKv, memoryPubSub, sqlite } = await import('#data')
  const { defineStore } = await import('#store')
  const { signal } = await import('#core')
  const i18n = await import('#i18n/resolve')
  const { parseSearch, checkResponse } = await import('#openapi')
  const { configure } = await import('#adapters/cloudflare/runtime')

  // App code at module level: a `sync` store, as src/stores/*.ts defines one.
  defineStore('global-scope', () => ({ n: signal(0) }), { scope: 'app', sync: true })

  const manifest = { islands: {}, loader: '' }
  const routes = [
    {
      id: '/',
      pattern: '/',
      layouts: [],
      endpoint: { GET: () => new Response('ok') },
    },
  ]
  const jobs = {
    modules: {
      mail: job({ run: () => {} }),
      nightly: job({ schedule: '0 3 * * *', run: () => {} }),
      often: job({ schedule: '*/5 * * * *', run: () => {} }),
    },
    host: jobsHost,
  }
  const plural = { categories: ['one', 'other'], expr: 'n == 1 ? 0 : 1' }
  const inventory = { version: 1, build: 'b', routes: { '*': [] }, headers: [], unlisted: [] }
  const hooks: Hooks = {
    handle: ({ ctx, resolve }) => resolve(ctx),
    before: [() => {}],
    after: [({ response }) => response],
    init: () => {},
    audit: () => {},
    handleError: () => {},
    securityReport: () => {},
    // Body codecs (RFC 0031 §6): checked when the handler is made.
    codecs: [{ type: 'application/x-ndjson', decode: () => [], encode: () => '' }],
  }
  const shared = {
    manifest,
    routes,
    channels: { chat: { join: () => {}, say: () => {} } },
    parseSearch,
    checkResponse,
    i18n,
    jobs,
  }
  const options: AppOptions = {
    i18n: {
      source: 'en',
      locales: [
        { code: 'en', name: 'English', dir: 'ltr', og: 'en_US', plural },
        { code: 'es', name: 'Español', dir: 'ltr', og: 'es_ES', plural },
      ],
      routing: 'prefix-except-source',
      queryParam: 'lang',
      detect: ['url', 'cookie', 'header'],
      cookie: { name: 'fyrqo-locale', maxAge: 60 },
      catalogs: { en: [], es: [] },
    },
    cors: { origins: ['https://example.com'], credentials: true },
    trustedOrigins: ['https://example.com'],
    headers: [{ path: '/*', set: { 'Content-Security-Policy': "script-src 'nonce-{fyrqo}'" } }],
    securityReport: { url: 'https://example.com/report', inventory },
    rateLimit: { '/api/*': { limit: 10, window: 60 } },
    revalidate: { stale: 60 },
    realtime: { heartbeat: 30, transports: ['websocket', 'sse'] },
    fetch: { timeoutMs: 5_000 },
    preferences: {
      cookie: 'prefs',
      maxAge: 60,
      declared: [
        { name: 'motion', values: ['full', 'reduced'], default: 'full', attribute: 'data-motion' },
      ],
      script: '',
    },
  }

  // The Worker's own drivers: Workers bindings by name, as `data` in fyrqo.config.ts gives them on Cloudflare.
  const onWorkers: App = {
    ...shared,
    options: {
      ...options,
      data: {
        kv: { driver: 'cloudflare-kv', binding: 'KV' },
        db: { driver: 'd1', binding: 'DB' },
        files: { driver: 'r2', binding: 'FILES' },
        kvs: { cache: { driver: 'cloudflare-kv', binding: 'CACHE' } },
        dbs: { logs: { driver: 'd1', binding: 'LOGS' } },
      },
      cache: { store: { driver: 'cloudflare-kv', binding: 'CACHE' }, maxEntries: 100 },
      session: { cookie: 'sid', store: 'kv' },
      jobs: { driver: 'cloudflare-queues', binding: 'JOBS', queue: 'jobs' },
    },
    hooks,
  }
  // The app's own drivers (`drivers` in src/hooks.ts), as objects and as functions, the pub/sub broker included.
  const ownDrivers: App = {
    ...shared,
    options: {
      ...options,
      session: { cookie: 'sid', store: memorySessionStore() },
      jobs: { driver: 'database' },
    },
    hooks: {
      ...hooks,
      drivers: {
        kv: memoryKv(),
        db: () => sqlite(':memory:'),
        kvs: { cache: () => memoryKv() },
        dbs: { logs: sqlite(':memory:') },
        pubsub: memoryPubSub(),
      },
    },
  }
  // In-memory defaults: the memory queue, the cookie session, a pub/sub broker made on first use.
  const inMemory: App = {
    ...shared,
    options: { ...options, session: {}, jobs: { driver: 'memory' } },
    hooks: { ...hooks, drivers: { pubsub: () => memoryPubSub() } },
  }

  // Plugins (RFC 0031), with every hook and a route, and `onStart`/`onStop`: on Workers they start on the first
  // request, never in the global scope (a `setTimeout` or `fetch` in `onStart` is allowed there).
  const tenant = definePlugin({
    name: 'tenant',
    rules: { '~standard': { version: 1, vendor: 'x', validate: (value: unknown) => ({ value }) } },
    derive: () => ({ tenant: 'a' }),
    before: () => {},
    after: ({ response }) => response,
    routes: { '/_tenant': { GET: () => new Response('t') } },
    onStart: () => void setTimeout(() => {}, 0),
    onStop: () => {},
  })
  const plugins = pluginHost([tenant], routes)
  const withPlugins: App = {
    ...shared,
    routes: [...routes, ...(plugins?.routes ?? [])],
    options,
    hooks: { ...hooks, onStart: () => fetch('data:,started'), onStop: () => {} },
    plugins,
    lifecycle: serverLifecycle,
  }

  for (const app of [onWorkers, ownDrivers, inMemory, withPlugins]) {
    createHandler(app)
    // The Worker entry's own start: `configure({ ...options, drivers })` for `platformContext()`.
    const drivers = app.hooks?.drivers
    configure({
      ...(app.options?.data ? { data: app.options.data } : {}),
      ...(drivers ? { drivers } : {}),
    })
  }
}

if (import.meta.main) {
  for (const [target, key, what] of FORBIDDEN) watch(target, key, what)
  watching = true
  try {
    await globalScope()
  } finally {
    watching = false
  }
  console.log(JSON.stringify({ calls }))
}
