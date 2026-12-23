import { resolve } from 'node:path'
import type { RustDriver } from '#compiler/rust'
import { DATA_FILES_DIR, SQLITE_PATH } from '#config/defaults'
import { isRustFactory } from '#config/guards'
import type { DataOptions, DriverOptions } from '#data'

/** A native driver is a factory in a linked crate. Runtime secrets belong to the factory, never to build output. */
interface Native {
  driver: { rust: string }
  path?: never
  binding?: never
}
type Store = DriverOptions | Native
export interface DataConfig {
  kv?: Store
  db?: Store
  files?: Store
  kvs?: Record<string, Store>
  dbs?: Record<string, Store>
}

const native = (o: Store): o is Native => typeof o.driver === 'object'

/**
 * Keep native factories out of the shared JSON. The Rust host only configures the remaining built-in stores. Paths stay
 * as they are written: a built server opens them in the folder it is started in.
 */
export function resolveData(config: DataConfig | undefined): {
  data?: DataOptions
  rustDrivers?: RustDriver[]
} {
  if (!config) return {}
  const data: DataOptions = {}
  const rustDrivers: RustDriver[] = []
  const maker = (o: Native, where: string) => {
    if (o.path !== undefined || o.binding !== undefined || !isRustFactory(o.driver.rust)) {
      throw new Error(
        `[fyrqo] data.${where}: supply { driver: { rust: 'my_store::driver' } } with no path or binding.`,
      )
    }
    return o.driver.rust
  }
  for (const store of ['kv', 'db', 'files'] as const) {
    const o = config[store]
    if (!o) continue
    if (native(o)) rustDrivers.push({ store, maker: maker(o, store) })
    else
      data[store] =
        store === 'files' && o.driver === 'fs' ? { ...o, path: o.path ?? DATA_FILES_DIR } : o
  }
  for (const store of ['kvs', 'dbs'] as const) {
    const stores = config[store]
    if (!stores) continue
    const mapped = Object.entries(stores).flatMap(([name, o]) => {
      if (!native(o)) return [[name, o] as const]
      rustDrivers.push({ store, name, maker: maker(o, `${store}.${name}`) })
      return []
    })
    if (mapped.length) data[store] = Object.fromEntries(mapped)
  }
  return { data, ...(rustDrivers.length ? { rustDrivers } : {}) }
}

/** The stores with their files in the app's folder, for a server that may run in another one (`fyrqo dev`, a test). */
export function dataIn(root: string, data: DataOptions): DataOptions {
  const local = (o: DriverOptions): DriverOptions =>
    o.path && o.path !== SQLITE_PATH && !o.path.startsWith('file:')
      ? { ...o, path: resolve(root, o.path) }
      : o
  const { kv, db, files, kvs, dbs } = data
  const all = (stores: Readonly<Record<string, DriverOptions>>) =>
    Object.fromEntries(Object.entries(stores).map(([name, o]) => [name, local(o)]))
  return {
    ...(kv ? { kv: local(kv) } : {}),
    ...(db ? { db: local(db) } : {}),
    ...(files ? { files: local(files) } : {}),
    ...(kvs ? { kvs: all(kvs) } : {}),
    ...(dbs ? { dbs: all(dbs) } : {}),
  }
}

/** Type generation needs all the names, including stores whose implementations are provided only in Rust. */
export function dataForTypes(config: {
  app: { data?: DataOptions }
  rustDrivers?: readonly RustDriver[]
}): DataConfig | undefined {
  if (!config.rustDrivers) return config.app.data
  const data: DataConfig = { ...config.app.data }
  for (const driver of config.rustDrivers) {
    if ('name' in driver)
      data[driver.store] = {
        ...data[driver.store],
        [driver.name]: { driver: { rust: driver.maker } },
      }
  }
  return data
}

/**
 * The TS side of a Rust build is used by development, prerendering and tools. A missing native
 * counterpart must fail on access, especially for KV where silent memory fallback loses writes.
 */
export function driverSource(drivers: readonly RustDriver[] | undefined, hooks: boolean): string {
  const source = hooks ? 'hooks.drivers' : 'undefined'
  if (!drivers?.length) return `export const drivers = ${source}`
  const plain: string[] = []
  const named: { dbs: string[]; kvs: string[] } = { dbs: [], kvs: [] }
  for (const d of drivers) {
    if ('name' in d) {
      const name = JSON.stringify(d.name)
      named[d.store].push(
        `[${name}]: configured?.${d.store}?.[${name}] ?? missing(${JSON.stringify(`${d.store}.${d.name}`)})`,
      )
    } else plain.push(`${d.store}: configured?.${d.store} ?? missing("${d.store}")`)
  }
  for (const store of ['dbs', 'kvs'] as const) {
    if (named[store].length)
      plain.push(`${store}: { ...configured?.${store}, ${named[store].join(', ')} }`)
  }
  return `const configured = ${source}
const missing = slot => () => { throw new Error('[fyrqo] data.' + slot + ' has a Rust factory only. Supply drivers.' + slot + ' in your hooks file to use this store in development or the TypeScript server.') }
export const drivers = { ...configured, ${plain.join(', ')} }`
}
