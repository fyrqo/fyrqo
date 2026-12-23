import type { KvStore } from 'fyrqo/server'
import { createClient } from 'redis'

export function redisKv(url: string): KvStore {
  const redis = createClient({ url }).on('error', (e) => console.error('[redis]', e))
  return {
    async get<T>(key: string) {
      const text = await redis.get(key)
      return text === null ? null : (JSON.parse(text) as T)
    },
    async set(key, value, { ttl } = {}) {
      const text = JSON.stringify(value)
      if (text === undefined) throw new TypeError(`${key} is not JSON`)
      await redis.set(key, text, ttl ? { EX: ttl } : {})
    },
    async delete(key) {
      await redis.del(key)
    },
  }
}
