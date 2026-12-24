/**
 * Storage drivers. Every method may be sync or async. The built-in ones swallow their failures (quota, private
 * mode); a store reports a custom driver's, thrown or rejected, to the page's `error` event.
 */
export interface StorageDriver {
  get(key: string): unknown | Promise<unknown>
  set(key: string, value: unknown): void | Promise<void>
  remove(key: string): void | Promise<void>
}

export type StorageKind = 'local' | 'session' | 'indexeddb' | 'memory'

/** In-memory storage (also the fallback when browser storage is unavailable). */
export function memoryStorage(): StorageDriver {
  const map = new Map<string, unknown>()
  return {
    get: (key) => map.get(key),
    set: (key, value) => {
      map.set(key, value)
    },
    remove: (key) => {
      map.delete(key)
    },
  }
}

/** `localStorage` / `sessionStorage`, JSON-encoded. */
export function webStorage(kind: 'local' | 'session'): StorageDriver {
  let area: Storage | undefined
  try {
    area = kind === 'local' ? globalThis.localStorage : globalThis.sessionStorage
  } catch {
    // The browser does not let the page have one.
  }
  if (!area) return memoryStorage()
  const s = area
  return {
    get(key) {
      try {
        const raw = s.getItem(key)
        return raw === null ? undefined : JSON.parse(raw)
      } catch {
        return undefined
      }
    },
    set(key, value) {
      try {
        s.setItem(key, JSON.stringify(value))
      } catch {
        // Quota exceeded or storage disabled: keep running in memory.
      }
    },
    remove(key) {
      try {
        s.removeItem(key)
      } catch {
        // Ignore.
      }
    },
  }
}

/** IndexedDB key-value storage (database `fyrqo`, object store `kv`). Values are structured-cloned. */
export function indexedDBStorage(dbName = 'fyrqo'): StorageDriver {
  if (typeof indexedDB === 'undefined') return memoryStorage()
  let db: Promise<IDBDatabase> | undefined
  const open = (): Promise<IDBDatabase> => {
    if (db) return db
    const connection = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1)
      req.onupgradeneeded = () => req.result.createObjectStore('kv')
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const handle = req.result
        handle.onclose = handle.onversionchange = () => {
          if (db === connection) db = undefined
          handle.close()
        }
        resolve(handle)
      }
    })
    db = connection
    return connection
  }
  const run = async <T>(
    mode: IDBTransactionMode,
    fn: (store: IDBObjectStore) => IDBRequest<T>,
    retry = true,
  ): Promise<T> => {
    const connection = open()
    let tx: IDBTransaction
    try {
      tx = (await connection).transaction('kv', mode)
    } catch (error) {
      if (db === connection) db = undefined
      // No transaction started. Reopen once if this handle was closed in another tab.
      if (retry && error instanceof Error && error.name === 'InvalidStateError')
        return run(mode, fn, false)
      throw error
    }
    return new Promise<T>((resolve, reject) => {
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
      const req = fn(tx.objectStore('kv'))
      tx.oncomplete = () => resolve(req.result)
    })
  }
  return {
    get: (key) => run('readonly', (s) => s.get(key)),
    set: async (key, value) => {
      await run('readwrite', (s) => s.put(value, key))
    },
    remove: async (key) => {
      await run('readwrite', (s) => s.delete(key))
    },
  }
}

const shared = new Map<string, StorageDriver>()

/** Resolves a storage kind to a (shared) driver. */
export function resolveStorage(storage: StorageKind | StorageDriver | undefined): StorageDriver {
  if (storage && typeof storage === 'object') return storage
  const kind = storage ?? 'local'
  let driver = shared.get(kind)
  if (!driver) {
    driver =
      kind === 'indexeddb'
        ? indexedDBStorage()
        : kind === 'memory'
          ? memoryStorage()
          : webStorage(kind)
    shared.set(kind, driver)
  }
  return driver
}
