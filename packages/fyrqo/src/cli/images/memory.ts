import { freemem } from 'node:os'
import { IMAGE_WORKER_BYTES, IMAGE_WORKER_PIXEL_BYTES } from '#config/defaults/media'
import { hostCapacity } from '../resource-host.ts'

/** The memory this process can still take: the machine's, or less in a container with a limit. */
export function freeMemory(root: string): number {
  const { memory, memoryFree = memory } = hostCapacity(root)
  // macOS counts what it keeps only in case it is asked for again as used, so nearly nothing looks free there.
  return Math.min(process.platform === 'darwin' ? memory / 2 : freemem(), memoryFree)
}

/** What a worker takes for a picture with so many `pixels`, when the widest file made of it has `widest`. */
export const memoryFor = (pixels: number, widest: number): number =>
  // The encoders need twice as much for a pixel as the steps before them.
  IMAGE_WORKER_BYTES + (pixels + 2 * widest) * IMAGE_WORKER_PIXEL_BYTES

const gb = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`

/** What the log says when the `free` memory does not hold as many of these pictures at once as there are `jobs`. */
export function memoryNote(
  pictures: readonly { pixels: number; memory: number }[],
  jobs: number,
  free: number,
): string {
  const bySize = [...pictures].sort((a, b) => b.memory - a.memory)
  const [largest] = bySize
  const all = bySize.slice(0, jobs).reduce((sum, { memory }) => sum + memory, 0)
  if (!largest || all <= free) return ''
  const why = `one of ${(largest.pixels / 1e6).toFixed(1)} megapixels takes ${gb(largest.memory)}, and ${gb(free)} is free`
  return largest.memory > free
    ? `. This can end for lack of memory: ${why}`
    : `, as many at once as the free memory holds: ${why} (images.jobs)`
}
