/**
 * What the drivers share: how the KV stores keep a value and its expiry (JSON text, and a time in milliseconds), and
 * how a stored file is read.
 */

import type { StoredFile } from './types.ts'

/** A value as JSON text; one that has none (a function, `undefined`) is refused. */
export const encode = (value: unknown): string => {
  const text = JSON.stringify(value)
  if (text === undefined) throw new Error('ctx.kv: the value is not JSON-serializable')
  return text
}

/** When a value set now with `ttl` seconds expires, or `null` for never. */
export const expiresAt = (ttl: number | undefined): number | null =>
  ttl !== undefined && Number.isFinite(ttl) && ttl > 0 ? Date.now() + ttl * 1000 : null

/** Whether a value with this expiry is gone. */
export const expired = (expires: number | null): boolean =>
  expires !== null && expires <= Date.now()

/**
 * Values in memory that expire. Each write also looks at two old ones, so those that nobody reads again go too,
 * without a timer.
 */
export class Expiring<V> {
  readonly #kept = new Map<string, { value: V; expires: number | null }>()
  #sweep = this.#kept.entries()

  get(key: string): V | undefined {
    const e = this.#kept.get(key)
    if (e && expired(e.expires)) {
      this.#kept.delete(key)
      return undefined
    }
    return e?.value
  }

  /** `ttl`: seconds. */
  set(key: string, value: V, ttl: number | undefined): void {
    // Faster than values come.
    for (let n = 0; n < 2; n++) {
      const item = this.#sweep.next()
      if (item.done) this.#sweep = this.#kept.entries()
      else if (expired(item.value[1].expires)) this.#kept.delete(item.value[0])
    }
    this.#kept.set(key, { value, expires: expiresAt(ttl) })
  }

  delete(key: string): void {
    this.#kept.delete(key)
  }
}

/** `text()` and `json()` over a file's body stream. */
export function readers(body: ReadableStream<Uint8Array>): Pick<StoredFile, 'text' | 'json'> {
  return {
    text: () => new Response(body).text(),
    json: <T>() => new Response(body).json() as Promise<T>,
  }
}
