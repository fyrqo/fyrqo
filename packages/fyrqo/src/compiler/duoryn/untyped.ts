/** JSON without a type that an object of `bindings` gave: it is passed on, and code may ask whether there is any. */

import type { Value } from '../targets/form.ts'
import { type Empty, JSON_TEXT, maybe, present, type Type } from '../targets/types.ts'
import type { Code } from './code.ts'
import type { Printer } from './print.ts'

export const isUntyped = (type: Type): boolean => present(type).is === 'json'

/** What `write` gives for `value`, which nothing but a test looks at. */
export const asked = (p: Printer, value: Value, write: () => Code): Code =>
  value.op === 'name' || value.op === 'bound' ? p.shows(true, write) : write()

/** `order === null` and `order === undefined`, or `order == null` when `loose`. */
export function untypedIs(p: Printer, value: Code, empty: Empty, loose: boolean): string {
  if (value.type.is !== 'maybe')
    return empty === 'undefined' ? 'false' : `(${value.code} == "null")`
  if (!loose && empty === 'undefined') return `${value.code}.isNone()`
  return p.which(value, ({ code }) => `(${code} == "null")`, String(loose))
}

/** The variable `own` for the JSON of such a call. `raw`: what the package gave, which is empty for `undefined`. */
export function heldUntyped(p: Printer, own: string, raw: string, json: string) {
  const code: Code = { code: own, type: maybe(JSON_TEXT, 'undefined') }
  return { code, line: `let ${own} = if ${raw} == "" { None<Text>() } else { Some(${json}) }` }
}
