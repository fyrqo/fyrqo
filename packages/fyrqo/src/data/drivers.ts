/**
 * The stores of an app (RFC 0023): the built-in drivers the `data` options name, and the app's own drivers,
 * exported as `drivers` from `src/hooks.ts`. The options travel to the built server as JSON, where an object loses
 * its methods; `src/hooks.ts` is bundled into every server the build writes (`fyrqo dev`, each adapter), so a
 * driver there is the same object everywhere.
 */

import { processEnv } from '#config'
import { KV_DRIVER } from '#config/defaults'
import { hasMethods } from '#config/guards'
import type { JobQueue } from '#jobs'
import type { DataOptions, DriverOptions } from '#spec'
import { type Bindings, cloudflareKv, d1, fsFiles, memoryKv, r2 } from './index.ts'
import type { PubSub } from './pubsub.ts'
import { sqlite, sqliteKv } from './sqlite.ts'
import type { Database, FileStore, KvStore } from './types.ts'
import type { ClientKeys } from './values.ts'

/** What a driver function in `drivers` is given. */
export interface DriverInput {
  /** The host's bindings (Workers `env`) over the process environment (Bun, Node, Deno). */
  env: Record<string, unknown>
}

/**
 * A driver, or a function that makes it: called once, on first use, when the host's bindings are known (on
 * Workers they arrive with the first request).
 */
export type DriverSource<T> = T | ((input: DriverInput) => T)

/**
 * `drivers` in `src/hooks.ts`: the app's own drivers, any object implementing the interface. Each takes the place
 * of the `data` option of the same name, and `kvs` and `dbs` add named stores (`ctx.kvs.cache`). TS runtime only:
 * on the Rust runtime a driver is a Rust type implementing the same traits.
 *
 *   export const drivers = {
 *     db: ({ env }) => postgres(env.DATABASE_URL),
 *     kvs: { cache: redisKv(redis) },
 *   } satisfies Drivers
 */
export interface Drivers {
  /** `ctx.kv`, in place of `data.kv`. */
  kv?: DriverSource<KvStore>
  /** `ctx.db`, in place of `data.db`. */
  db?: DriverSource<Database>
  /** `ctx.files`, in place of `data.files`. */
  files?: DriverSource<FileStore>
  /** Named KV stores, `ctx.kvs.<name>`, next to those of `data.kvs`. */
  kvs?: Record<string, DriverSource<KvStore>>
  /** Named databases, `ctx.dbs.<name>`, next to those of `data.dbs`. */
  dbs?: Record<string, DriverSource<Database>>
  /**
   * The broker between the app's server instances (RFC 0016): `app` stores with `sync: true` and realtime rooms
   * reach every instance through it. None by default: each instance keeps its own.
   */
  pubsub?: DriverSource<PubSub>
  /**
   * Where the jobs of `src/jobs` wait, in place of `jobs.driver`: a broker's queue, or `databaseQueue(db)` on a
   * database of its own. Its `lock` has to hold for every instance of the app.
   */
  queue?: DriverSource<JobQueue>
}

/** An app's stores: `ctx.kv`, `ctx.db`, `ctx.files`, `ctx.kvs` and `ctx.dbs`. A driver function runs on first use. */
export interface Data {
  readonly kv: KvStore
  readonly db: Database
  readonly files: FileStore
  readonly kvs: Readonly<Record<string, KvStore>>
  readonly dbs: Readonly<Record<string, Database>>
}

const unset = (what: string, option: string) => (): Promise<never> =>
  Promise.reject(
    new Error(
      `${what} is not configured: set \`data.${option}\` in fyrqo.config.ts, or \`drivers.${option}\` in src/hooks.ts`,
    ),
  )
const noFiles = unset('ctx.files', 'files')
const unconfiguredFiles: FileStore = { get: noFiles, put: noFiles, delete: noFiles, list: noFiles }
const noDb = unset('ctx.db', 'db')
const unconfigured: Database = { query: noDb, run: noDb }

/** The methods each kind of store has, to refuse a driver that isn't one. */
const METHODS = {
  kv: ['get', 'set', 'delete'],
  db: ['query', 'run'],
  files: ['get', 'put', 'delete', 'list'],
  pubsub: ['publish', 'subscribe'],
  queue: ['push', 'claim', 'complete', 'fail', 'release', 'failed', 'retry', 'lock'],
} as const

const KINDS: Record<keyof typeof METHODS, string> = {
  kv: 'KvStore',
  db: 'Database',
  files: 'FileStore',
  pubsub: 'PubSub',
  queue: 'JobQueue',
}

