// Type tests of the data drivers (RFC 0023, RFC 0020): `fyrqo/server`'s driver types, `ctx.kv`/`db`/`files`/`kvs`/
// `dbs` from `fyrqo/router`, and `fyrqo/test/drivers`. Type-checked by `bun run typecheck`, never run.
import { expectTypeOf } from 'bun:test'
import type { JobQueue } from 'fyrqo/jobs'
import {
  type AppDatabase,
  type AppDbs,
  type AppFiles,
  type AppKv,
  type AppKvs,
  type ContextStores,
  contextStores,
  type DataRegistry,
  type RequestContext,
} from 'fyrqo/router'
import {
  type BatchResult,
  type BatchResults,
  type Database,
  type DriverInput,
  type DriverSource,
  type Drivers,
  type FileStore,
  type KvStore,
  kvSessionStore,
  type PubSub,
  type RunResult,
  type AppDatabase as ServerAppDatabase,
  type SqlStatement,
  type StoredFile,
} from 'fyrqo/server'
import {
  type ConformanceCheck,
  databaseConformance,
  fileStoreConformance,
  type KvConformanceOptions,
  kvConformance,
  type Make,
} from 'fyrqo/test/drivers'

// The store interfaces a driver implements.
declare const kv: KvStore
expectTypeOf(kv.get('k')).toEqualTypeOf<Promise<unknown>>()
expectTypeOf(kv.get<{ n: number }>('k')).toEqualTypeOf<Promise<{ n: number } | null>>()
expectTypeOf(kv.set).toEqualTypeOf<
  (key: string, value: unknown, options?: { ttl?: number }) => Promise<void>
>()
// @ts-expect-error a TTL is in seconds, a number
kv.set('k', 1, { ttl: '1m' })
declare const db: Database
expectTypeOf(db.query('SELECT 1')).toEqualTypeOf<Promise<Record<string, unknown>[]>>()
expectTypeOf(db.query<{ id: number }>('SELECT id FROM t')).toEqualTypeOf<
  Promise<{ id: number }[]>
>()
expectTypeOf(db.run('DELETE FROM t', [1])).toEqualTypeOf<Promise<RunResult>>()
expectTypeOf<RunResult>().toEqualTypeOf<{ changes: number; lastInsertRowid: number }>()
expectTypeOf<SqlStatement>().toEqualTypeOf<{ sql: string; params?: readonly unknown[] }>()
// Transactions and batches are optional: a driver without them still is a Database.
expectTypeOf<Database['transaction']>().toEqualTypeOf<
  (<T>(fn: (tx: Database) => Promise<T>) => Promise<T>) | undefined
>()
type Lists = [{ id: number }, { title: string }]
declare const batch: NonNullable<Database['batch']>
expectTypeOf<undefined>().toExtend<Database['batch']>()
expectTypeOf(batch([{ sql: 'SELECT 1' }])).toEqualTypeOf<Promise<BatchResult[]>>()
expectTypeOf<BatchResult>().toExtend<RunResult & { rows: Record<string, unknown>[] }>()
// A tuple names the rows of each statement.
expectTypeOf(batch<Lists>([])).toEqualTypeOf<Promise<BatchResults<Lists>>>()
expectTypeOf<BatchResults<Lists>[0]['rows']>().toEqualTypeOf<{ id: number }[]>()
expectTypeOf<BatchResults<Lists>[1]['rows']>().toEqualTypeOf<{ title: string }[]>()
expectTypeOf<BatchResults<Lists>['length']>().toEqualTypeOf<2>()
expectTypeOf({
  query: async () => [],
  run: async () => ({ changes: 0, lastInsertRowid: 0 }),
}).toExtend<Database>()
// @ts-expect-error query takes its parameters as an array
db.query('SELECT ?', 1)
declare const files: FileStore
expectTypeOf<FileStore['delete']>().toEqualTypeOf<(key: string) => Promise<void>>()
expectTypeOf(files.get('a')).toEqualTypeOf<Promise<StoredFile | null>>()
expectTypeOf(files.list()).toEqualTypeOf<Promise<string[]>>()
expectTypeOf(files.put).toBeCallableWith('a', 'text', { type: 'text/plain' })
expectTypeOf(files.put).toBeCallableWith('a', new Uint8Array(1))
// @ts-expect-error a file's body is bytes, a stream or a string
files.put('a', 1)
expectTypeOf<StoredFile['body']>().toEqualTypeOf<ReadableStream<Uint8Array>>()
declare const stored: StoredFile
expectTypeOf(stored.json<{ a: 1 }>()).toEqualTypeOf<Promise<{ a: 1 }>>()

