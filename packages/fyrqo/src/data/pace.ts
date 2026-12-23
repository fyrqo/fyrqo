/**
 * Workers KV takes one write (or delete) per second to a key and refuses the others, with "429 Too Many Requests" as
 * the error's message. What must be written comes again a second later; what need not is left out.
 */
import { CACHE_WRITE_INTERVAL, KV_WRITE_TRIES } from '#config/defaults'

/** Whether a store refused a write because the last one to that key was less than a second ago. */
export function tooSoon(error: unknown): boolean {
  if (/\b429\b/.test(String(error))) return true
  return error instanceof Error && error.cause !== undefined && tooSoon(error.cause)
}

/** Runs `write`, and again a second later when the store refuses it as too soon. */
export async function paced<T>(write: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await write()
    } catch (e) {
      if (tries >= KV_WRITE_TRIES || !tooSoon(e)) throw e
    }
    await new Promise((next) => setTimeout(next, CACHE_WRITE_INTERVAL))
  }
}
