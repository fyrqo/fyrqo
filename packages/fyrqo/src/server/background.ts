/** Hooks that report (`handleError`, `audit`, `securityReport`): run beside the answer, never changing it. */
import { isThenable } from '#core'
import { waitUntil } from './cache.ts'

/**
 * Runs a hook and gives what it still does to the host (`waitUntil`), which keeps it alive after the answer and waits
 * for it at a stop. What it throws or rejects with goes to `failed`. A query that starts when awaited is awaited too.
 */
export function inBackground(
  platform: unknown,
  hook: () => unknown,
  failed: (error: unknown) => void,
): void {
  try {
    const out = hook()
    if (isThenable(out)) waitUntil(platform, Promise.resolve(out).catch(failed))
  } catch (e) {
    failed(e)
  }
}