// The Cloudflare adapter sets this to `false` in the Worker it bundles, which then leaves the SQLite drivers out:
// workerd has the name `node:sqlite`, and no database behind it. Undefined anywhere else.
declare global {
  interface ImportMeta {
    readonly fyrqoHostSqlite?: boolean
  }
}

const noSqlite = (instead: string) => (): Promise<never> =>
  Promise.reject(
    new Error(
      `The \`sqlite\` driver does not run on Cloudflare Workers. Use \`${instead}\` in fyrqo.config.ts, with a binding.`,
    ),
  )
const noKv = noSqlite('cloudflare-kv')
const noSqliteDb = noSqlite('d1')
const sqliteLeftOut: Database = {
  dialect: 'sqlite',
  query: noSqliteDb,
  run: noSqliteDb,
  batch: noSqliteDb,
  transaction: noSqliteDb,
}

const isKv = (v: unknown): v is KvStore => hasMethods(v, ...METHODS.kv)
const isDb = (v: unknown): v is Database => hasMethods(v, ...METHODS.db)
const isFiles = (v: unknown): v is FileStore => hasMethods(v, ...METHODS.files)
const isPubSub = (v: unknown): v is PubSub => hasMethods(v, ...METHODS.pubsub)
const isQueue = (v: unknown): v is JobQueue => hasMethods(v, ...METHODS.queue)

const isFactory = <T>(s: DriverSource<T>): s is (input: DriverInput) => T => typeof s === 'function'

/** One store, made on first use: a driver of the app's, or a built-in one. */
function lazy<T>(
  where: string,
  source: DriverSource<T> | undefined,
  builtIn: () => T,
  check: (v: unknown) => v is T,
  kind: keyof typeof METHODS,
  env: () => Record<string, unknown>,
): () => T {
  let made: T | undefined
  return () => {
    if (made !== undefined) return made
    const value =
      source === undefined ? builtIn() : isFactory(source) ? source({ env: env() }) : source
    if (!check(value))
      throw new TypeError(
        `[fyrqo] ${where} in src/hooks.ts is not a ${KINDS[kind]}: it needs ${METHODS[kind].join(', ')}`,
      )
    made = value
    return value
  }
}

/** A built-in KV store by its options. */
function kvOf(
  o: DriverOptions | undefined,
  bindings: Bindings,
  where: string,
  clients?: ClientKeys,
): KvStore {
  const driver = o?.driver ?? KV_DRIVER
  if (driver === 'sqlite')
    return import.meta.fyrqoHostSqlite !== false
      ? sqliteKv(o?.path)
      : { get: noKv, set: noKv, delete: noKv }
  if (driver === 'cloudflare-kv') return cloudflareKv(bindings, o?.binding)
  if (driver === 'memory') return memoryKv(clients)
  throw new Error(`${where}: unknown driver "${driver}"`)
}

/** A built-in database by its options. */
function dbOf(o: DriverOptions | undefined, bindings: Bindings, where: string): Database {
  const driver = o?.driver
  if (driver === undefined) return unconfigured
  if (driver === 'sqlite')
    return import.meta.fyrqoHostSqlite !== false ? sqlite(o?.path) : sqliteLeftOut
  if (driver === 'd1') return d1(bindings, o?.binding)
  throw new Error(`${where}: unknown driver "${driver}"`)
}

/** A built-in file store by its options. */
function filesOf(o: DriverOptions | undefined, bindings: Bindings): FileStore {
  const driver = o?.driver
  if (driver === undefined) return unconfiguredFiles
  if (driver === 'r2') return r2(bindings, o?.binding)
  if (driver === 'fs') return fsFiles(o?.path)
  throw new Error(`data.files: unknown driver "${driver}"`)
}

// Only maps made here validate their drivers on access. External store maps still need validation.
const managed = new WeakMap<object, 'kvs' | 'dbs'>()

/** Whether the named stores validate each value in its getter. */
export function checksOnAccess(map: object, kind: 'kvs' | 'dbs'): boolean {
  return managed.get(map) === kind
}

/** Named stores: the options' and the app's own, by name (the app's own wins, with a warning). */
function named<T>(
  option: 'kvs' | 'dbs',
  fromOptions: Record<string, DriverOptions> | undefined,
  fromDrivers: Record<string, DriverSource<T>> | undefined,
  make: (o: DriverOptions, where: string) => T,
  check: (v: unknown) => v is T,
  env: () => Record<string, unknown>,
  warn: (message: string) => void,
): Readonly<Record<string, T>> {
  const out: Record<string, T> = {}
  const names = new Set([...Object.keys(fromOptions ?? {}), ...Object.keys(fromDrivers ?? {})])
  for (const name of names) {
    const own = fromDrivers?.[name]
    const o = fromOptions?.[name]
    if (own !== undefined && o !== undefined) warn(replaced(`${option}.${name}`))
    // A name the options give is checked now (an unknown driver fails at start), and made on first use.
    const built =
      own === undefined && o !== undefined ? make(o, `data.${option}.${name}`) : undefined
    const get = lazy(
      `drivers.${option}.${name}`,
      own,
      () => built ?? missing(`data.${option}.${name}`),
      check,
      option === 'kvs' ? 'kv' : 'db',
      env,
    )
    // Made on first use, like the others: a driver function may need the first request's bindings.
    Object.defineProperty(out, name, { get, enumerable: true })
  }
  managed.set(out, option)
  return Object.freeze(out)
}

