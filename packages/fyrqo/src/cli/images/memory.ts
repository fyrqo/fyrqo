import { freemem } from 'node:os'
import { IMAGE_WORKER_BYTES, IMAGE_WORKER_PIXEL_BYTES } from '#config/defaults/media'
import { hostCapacity } from '../resource-host.ts'

/** The memory this process can still take: the machine's, or less in a container with a limit. */
export function freeMemory(root: string): number {
  const { memory, memoryFree = memory } = hostCapacity(root)
  // macOS counts what it keeps only in case it is asked for again as used, so nearly nothing looks free there.
  return Math.min(process.platform === 'darwin' ? memory / 2 : freemem(), memoryFree)
}

const gb = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`

/**
 * How many pictures are encoded at once: `jobs`, or the number that `free` bytes hold, and one at least. `pixels`: the
 * size of each picture. Most of what a worker takes is the picture itself, in several copies. `note` is for the log.
 */
export function atOnce(
  pixels: readonly number[],
  jobs: number,
  free: number,
): { jobs: number; note: string } {
  const largest = pixels.reduce((a, b) => Math.max(a, b), 0)
  const need = IMAGE_WORKER_BYTES + largest * IMAGE_WORKER_PIXEL_BYTES
  const fit = Math.max(1, Math.min(jobs, Math.floor(free / need)))
  const why = `one of ${(largest / 1e6).toFixed(1)} megapixels takes ${gb(need)}, and ${gb(free)} is free`
  if (need > free)
    return { jobs: fit, note: `, one at a time. This can end for lack of memory: ${why}` }
  if (fit >= Math.min(jobs, pixels.length)) return { jobs: fit, note: '' }
  return {
    jobs: fit,
    note: `, ${fit} picture${fit === 1 ? '' : 's'} at a time: ${why} (images.jobs)`,
  }
}
