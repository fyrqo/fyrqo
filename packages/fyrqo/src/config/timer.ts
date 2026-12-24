/** The longest wait a host's `setTimeout` knows (ms, 24.8 days). A longer one ends at once. */
const LONGEST = 2 ** 31 - 1

/**
 * `setTimeout` for a wait of any length, `Infinity` too; gives back how to cancel it. `alive: false`: the wait does not
 * keep the process running, where the host can say so.
 */
export function startTimer(ms: number, run: () => void, alive = true): () => void {
  let id: ReturnType<typeof setTimeout>
  let left = ms
  const next = (): void => {
    const step = Math.min(left, LONGEST)
    left -= step
    id = setTimeout(left > 0 ? next : run, step)
    const handle: unknown = id
    if (alive || typeof handle !== 'object' || handle === null || !('unref' in handle)) return
    if (typeof handle.unref === 'function') handle.unref()
  }
  next()
  return () => clearTimeout(id)
}
