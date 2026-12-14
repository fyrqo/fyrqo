/**
 * Leak checks (RFC 0017): run something and dispose of it many times, then see whether the heap kept any of it.
 */
import { heapStats } from 'bun:jsc'

/** How many times each case runs; enough that a few bytes kept per run stand out from the heap's own noise. */
export const RUNS = 10_000
/**
 * The most the heap may grow per run, in bytes, once collected: a run that keeps even one small object (an effect,
 * a listener, a closure: 40 bytes and up) goes over it, while the engine's own caches settle well under it.
 */
export const MAX_GROWTH = 16

/** The most collections `collect` runs while the heap still shrinks. */
const MAX_COLLECTIONS = 20

/**
 * Forces collection, a turn apart (a `WeakRef` made in this turn holds its target until the turn ends), until the
 * heap stops shrinking: garbage left from before (a warm-up, the test before, coverage's own records) collected
 * during a measurement would show as growth below zero and hide what the run kept.
 */
export async function collect(): Promise<void> {
  let size = Number.POSITIVE_INFINITY
  for (let i = 0; i < MAX_COLLECTIONS; i++) {
    await Bun.sleep(0)
    Bun.gc(true)
    const now = heapStats().heapSize
    if (i >= 1 && now >= size) return
    size = now
  }
}

/** Runs `run` `RUNS` times after a warm-up, and gives how many bytes per run the collected heap grew by. */
export async function growth(run: () => unknown, runs = RUNS): Promise<number> {
  // The warm-up: the engine compiles, and caches fill, before the first measurement.
  for (let i = 0; i < runs / 10; i++) await run()
  await collect()
  const before = heapStats().heapSize
  for (let i = 0; i < runs; i++) await run()
  await collect()
  return (heapStats().heapSize - before) / runs
}

/** Whether what `make` gives back is collected once nothing holds it: a `WeakRef` to it is cleared. */
export async function released(make: () => object): Promise<boolean> {
  const ref = new WeakRef(make())
  await collect()
  return ref.deref() === undefined
}
