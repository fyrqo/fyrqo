/**
 * Leak checks (RFC 0017): run something and dispose of it many times, then see whether the heap kept any of it.
 */
import { heapStats } from 'bun:jsc'

/** How many times each case runs; enough that one object kept per run stands out from the engine's own caches. */
export const RUNS = 10_000
/**
 * The most live objects the heap may gain per run, once collected: a run that keeps even one (an effect, a listener,
 * a closure) gains 1, while the engine's own caches settle near 0.03. Objects, not bytes: the heap's size also
 * moves with memory the engine frees on its own (compiled code, and coverage's records under `--coverage`), which
 * once showed a run that kept 10,000 objects as a heap 27 KB smaller.
 */
export const MAX_GROWTH = 0.5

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
    const now = heapStats().objectCount
    if (i >= 1 && now >= size) return
    size = now
  }
}

/**
 * Runs `run` `RUNS` times after a warm-up, and gives how many live objects per run the collected heap gained. When that
 * is a leak it counts once more: what is kept grows by as much in every round, and what the collector only had not
 * reached yet does not.
 */
export async function growth(run: () => unknown, runs = RUNS): Promise<number> {
  // The warm-up: the engine compiles, and caches fill, before the first measurement.
  for (let i = 0; i < runs / 10; i++) await run()
  const first = await round(run, runs)
  return first < MAX_GROWTH ? first : Math.min(first, await round(run, runs))
}

async function round(run: () => unknown, runs: number): Promise<number> {
  await collect()
  const before = heapStats().objectCount
  for (let i = 0; i < runs; i++) await run()
  await collect()
  return (heapStats().objectCount - before) / runs
}

/** Whether what `make` gives back is collected once nothing holds it: a `WeakRef` to it is cleared. */
export async function released(make: () => object): Promise<boolean> {
  const ref = new WeakRef(make())
  await collect()
  return ref.deref() === undefined
}
