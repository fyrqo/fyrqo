/** What the program in front of the JavaScript has counted (`server.metrics`): it writes that to a file for each scrape. */
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DUORYN_COUNTED } from '#config/defaults-duoryn'
import { type Counts, IN_FLIGHT, readCounts } from '../counts.ts'

/** Before those of the program, which are named after the time. */
const OF_STARTER = `${DUORYN_COUNTED}0`

/**
 * The counts in `folder`, added up: one that started again has a file of its own, so no count goes back. Only the last
 * one can have requests now.
 */
export function frontCounts(folder: string): Counts {
  const all: Counts = {}
  const files = readdirSync(folder).filter((name) => name.startsWith(DUORYN_COUNTED))
  for (const file of files.sort()) {
    const { [IN_FLIGHT]: now = 0, ...counts } = readCounts(readFileSync(join(folder, file), 'utf8'))
    for (const [name, n] of Object.entries(counts)) all[name] = (all[name] ?? 0) + n
    all[IN_FLIGHT] = now
  }
  return all
}

/** Adds what the server that starts the program has counted itself. No reader sees half of the file. */
export function countHere(folder: string, counts: Counts): void {
  const unfinished = join(folder, 'counting')
  writeFileSync(unfinished, JSON.stringify(counts))
  renameSync(unfinished, join(folder, OF_STARTER))
}