const missing = (where: string): never => {
  throw new Error(`${where}: no driver`)
}

const replaced = (option: string): string =>
  `[fyrqo] \`data.${option}\` in fyrqo.config.ts is replaced by \`drivers.${option}\` in src/hooks.ts`

/**
 * The stores the `data` options and the app's `drivers` describe (the Rust runtime reads the same options).
 * `bindings` gives the platform's `env` for the Workers drivers and the driver functions. `clients`: the keys of
 * `ctx.kv` that clients choose, which a store in memory keeps apart.
 */
export function createData(
  options: DataOptions = {},
  bindings: Bindings = () => undefined,
  drivers: Drivers = {},
  warn: (message: string) => void = (m) => console.warn(m),
  clients?: ClientKeys,
): Data {
  const env = (): Record<string, unknown> => ({ ...processEnv(), ...bindings() })
  for (const key of ['kv', 'db', 'files'] as const)
    if (drivers[key] !== undefined && options[key] !== undefined) warn(replaced(key))
  // Unknown driver names fail now, not on first use.
  const kvBuilt =
    drivers.kv === undefined ? kvOf(options.kv, bindings, 'data.kv', clients) : undefined
  const dbBuilt = drivers.db === undefined ? dbOf(options.db, bindings, 'data.db') : undefined
  const filesBuilt = drivers.files === undefined ? filesOf(options.files, bindings) : undefined
  const kv = lazy('drivers.kv', drivers.kv, () => kvBuilt ?? memoryKv(), isKv, 'kv', env)
  const db = lazy('drivers.db', drivers.db, () => dbBuilt ?? unconfigured, isDb, 'db', env)
  const files = lazy(
    'drivers.files',
    drivers.files,
    () => filesBuilt ?? unconfiguredFiles,
    isFiles,
    'files',
    env,
  )
  const kvs = named(
    'kvs',
    options.kvs,
    drivers.kvs,
    (o, w) => kvOf(o, bindings, w),
    isKv,
    env,
    warn,
  )
  const dbs = named(
    'dbs',
    options.dbs,
    drivers.dbs,
    (o, w) => dbOf(o, bindings, w),
    isDb,
    env,
    warn,
  )
  return {
    get kv() {
      return kv()
    },
    get db() {
      return db()
    },
    get files() {
      return files()
    },
    kvs,
    dbs,
  }
}

/**
 * The app's broker (`drivers.pubsub`), made on first use; `undefined` when the app has none. Only the app's own: no
 * broker is built in, so nothing leaves the instance unless the app says where to.
 */
export function createPubSub(
  drivers: Drivers = {},
  bindings: Bindings = () => undefined,
): () => PubSub | undefined {
  const source = drivers.pubsub
  if (source === undefined) return () => undefined
  const env = (): Record<string, unknown> => ({ ...processEnv(), ...bindings() })
  return lazy('drivers.pubsub', source, () => missing('drivers.pubsub'), isPubSub, 'pubsub', env)
}

/** The app's own job queue (`drivers.queue`), made on first use; `undefined` when `jobs.driver` names the queue. */
export function createQueue(
  drivers: Drivers = {},
  bindings: Bindings = () => undefined,
): (() => JobQueue) | undefined {
  const source = drivers.queue
  if (source === undefined) return undefined
  const env = (): Record<string, unknown> => ({ ...processEnv(), ...bindings() })
  return lazy('drivers.queue', source, () => missing('drivers.queue'), isQueue, 'queue', env)
}

/** A database whose driver is looked up on each call: for code made before the first request (job queues). */
export function deferredDb(get: () => Database): Database {
  return {
    query: (sql, params) => get().query(sql, params),
    run: (sql, params) => get().run(sql, params),
  }
}

/** A KV store whose driver is looked up on each call. */
export function deferredKv(get: () => KvStore): KvStore {
  return {
    get: (key) => get().get(key),
    set: (key, value, options) => get().set(key, value, options),
    delete: (key) => get().delete(key),
  }
}
