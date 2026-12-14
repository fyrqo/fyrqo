import { memoryUsage, resourceUsage } from 'node:process'
import type { MemoryReading } from '../profile.ts'

/** The process's memory, from `node:process` (Node, and Bun's implementation of it). */
export function processReading(): MemoryReading {
  const m = memoryUsage()
  return {
    rss: m.rss,
    // `maxRSS` is in kilobytes.
    peakRss: resourceUsage().maxRSS * 1024,
    heapUsed: m.heapUsed,
    heapTotal: m.heapTotal,
    external: m.external,
  }
}
