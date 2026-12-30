/** `JSON.stringify` and the lists of an object's fields in Duoryn, for values whose fields nobody can doubt. */

import {
  FLAG,
  listOf,
  mayLack,
  missing,
  NEVER,
  present,
  type RecordType,
  TEXT,
  type Type,
  typeText,
} from '../targets/types.ts'
import { hrefOf } from './addresses.ts'
import type { Code } from './code.ts'
import { text } from './names.ts'
import { holdsDate, made, originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { CARRIED, fieldName } from './record-types.ts'
import { DUORYN } from './rules.ts'
import { nameText, tableItems, tableKeys } from './tables.ts'
import { entriesOf } from './tuples.ts'
import { wholeText } from './whole.ts'

/** An object whose fields are those of its type. */
function known(p: Printer, code: Code): RecordType {
  if (code.type.is !== 'record' || code.type.tuple) return p.refuse(DUORYN.builtin('Object.keys()'))
  if (!made(code)) p.needsExact()
  return code.type
}

/** A field that a literal names. `leftOut`: it is not there at all when it has no value. */
export type NamedField = readonly [name: string, code: Code, leftOut?: boolean]

/** The JSON of an object with these fields, each of which is a variable. */
export function jsonFieldsOf(p: Printer, fields: readonly NamedField[]): string {
  for (const [, code] of fields) if (!made(code)) p.showsAll(code.type)
  return jsonFields(p, fields, [])
}

/** `Object.keys(value)` */
export function keysOf(p: Printer, code: Code): Code {
  if (code.type.is === 'table') return tableKeys(p, code)
  const { fields } = known(p, code)
  const names = [...fields].map(([name, type]) => {
    if (missing(type) && missing(type) !== 'null') p.refuse(DUORYN.looseFields(name))
    return text(name)
  })
  const type = listOf(TEXT)
  return {
    code: p.after(code.code, names.length ? `[${names.join(', ')}]` : p.empty(TEXT)),
    type,
    own: true,
  }
}

/** `Object.values(value)` */
export function valuesOf(p: Printer, code: Code): Code {
  if (code.type.is === 'table') {
    const { of } = code.type
    const type = listOf(of)
    p.typed(type)
    return { code: tableItems(p, code, of, (_, value) => value.code), type, ...originOf(code) }
  }
  const { fields } = known(p, code)
  keysOf(p, code)
  const of = [...fields.values()].reduce((a, b) => p.both(a, b), NEVER)
  const type = listOf(of)
  p.typed(type)
  const all = p.fresh('all')
  const items = [...fields].map(([name, own]) =>
    p.fit({ code: `${all}.${fieldName(name)}`, type: own }, of),
  )
  if (items.length === 0) return { code: p.after(code.code, p.empty(of)), type }
  return {
    code: p.block([`let ${all} = ${code.code}`], `[${items.join(', ')}]`),
    type,
    ...originOf(code),
  }
}

/** `Object.hasOwn(value, key)` */
export function hasName(p: Printer, code: Code, key: Code | undefined): Code {
  if (!key) return p.refuse(DUORYN.builtin('Object.hasOwn()'))
  const name = nameText(p, key)
  const found =
    code.type.is === 'table'
      ? `${code.code}.has(${name})`
      : `${keysOf(p, code).code}.contains(${name})`
  return { code: found, type: FLAG }
}

/** `Object.entries(value)` */
export function entries(p: Printer, code: Code): Code {
  if (code.type.is === 'table') return entriesOf(p, code, undefined)
  keysOf(p, code)
  return entriesOf(p, code, known(p, code))
}

/** `JSON.stringify(value)` */
export function json(p: Printer, code: Code): Code {
  // What is `undefined` has no JSON, and gives no text.
  const empty = missing(code.type)
  if (empty && empty !== 'null') p.refuse(DUORYN.mayBeMissing('undefined'))
  return { code: jsonOfItem(p, code), type: TEXT }
}

/** The JSON of an item of a list, where `undefined` is `null`. */
export function jsonOfItem(p: Printer, code: Code): string {
  if (!made(code)) p.showsAll(code.type)
  return jsonOf(p, code, [])
}

function jsonOf(p: Printer, code: Code, around: readonly Type[]): string {
  const { type } = code
  switch (type.is) {
    case 'json':
      return code.code
    case 'text':
      return `toJson(${code.code})`
    case 'number':
      return code.whole ? wholeText(code.whole) : p.js(p.keeps ? 'js_kept' : 'js_json', code.code)
    case 'flag':
      return p.js('js_flag', code.code)
    case 'address':
      return `toJson(${hrefOf(p, code)})`
    case 'date':
      return p.js('js_date_json', code.code)
    case 'mixed':
      // JavaScript has no JSON for a bigint.
      if (type.kinds.includes('big')) p.refuse(DUORYN.type(typeText(type)))
      return p.js('js_mixed_json', code.code)
    case 'nothing':
      return p.after(code.code, '"null"')
    case 'maybe':
      // In a list, `undefined` is `null` as well.
      return p.match(code, (value) => jsonOf(p, value, around), '"null"')
    case 'list': {
      // `[]`, whose items have no type.
      if (type.of.is === 'never') return p.after(code.code, '"[]"')
      const item = p.fresh('item')
      const each = jsonOf(p, { code: item, type: type.of }, around)
      return `("[" + ${code.code}.map(${item} => ${each}).join(",") + "]")`
    }
    case 'record':
      return jsonRecord(p, code, type, around)
    case 'table':
      return jsonTable(p, code, type.of, around)
    case 'instance':
      return p.refuse(DUORYN.instance())
    case 'error':
      return p.refuse(DUORYN.errorValue())
    case 'unclear':
      return p.refuse(DUORYN.type(type.what))
    default:
      return p.refuse(DUORYN.unfinished())
  }
}

function jsonRecord(p: Printer, code: Code, type: RecordType, around: readonly Type[]): string {
  // A type that holds itself has no end that could be written out.
  if (around.includes(type)) p.refuse(DUORYN.type('an object that holds others of its own type'))
  const all = p.fresh('all')
  if (type.tuple) {
    const items = [...type.fields].map(([name, of]) => {
      const own: Code = { code: `${all}.${fieldName(name)}`, type: of }
      // As in a list: `undefined` is `null` there.
      return jsonOf(p, own, [...around, type])
    })
    return p.block([`let ${all} = ${code.code}`], `("[" + ${items.join(' + "," + ')} + "]")`)
  }
  const fields = [...type.fields].map(([name, of]): [string, Code] => [
    name,
    { code: `${all}.${fieldName(name)}`, type: of },
  ])
  const own = jsonFields(p, fields, [...around, type])
  const carried = `${all}.${CARRIED}`
  const is = p.around.carried(type) ? `(if ${carried} == "" { ${own} } else { ${carried} })` : own
  return p.block([`let ${all} = ${code.code}`], is)
}

function jsonTable(p: Printer, code: Code, of: Type, around: readonly Type[]): string {
  const isLoose = mayLack(of)
  const items = tableItems(p, code, of, (name, own) => {
    const shown = (value: Code): string => `(toJson(${name}) + ":" + ${jsonOf(p, value, around)})`
    return isLoose ? p.which(own, shown, '""') : shown(own)
  })
  const part = p.fresh('part')
  const there = isLoose ? `.filter(${part} => ${part} != "")` : ''
  return `("{" + ${items}${there}.join(",") + "}")`
}

/** JSON has nothing of a function. */
const isFunction = (type: Type): boolean =>
  present(type).is === 'function' && missing(type) !== 'null' && missing(type) !== 'either'

/** The JSON of an object with these fields. */
function jsonFields(p: Printer, fields: readonly NamedField[], around: readonly Type[]): string {
  const shownFields = fields.filter(([, { type }]) => !isFunction(type))
  const parts = shownFields.map(([name, own]) => {
    if (own.type.is === 'nothing' && own.type.empty === 'either') p.refuse(DUORYN.whichMissing())
    const shown = (value: Code): string =>
      `(${text(`${JSON.stringify(name)}:`)} + ${jsonOf(p, value, around)})`
    if (!mayLack(own.type)) return shown(own)
    return own.type.is === 'nothing' ? '""' : p.which(own, shown, '""')
  })
  const loose = shownFields.some(([, { type }]) => mayLack(type))
  const part = p.fresh('part')
  const there = loose ? `.filter(${part} => ${part} != "")` : ''
  const list = parts.length ? `[${parts.join(', ')}]${there}.join(",")` : '""'
  return `("{" + ${list} + "}")`
}

/** The JSON of the props of an island, so that each field may have a type of its own. */
export function jsonOfFields(p: Printer, fields: readonly (readonly [string, Code])[]): string {
  for (const [, code] of fields) {
    // The browser gets a `Date` as one, which JSON has none of.
    if (holdsDate(code.type)) p.refuse(DUORYN.type('a `Date` in the props of an island'))
  }
  return jsonFieldsOf(p, fields)
}
