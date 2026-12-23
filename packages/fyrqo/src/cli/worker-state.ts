/**
 * What the app keeps in one process's memory (RFC 0026), written to `serve.json` as `perProcess`: the TypeScript server
 * says so when it starts more than one worker (`serve/workers.ts` has the words). It is read from the app's sources. A
 * name that means something else there costs a line at the start; one that is missed lets a retried order run twice.
 */
import { existsSync, readFileSync } from 'node:fs'
import { type Expression, type ObjectExpression, parseSync, Visitor } from 'oxc-parser'
import {
  CACHE_STORE_DRIVER,
  JOBS_DRIVER,
  KV_DRIVER,
  REALTIME_TRANSPORTS,
  SQLITE_PATH,
} from '#config/defaults'
import { appSources, ruled } from './builtins.ts'
import type { ResolvedConfig } from './config.ts'

/** The value of a property in an object literal: `undefined` when it isn't there, `null` when a spread may bring it. */
function propertyOf(object: ObjectExpression, name: string): Expression | null | undefined {
  let spread = false
  for (const p of object.properties) {
    if (p.type === 'SpreadElement') spread = true
    else if (
      p.key.type === 'Identifier'
        ? !p.computed && p.key.name === name
        : p.key.type === 'Literal' && p.key.value === name
    )
      return p.value
  }
  return spread ? null : undefined
}

const isLiteral = (node: Expression | null | undefined, value: unknown): boolean =>
  node?.type === 'Literal' && node.value === value

/** What the syntax of a source tells: exported keys, deliveries `verifyWebhook()` has seen, and stores for everyone. */
interface Kept {
  /** `export const idempotent`. */
  idempotency: boolean
  /** `verifyWebhook()` without a `store`: the process's memory. */
  webhooks: boolean
  /** `verifyWebhook()` with `store: ctx.kv`. */
  webhooksInKv: boolean
  /** `defineStore(…, { scope: 'app' })` without `sync: true`. */
  stores: boolean
  /** The same with `sync: true`: shared through `drivers.pubsub`. */
  syncedStores: boolean
}

function read(file: string, text: string, kept: Kept): void {
  if (!/\b(?:idempotent|verifyWebhook|defineStore)\b/.test(text)) return
  const { program, module } = parseSync(file, text)
  if (module.staticExports.some((e) => e.entries.some((x) => x.exportName.name === 'idempotent')))
    kept.idempotency = true
  // `import { verifyWebhook as verify }` too.
  const verify = new Set(
    module.staticImports.flatMap((i) =>
      i.entries.flatMap((e) => (e.importName.name === 'verifyWebhook' ? [e.localName.value] : [])),
    ),
  )
  const visitor = new Visitor({
    CallExpression({ callee, arguments: args }) {
      if (callee.type !== 'Identifier') return
      const options = args[2]
      if (callee.name === 'defineStore' && options?.type === 'ObjectExpression') {
        if (!isLiteral(propertyOf(options, 'scope'), 'app')) return
        if (isLiteral(propertyOf(options, 'sync'), true)) kept.syncedStores = true
        else kept.stores = true
      }
      if (!verify.has(callee.name)) return
      if (options === undefined) kept.webhooks = true
      if (options?.type !== 'ObjectExpression') return
      const store = propertyOf(options, 'store')
      if (store === undefined) kept.webhooks = true
      const named = store?.type === 'MemberExpression' ? store.property : store
      if (named?.type === 'Identifier' && named.name === 'kv') kept.webhooksInKv = true
    },
  })
  visitor.visit(program)
}

/**
 * Which drivers the app brings itself (`drivers` in src/hooks.ts), shared or not as the app says. A list that can't be
 * read there, such as one made by a call, may have any of them.
 */
export function ownDrivers(hooksFile: string): (name: string) => boolean {
  const hooks = ['.ts', '.js'].map((ext) => hooksFile + ext).find((f) => existsSync(f))
  if (!hooks) return () => false
  const { program, module } = parseSync(hooks, readFileSync(hooks, 'utf8'))
  if (!module.staticExports.some((e) => e.entries.some((x) => x.exportName.name === 'drivers')))
    return () => false
  for (const stmt of program.body) {
    if (stmt.type !== 'ExportNamedDeclaration') continue
    if (stmt.declaration?.type !== 'VariableDeclaration') continue
    for (const { id, init } of stmt.declaration.declarations) {
      if (id.type !== 'Identifier' || id.name !== 'drivers' || !init) continue
      let value: Expression = init
      // `{ … } satisfies Drivers`: the literal inside.
      while (value.type === 'TSSatisfiesExpression' || value.type === 'TSAsExpression')
        value = value.expression
      if (value.type !== 'ObjectExpression') continue
      const drivers = value
      return (name) => propertyOf(drivers, name) !== undefined
    }
  }
  return () => true
}

