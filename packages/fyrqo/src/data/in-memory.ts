/** Which stores end with the process. */
import { SQLITE_PATH } from '#config/defaults'
import type { KvStore } from './types.ts'

const memories = new WeakSet<object>()

/** Notes that `kv` is in this process's memory. */
export const keptInMemory = (kv: KvStore): KvStore => {
  memories.add(kv)
  return kv
}

/** Whether `kv` is in this process's memory: a restart empties it, and no other process sees it. */
export const inMemory = (kv: object): boolean => memories.has(kv)

/** Whether SQLite keeps the database at `path` in memory. */
export const sqliteInMemory = (path: string): boolean =>
  !path ||
  path === SQLITE_PATH ||
  path.startsWith('file::memory:') ||
  /[?&]mode=memory(?:&|$)/.test(path)
