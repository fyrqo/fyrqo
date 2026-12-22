/** Serialize a read, decision and write for a driver without serializing unrelated visitors. */
const queues = new WeakMap<object, Map<string, Promise<void>>>()

export async function keyedWrite<T>(
  driver: object,
  key: string,
  run: () => Promise<T>,
): Promise<T> {
  let pending = queues.get(driver)
  if (!pending) {
    pending = new Map()
    queues.set(driver, pending)
  }
  const previous = pending.get(key)
  let resolve: (() => void) | undefined
  const next = new Promise<void>((done) => {
    resolve = done
  })
  pending.set(key, next)
  try {
    if (previous) await previous
    return await run()
  } finally {
    if (pending.get(key) === next) pending.delete(key)
    resolve?.()
  }
}
