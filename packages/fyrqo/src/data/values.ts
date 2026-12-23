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

/** `text()` and `json()` over a file's body stream. */
export function readers(body: ReadableStream<Uint8Array>): Pick<StoredFile, 'text' | 'json'> {
  return {
    text: () => new Response(body).text(),
    json: <T>() => new Response(body).json() as Promise<T>,
  }
}
