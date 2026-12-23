/** `redis` (node-redis) as far as the guide uses it. */
export interface RedisClient {
  on(event: 'error', listener: (error: unknown) => void): RedisClient
  connect(): Promise<RedisClient>
  duplicate(): RedisClient
  quit(): Promise<unknown>
  get(key: string): Promise<string | null>
  set(key: string, value: string, options?: { EX?: number }): Promise<unknown>
  del(key: string): Promise<number>
  keys(pattern: string): Promise<string[]>
  publish(topic: string, message: string): Promise<number>
  subscribe(topic: string, listener: (message: string) => void): Promise<void>
  unsubscribe(topic: string, listener: (message: string) => void): Promise<void>
}
export function createClient(options: { url: string }): RedisClient
