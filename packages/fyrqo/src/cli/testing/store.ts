import { STORES_KEY } from '#config/keys'
import type { StorageDriver } from '#store'
import { memoryStorage, type Store, type StoreDefinition, type StoreMeta, useStore } from '#store'

export interface TestStoreOptions {
  /** Field values to start from (after `setup`, as if the visitor had set them). */
  initial?: Record<string, unknown>
  /** A server snapshot, as a page would carry it (`{ [storeId]: { field: value } }` is built from this). */
  server?: Record<string, unknown>
  /** For a persisted store: where it reads and writes. Default: fresh memory storage. */
  storage?: StorageDriver
}

const STORES = STORES_KEY

/**
 * A fresh instance of a store, as the browser creates it: nothing is shared with other tests or other calls.
 * `const cart = testStore(cartStore, { initial: { items: [] } })`.
 */
export function testStore<T extends object>(
  def: StoreDefinition<T, boolean>,
  options: TestStoreOptions = {},
): Store<T> {
  // A registry of its own: the instance is new, and server state is only what the test gave.
  Reflect.set(globalThis, STORES, {
    stores: new Map(),
    serverState: options.server ? { [def.id]: options.server } : {},
  })
  const persist = def.options.persist
  // A definition of its own: in a test every member is there, `$patch` included, even for a read-only store.
  const isolated: StoreDefinition<T> = {
    id: def.id,
    setup: def.setup,
    options: persist
      ? {
          ...def.options,
          persist: {
            ...(persist === true ? {} : persist),
            storage: options.storage ?? memoryStorage(),
          },
        }
      : def.options,
  }
  const store = useStore(isolated)
  const meta: StoreMeta = store
  if (options.initial) meta.$patch(options.initial)
  // The next `useStore` (the code under test) gets this instance.
  return store
}
