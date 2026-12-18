import type { KvStore } from 'fyrqo/server'

/** Request scratch space for the example. A driver can instead use the bindings passed to this factory. */
export function scratch(): KvStore {
  const entries = new Map<string, { value: string; until: number }>()
  return {
    async get(key) {
      const entry = entries.get(key)
      if (!entry) return null
      if (entry.until > Date.now()) return JSON.parse(entry.value)
      entries.delete(key)
      return null
    },
    async set(key, value, options) {
      const text = JSON.stringify(value)
      if (text === undefined) throw new TypeError('Expected JSON')
      entries.set(key, { value: text, until: Date.now() + 1000 * (options?.ttl ?? Infinity) })
    },
    async delete(key) {
      entries.delete(key)
    },
  }
}
