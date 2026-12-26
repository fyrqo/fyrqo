/**
 * The stores as `ctx` types them: `ctx.db` by the type of the app's driver (`drivers` in src/hooks.ts, written down
 * by `fyrqo sync`), the named stores by name. The stores are made from the same `drivers` the types are read from;
 * each is checked to be a store before it is handed out as that type.
 */
import { hasMethods } from '#config/guards'
import { checksOnAccess } from '#data'
import type { AppDatabase, AppDbs, AppFiles, AppKv, AppKvs } from './types.ts'

const isKv = (v: unknown): v is AppKv => hasMethods(v, 'get', 'set', 'delete')
const isDb = (v: unknown): v is AppDatabase => hasMethods(v, 'query', 'run')
const isFiles = (v: unknown): v is AppFiles => hasMethods(v, 'get', 'put', 'delete', 'list')
const isKvs = (v: unknown): v is AppKvs =>
  typeof v === 'object' &&
  v !== null &&
  (checksOnAccess(v, 'kvs') || Object.values(v).every((s) => hasMethods(s, 'get', 'set', 'delete')))
const isDbs = (v: unknown): v is AppDbs =>
  typeof v === 'object' &&
  v !== null &&
  (checksOnAccess(v, 'dbs') || Object.values(v).every((s) => hasMethods(s, 'query', 'run')))

/** What a request's or a job's context holds of the app's stores. */
export interface ContextStores {
  kv: AppKv
  db: AppDatabase
  files: AppFiles
  kvs: AppKvs
  dbs: AppDbs
}

/** The stores that the last context of an app got, looked at already. */
const checked = new WeakMap<object, ContextStores>()

/** The app's stores for a context (a driver made on first use is made now). */
export function contextStores(
  data: { readonly [K in keyof ContextStores]: unknown },
): ContextStores {
  const { kv, db, files, kvs, dbs } = data
  const last = checked.get(data)
  if (last && last.kv === kv && last.db === db && last.files === files)
    if (last.kvs === kvs && last.dbs === dbs) return last
  if (isKv(kv) && isDb(db) && isFiles(files) && isKvs(kvs) && isDbs(dbs)) {
    const stores = { kv, db, files, kvs, dbs }
    checked.set(data, stores)
    return stores
  }
  throw new TypeError('[fyrqo] a data store lost its methods')
}
