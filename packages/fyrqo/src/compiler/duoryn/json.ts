/** `JSON.stringify` and the lists of an object's fields in Duoryn, for values whose fields nobody can doubt. */

import { listOf, missing, NEVER, type RecordType, TEXT, type Type } from '../targets/types.ts'
import { text } from './names.ts'
import { made, originOf } from './origin.ts'
import { type Code, fieldName, type Printer } from './print.ts'
import { DUORYN } from './rules.ts'
import { wholeText } from './whole.ts'

/** An object whose fields are those of its type. */
function known(p: Printer, code: Code): RecordType {
  if (code.type.is !== 'record') return p.refuse(DUORYN.builtin('Object.keys()'))
  return made(code) ? code.type : p.refuse(DUORYN.outsideFields())
}

/** `Object.keys(value)` */
export function keysOf(p: Printer, code: Code): Code {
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

/** `JSON.stringify(value)` */
export function json(p: Printer, code: Code): Code {
  // What is `undefined` has no JSON, and gives no text.
  const empty = missing(code.type)
  if (empty && empty !== 'null') p.refuse(DUORYN.mayBeMissing('undefined'))
  if (!made(code) && !code.from) p.refuse(DUORYN.outsideFields())
  return { code: jsonOf(p, code, []), type: TEXT }
}

function jsonOf(p: Printer, code: Code, around: readonly Type[]): string {
  const { type } = code
  if (code.from) return code.from
  switch (type.is) {
    case 'json':
      return code.code
    case 'text':
      return `toJson(${code.code})`
    case 'number':
      return code.whole ? wholeText(code.whole) : p.js('js_json', code.code)
    case 'flag':
      return p.js('js_flag', code.code)
    case 'nothing':
      return p.after(code.code, '"null"')
    case 'maybe':
      // In a list, `undefined` is `null` as well.
      return p.match(code, (value) => jsonOf(p, value, around), '"null"')
    case 'list': {
      const item = p.fresh('item')
      const each = jsonOf(p, { code: item, type: type.of }, around)
      return `("[" + ${code.code}.map(${item} => ${each}).join(",") + "]")`
    }
    case 'record':
      return jsonRecord(p, code, type, around)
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
  const fields = [...type.fields].map(([name, of]): [string, Code] => [
    name,
    { code: `${all}.${fieldName(name)}`, type: of },
  ])
  return p.block([`let ${all} = ${code.code}`], jsonFields(p, fields, [...around, type]))
}

/** The JSON of an object with these fields. */
function jsonFields(
  p: Printer,
  fields: readonly (readonly [string, Code])[],
  around: readonly Type[],
): string {
  const parts = fields.map(([name, own]) => {
    const empty = missing(own.type)
    if (empty === 'either') p.refuse(DUORYN.whichMissing())
    const shown = (value: Code): string =>
      `(${text(`${JSON.stringify(name)}:`)} + ${jsonOf(p, value, around)})`
    if (empty !== 'undefined') return shown(own)
    return own.type.is === 'nothing' ? '""' : p.match(own, shown, '""')
  })
  const loose = fields.some(([, { type }]) => missing(type) === 'undefined')
  const part = p.fresh('part')
  const there = loose ? `.filter(${part} => ${part} != "")` : ''
  const list = parts.length ? `[${parts.join(', ')}]${there}.join(",")` : '""'
  return `("{" + ${list} + "}")`
}

/** The JSON of an object that is nowhere but in its JSON, so that each field may have a type of its own. */
export function jsonOfFields(p: Printer, fields: readonly (readonly [string, Code])[]): string {
  for (const [, code] of fields) if (!made(code) && !code.from) p.refuse(DUORYN.outsideFields())
  return jsonFields(p, fields, [])
}
