/** Which files have something to do with what a browser brings to life. */
import { COMPONENT_CALLS } from '../rust/emit.ts'
import type { Source } from './links.ts'

export const STORES_FROM = 'fyrqo/store'

const forIslands = new WeakMap<Source, boolean>()

/** What a file takes of Fyrqo for signals, effects and stores. */
export const isReactive = (from: string, name = ''): boolean =>
  from === STORES_FROM ? name === 'useStore' : from === 'fyrqo' && COMPONENT_CALLS.has(name)

/**
 * Whether the functions of a file have a form of their own for what an island draws: those that may give HTML, or make
 * signals and read stores for it, and those that call some of another file.
 */
export function drawsHtml(source: Source): boolean {
  const known = forIslands.get(source)
  if (known !== undefined) return known
  const seen = new Set([source])
  // Files may import each other.
  for (const { file, scan, loads } of seen) {
    const taken = [...scan.imports.values()]
    if (file.endsWith('x') || taken.some((of) => isReactive(of.source, of.imported))) {
      forIslands.set(source, true)
      return true
    }
    for (const of of loads.values()) if ('scan' in of) seen.add(of)
  }
  forIslands.set(source, false)
  return false
}
