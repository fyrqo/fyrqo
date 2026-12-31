/**
 * Records that carry their JSON. An object from another server, from an object of `bindings` or from the body of a
 * request may have more fields than its type says, or have them in another order, and `json(user)` sends them all. So a
 * record that is shown as JSON anywhere has a field more: the text of the JSON that it was made of. That stays with it
 * in a list, through a function, a `filter` and a `sort`, and as the prop of an island. It is empty in one that the
 * program made, whose fields are all that there is.
 */

import { mayLack, missing, present, type RecordType, type Type } from '../targets/types.ts'
import type { Code } from './code.ts'
import { jsonFieldsOf, jsonOfItem, type NamedField } from './json.ts'
import { text } from './names.ts'
import { made, originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { CARRIED, fieldName, widens } from './record-types.ts'
import { DUORYN } from './rules.ts'

/** The records in a type that JSON shows with the names of their fields. */
export function recordsIn(type: Type, out = new Set<Type>()): readonly RecordType[] {
  if (out.has(type)) return []
  out.add(type)
  if (type.is !== 'record') return 'of' in type ? recordsIn(type.of, out) : []
  const inside = [...type.fields.values()].flatMap((of) => recordsIn(of, out))
  return type.tuple ? inside : [type, ...inside]
}

/** Whether all that is in `code` is in its fields: the program made it, and not of an object that carries more. */
export const isPlainly = (p: Printer, code: Code): boolean =>
  made(code) && !recordsIn(code.type).some((one) => p.around.carried(one))

const written = (code: string): string => `${CARRIED}: ${code}`

/** What a record carries that the program made. */
export const NO_MORE = written('""')

/** What a record of the type `to` carries that is made of the variable `from`, a record of another type. */
export function handedOver(p: Printer, from: Code, type: RecordType, to: RecordType): string[] {
  if (!p.around.carried(to)) return []
  const isAll = widens(type, to)
  if (isAll && p.around.carried(type)) return [written(`${from.code}.${CARRIED}`)]
  return [written(isAll && made(from) ? '""' : jsonOfItem(p, from))]
}

/**
 * What `{ a, ...rest } = from` carries. An object from outside may have fields that its type does not say: they are in
 * `rest`, and in the JSON that `from` was made of.
 */
export function withoutFields(
  p: Printer,
  from: Code,
  type: RecordType,
  rest: RecordType,
  names: readonly string[],
): string[] {
  if (made(from) && !p.around.carried(type)) return p.around.carried(rest) ? [NO_MORE] : []
  // The module is written once more, where both carry their JSON.
  const open = [type, rest].filter((one) => !p.around.carried(one))
  if (open.length && !p.around.carries(open)) p.refuse(DUORYN.rest())
  const list = `[${names.map(text).join(', ')}]`
  return [
    written(
      names.length
        ? p.js('js_fields_left', `${from.code}.${CARRIED}`, list)
        : `${from.code}.${CARRIED}`,
    ),
  ]
}

/** A part of an object literal: something spread into it, or the fields that it names. */
export type LiteralPart = Code | readonly NamedField[]

/** What a literal carries. `whole`: its fields are all that JavaScript has in it, in this order. */
export function ofLiteral(
  p: Printer,
  type: RecordType,
  parts: readonly LiteralPart[],
  whole: boolean,
): string[] {
  if (!p.around.carried(type)) return []
  return [whole ? NO_MORE : written(jsonOfParts(p, parts))]
}

/** The JSON of an object literal, in the order that JavaScript has it. */
export function jsonOfParts(p: Printer, parts: readonly LiteralPart[]): string {
  const texts = parts.map((part) => {
    if ('code' in part) return jsonOfItem(p, part)
    // One that is `undefined` hides the field that was spread, and JSON does not tell.
    const open = part.find(([, { type }, leftOut]) => !leftOut && mayLack(type))
    if (open && parts.length > 1) p.refuse(DUORYN.spreadOver(open[0]))
    return jsonFieldsOf(p, part)
  })
  return texts.length === 1 ? texts.join('') : merged(p, texts)
}

/**
 * `value`, the field `key` of the spread variable `from`, over `under`, which the literal has there already. In JSON a
 * field is there or not, and never `undefined`. Of one that the program made, nobody knows which of the two it was.
 */
export function spreadOver(p: Printer, from: Code, value: Code, under: Code, key: string): Code {
  const { type } = from
  // One that is never `undefined` is there where it has a value.
  if (type.is === 'record' && type.leftOut?.has(key) && missing(value.type) === 'undefined') {
    const both = p.both(present(value.type), under.type)
    const code = p.match(value, (some) => p.fit(some, both), p.fit(under, both))
    return { code, type: both, ...originOf(value, under) }
  }
  if (
    type.is !== 'record' ||
    missing(value.type) !== 'undefined' ||
    !/^(undefined)?$/.test(missing(under.type) ?? '')
  )
    return p.refuse(DUORYN.spreadOver(key))
  if (!p.around.carried(type) && !p.around.carries([type])) p.refuse(DUORYN.spreadOver(key))
  const both = p.both(present(value.type), under.type)
  const isLeftOut = p.cut(p.js('js_from_json', `${from.code}.${CARRIED}`))
  const other = p.block([`let _ = ${isLeftOut}`], p.fit(under, both))
  const code = p.match(value, (some) => p.fit(some, both), other)
  return { code, type: both, ...originOf(value, under) }
}

/** The JSON of `{ ...a, ...b }`. */
const merged = (p: Printer, texts: readonly string[]): string =>
  p.js('js_merged', `[${texts.join(', ')}]`)

/**
 * Before `record.name = …`, where the field may be left out: of a record that the program made, what it has so far. In
 * JSON the new field comes behind it.
 */
export function carriedBefore(p: Printer, on: string, type: RecordType, name: string): string[] {
  if (!p.around.carried(type)) return []
  const all = `${on}.${CARRIED}`
  const isNew = `${all} == ${text('')} && ${on}.${fieldName(name)}.isNone()`
  return [`if ${isNew} { ${all} = ${jsonOfItem(p, { code: on, type })} }`]
}

/** After `record.name = …`: what the record in the variable `on` carries has the new value too. */
export function carriedAfter(p: Printer, on: string, type: RecordType, name: string): string[] {
  const of = type.fields.get(name)
  if (!of || !p.around.carried(type)) return []
  const all = `${on}.${CARRIED}`
  const next = jsonFieldsOf(p, [[name, { code: `${on}.${fieldName(name)}`, type: of }]])
  return [`if ${all} != ${text('')} { ${all} = ${merged(p, [all, next])} }`]
}
