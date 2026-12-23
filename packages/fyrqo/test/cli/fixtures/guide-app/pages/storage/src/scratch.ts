import type { KvStore } from 'fyrqo/server'

const values = new Map<string, string>()

/** The TypeScript twin of the crate's `scratch`. */
export const scratch: KvStore = {
  get: async (key) => JSON.parse(values.get(key) ?? 'null'),
  set: async (key, value) => void values.set(key, JSON.stringify(value)),
  delete: async (key) => void values.delete(key),
}