// Drivers in src/hooks.ts: a store, or a function of the environment that makes one.
expectTypeOf<DriverInput>().toEqualTypeOf<{ env: Record<string, unknown> }>()
expectTypeOf<DriverSource<KvStore>>().toEqualTypeOf<KvStore | ((input: DriverInput) => KvStore)>()
expectTypeOf<Drivers>().toEqualTypeOf<{
  kv?: DriverSource<KvStore>
  db?: DriverSource<Database>
  files?: DriverSource<FileStore>
  kvs?: Record<string, DriverSource<KvStore>>
  dbs?: Record<string, DriverSource<Database>>
  pubsub?: DriverSource<PubSub>
  queue?: DriverSource<JobQueue>
}>()
export const drivers: Drivers = { db: ({ env }) => (env.DB_URL ? db : db), kvs: { cache: kv } }
// @ts-expect-error a db driver has query and run
export const wrong: Drivers = { db: kv }
expectTypeOf(kvSessionStore).parameter(0).toEqualTypeOf<KvStore>()

// ctx's stores: the built-in interfaces until the app's drivers or `data` options are declared (none here).
expectTypeOf<keyof DataRegistry>().toBeNever()
expectTypeOf<AppKv>().toEqualTypeOf<KvStore>()
expectTypeOf<AppDatabase>().toEqualTypeOf<Database>()
expectTypeOf<ServerAppDatabase>().toEqualTypeOf<AppDatabase>()
expectTypeOf<AppFiles>().toEqualTypeOf<FileStore>()
expectTypeOf<AppKvs>().toEqualTypeOf<Readonly<Record<string, KvStore>>>()
expectTypeOf<AppDbs>().toEqualTypeOf<Readonly<Record<string, Database>>>()
expectTypeOf<RequestContext['kvs']>().toEqualTypeOf<AppKvs>()
declare const ctx: RequestContext
// A named store may not be configured: it is looked up, not assumed.
expectTypeOf(ctx.dbs.reports).toEqualTypeOf<Database | undefined>()
expectTypeOf<ContextStores>().toEqualTypeOf<{
  kv: AppKv
  db: AppDatabase
  files: AppFiles
  kvs: AppKvs
  dbs: AppDbs
}>()
expectTypeOf(contextStores).returns.toEqualTypeOf<ContextStores>()
// @ts-expect-error it takes the app's data, not a single store
contextStores(kv)

// fyrqo/test/drivers: checks any test runner runs, from a function that makes the store under test.
expectTypeOf<Make<KvStore>>().toEqualTypeOf<() => KvStore | Promise<KvStore>>()
expectTypeOf<ConformanceCheck>().toEqualTypeOf<{ name: string; run: () => Promise<void> }>()
expectTypeOf(kvConformance(() => kv, { ttl: false })).toEqualTypeOf<ConformanceCheck[]>()
expectTypeOf<KvConformanceOptions['ttl']>().toEqualTypeOf<number | false | undefined>()
expectTypeOf(databaseConformance(async () => db)).toEqualTypeOf<ConformanceCheck[]>()
expectTypeOf(fileStoreConformance(() => files)).toEqualTypeOf<ConformanceCheck[]>()
// @ts-expect-error a KV check needs a KV store
kvConformance(() => db)