/** Whether a built-in store is one process's own: in memory, or SQLite without a file. */
const local = (store: { driver: string; path?: string | undefined } | undefined): boolean =>
  !store ||
  store.driver === 'memory' ||
  (store.driver === 'sqlite' &&
    (!store.path ||
      store.path === SQLITE_PATH ||
      store.path.startsWith('file::memory:') ||
      /[?&]mode=memory(?:&|$)/.test(store.path)))

/** What the app's sources and its config say about its stores. */
function usesOf(config: ResolvedConfig) {
  const kept: Kept = {
    idempotency: false,
    webhooks: false,
    webhooksInKv: false,
    stores: false,
    syncedStores: false,
  }
  const texts: string[] = []
  for (const [file, text] of appSources(config.srcDir)) {
    texts.push(text)
    read(file, text, kept)
  }
  const names = (word: string): boolean => {
    const pattern = new RegExp(`\\b${word}\\b`)
    return texts.some((text) => pattern.test(text))
  }
  const own = ownDrivers(config.hooksFile)
  return {
    kept,
    names,
    own,
    ownKv: own('kv') || config.rustDrivers?.some((d) => d.store === 'kv') === true,
    limits:
      Object.keys(config.app.rateLimit ?? {}).length > 0 ||
      ruled(config, 'rateLimit') ||
      names('rateLimit'),
  }
}

/**
 * What the app wants to know exactly and Workers KV can't tell, for `fyrqo build` and the start of `fyrqo dev`:
 * `undefined` when there is nothing, or `ctx.kv` is another store.
 */
export function workersKvNote(config: ResolvedConfig): string | undefined {
  if (config.app.data?.kv?.driver !== 'cloudflare-kv') return undefined
  const { kept, limits, ownKv } = usesOf(config)
  if (ownKv) return undefined
  const effects = [
    limits && '`rateLimit` can let more requests through than its limit',
    kept.idempotency && 'a request with an `Idempotency-Key` can run twice',
    kept.webhooksInKv && '`verifyWebhook()` can take a delivery twice',
  ].filter((effect) => effect !== false)
  if (!effects.length) return undefined
  return `data.kv: Workers KV takes one write per second to a key, and other locations see it up to a minute later. So ${effects.join(', and ')}. A store that counts exactly: https://www.fyrqo.com/docs/cloudflare#exact-counts`
}

/**
 * With `trustProxy: true`, whoever writes `X-Forwarded-For` picks the address their requests are counted by, for
 * `fyrqo build`: `undefined` without that, or without rate limits.
 */
export function trustProxyNote(config: ResolvedConfig): string | undefined {
  if (config.server.trustProxy !== true || !usesOf(config).limits) return undefined
  return "server.trustProxy: `true` takes the first address in the proxy's header, and a visitor can write that one. So they get past `rateLimit`, unless the proxy replaces the header. Set the number of proxies instead: https://www.fyrqo.com/docs/deployment#forwarded-request-headers"
}

/** The names `serve/workers.ts` has words for, of what this app keeps in one process's memory. */
export function perProcessState(config: ResolvedConfig, channels: number, jobs = 0): string[] {
  const { app } = config
  const { kept, names, own, ownKv, limits } = usesOf(config)
  const kv = !ownKv && local(app.data?.kv ?? { driver: KV_DRIVER })
  const db = !own('db') && app.data?.db !== undefined && local(app.data.db)
  const store = app.cache?.store
  // `undefined`: the app's own store, shared or not as it says.
  const cache =
    store === undefined ? CACHE_STORE_DRIVER : 'driver' in store ? store.driver : undefined
  const queue = own('queue') ? undefined : (app.jobs?.driver ?? JOBS_DRIVER)
  const transports = app.realtime?.transports ?? REALTIME_TRANSPORTS
  const state: Record<string, boolean> = {
    cache: cache === 'memory' && (ruled(config, 'revalidate') || names('revalidate')),
    kv: (kv && names('kv')) || Object.values(app.data?.kvs ?? {}).some(local),
    db: (db && names('db')) || Object.values(app.data?.dbs ?? {}).some(local),
    rateLimit: kv && limits,
    idempotency: kv && kept.idempotency,
    sessions: kv && app.session?.store === 'kv',
    webhooks: kept.webhooks || (kv && kept.webhooksInKv),
    stores: kept.stores || (kept.syncedStores && !own('pubsub')),
    channels: channels > 0 && !own('pubsub'),
    sse: channels > 0 && transports.includes('sse'),
    jobs: jobs > 0 && (queue === 'memory' || (queue === 'database' && db)),
  }
  return Object.keys(state).filter((name) => state[name])
}
