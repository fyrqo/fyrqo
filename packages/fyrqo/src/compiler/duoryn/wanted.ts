/** What the server is asked to have: its endpoints, pages and hooks on their way through the compiler. */

import type { HookList } from './hooks.ts'
import type { Source } from './links.ts'
import { PAGE_PART_NAME } from './page-part.ts'
import type { Unit } from './unit.ts'

/** The strategies of the islands in `form`. */
export function strategiesIn(form: unknown): string[] {
  if (typeof form !== 'object' || form === null) return []
  const op = Reflect.get(form, 'op')
  const own = op === 'island' ? [String(Reflect.get(form, 'strategy'))] : []
  // A page that is one is on screen from the start.
  if (op === 'part' && Reflect.get(form, 'island')) own.push('load')
  return [...own, ...Object.values(form).flatMap(strategiesIn)]
}

/** An endpoint to compile. */
export interface Wanted {
  readonly unit: Unit
  readonly method: string
  readonly name: string
  /** It is the action of a page. */
  readonly action?: boolean
  /** It is the page behind its action. */
  readonly after?: boolean
  /** Of a page: its layouts, the outermost first. */
  readonly layouts?: readonly Unit[]
  /** It is a hook, which runs before or after all endpoints and pages. */
  readonly hook?: HookList
  /** It is one of `route({ before, after })`, around `method` alone. */
  readonly inner?: boolean
  /** Of a route: the hooks of its layouts and of its own file, from the outside in. */
  readonly asked?: readonly Wanted[]
}

/** The files that a route is made of, each with the name of what it adds: its own first, then its layouts. */
export const filesOf = ({ unit, name, layouts = [] }: Wanted): { unit: Unit; name: string }[] => [
  { unit, name },
  ...layouts.map((of) => ({ unit: of, name: PAGE_PART_NAME })),
]

/** The files of a page: its layouts with the outermost first. */
export interface PageSources {
  readonly page: Source
  readonly layouts: readonly Source[]
}
