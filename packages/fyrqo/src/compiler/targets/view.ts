/** What leads to a part of an object, for code that changes it where it is. */

import type { Place, Value } from './form.ts'

/** A field, an item of a list, a name in a table, or a key of a `Map`. */
export type Key = string | Value | { readonly get: Value }

/** Another name for a part of what is in `place`. */
export interface View {
  readonly name: string
  readonly place: Place
  readonly through: readonly Key[]
}
