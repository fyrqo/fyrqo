/**
 * What the drivers share: how the KV stores keep a value and its expiry (JSON text, and a time in milliseconds), and
 * how a stored file is read.
 */

import type { StoredFile } from './types.ts'

/** The value of `key` as JSON text; one that has none (a function, `undefined`) is refused. */
export const encode = (key: string, value: unknown): string => {
  const text = JSON.stringify(value)
  if (text === undefined)
    throw new Error(`ctx.kv.set(${JSON.stringify(key)}): the value is not JSON-serializable`)
  return text
}

/** When a value set now with `ttl` seconds expires, or `null` for never. */
export const expiresAt = (ttl: number | undefined): number | null =>
  ttl !== undefined && Number.isFinite(ttl) && ttl > 0 ? Date.now() + ttl * 1000 : null

/** Whether a value with this expiry is gone. */
export const expired = (expires: number | null): boolean =>
  expires !== null && expires <= Date.now()

/** What a collection keeps at most. Past it, the oldest values go first. */
export interface Room<V> {
  entries: number
  /** Of the keys and the values. */
  bytes: number
  bytesOf(value: V): number
  /** Called once, when the first value has to go. */
  full(): void
}

/** The room for keys that begin with `prefix`, where clients choose them: any number of them can come. */
export interface ClientKeys extends Room<string> {
  prefix: string
}

/**
 * Values in memory that expire. Each write also looks at two old ones, so those that nobody reads again go too,
 * without a timer.
 */
export class Expiring<V> {
  readonly #room: Room<V> | undefined
  readonly #kept = new Map<string, { value: V; expires: number | null }>()
  #sweep = this.#kept.entries()
  /** With a `room`: the next to go, and how much there is. */
  #oldest = this.#kept.keys()
  #bytes = 0
  #told = false

  constructor(room?: Room<V>) {
    this.#room = room
  }

  get(key: string): V | undefined {
    const e = this.#kept.get(key)
    if (e && expired(e.expires)) {
      this.delete(key)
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
      else if (expired(item.value[1].expires)) this.delete(item.value[0])
    }
    const room = this.#room
    if (room && !this.#makeRoom(room, key, value)) return
    this.#kept.set(key, { value, expires: expiresAt(ttl) })
  }

  delete(key: string): void {
    const e = this.#room && this.#kept.get(key)
    if (e && this.#room) this.#bytes -= key.length + this.#room.bytesOf(e.value)
    this.#kept.delete(key)
  }

  /** Drops the oldest values until `value` fits; `false` when it never does. */
  #makeRoom(room: Room<V>, key: string, value: V): boolean {
    // Written again, it is the newest.
    this.delete(key)
    const bytes = key.length + room.bytesOf(value)
    const fits = bytes <= room.bytes
    let full = !fits
    while (fits && (this.#kept.size >= room.entries || this.#bytes + bytes > room.bytes)) {
      full = true
      const oldest = this.#oldest.next()
      if (oldest.done) this.#oldest = this.#kept.keys()
      else this.delete(oldest.value)
    }
    if (fits) this.#bytes += bytes
    if (full && !this.#told) room.full()
    this.#told ||= full
    return fits
  }
}

/** `text()` and `json()` over a file's body stream. */
export function readers(body: ReadableStream<Uint8Array>): Pick<StoredFile, 'text' | 'json'> {
  return {
    text: () => new Response(body).text(),
    json: <T>() => new Response(body).json() as Promise<T>,
  }
}
