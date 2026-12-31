import { parseSync } from 'oxc-parser'
import { findIslands, nameDefault, ownName } from './islands.ts'
import type { ReactiveLookup } from './reactive-imports.ts'
import { clientOnly, isRouteModule } from './routes.ts'

export interface IslandCause {
  /** The component, or `default` for a default export that has no name. */
  component: string
  /** What makes it an island, as the file says it: `onClick`, `signal()`, `useCart()`, `'use island'`. */
  by: string
  line: number
}

/** Why the components of a module are islands, with the lines of the file as it is on the disk. */
export function islandCauses(
  source: string,
  file: string,
  reactive?: ReactiveLookup,
): IslandCause[] {
  let { program } = parseSync(file, source)
  const clientPage = isRouteModule(file) && clientOnly(program)
  // The name it gives stands on the line of the export.
  const text = clientPage ? source : nameDefault(program, source)
  if (text !== source) program = parseSync(file, text).program
  return findIslands(program, text, { clientPage, file, reactive }).sites.map((site) => ({
    component: ownName(site.name),
    by: site.cause.by,
    line: text.slice(0, site.cause.at).split('\n').length,
  }))
}
