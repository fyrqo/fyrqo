/** Lists of a fixed length whose items are of different types: `[name, value]`. In Duoryn each is a record. */

import {
  listOf,
  mix,
  NEVER,
  NUMBER,
  present,
  type RecordType,
  TEXT,
  type Type,
  tupleOf,
} from '../targets/types.ts'
import type { Code } from './code.ts'
import { text } from './names.ts'
import { originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { fieldName } from './record-types.ts'
import { DUORYN } from './rules.ts'
import { tableItems } from './tables.ts'
import { there } from './values.ts'

/** The type of a list of these: what a list of so many items is, where they are all of one kind. */
export const pairType = (first: Type, second: Type): Type => tupleOf([first, second])

/** A list with these items, as one of the type `type`. */
export function tuple(p: Printer, items: readonly Code[], type: RecordType): Code {
  const wants = [...type.fields]
  if (items.length !== wants.length)
    p.refuse(DUORYN.otherType(`a list of ${items.length}`, `one of ${wants.length}`))
  const fields = wants.map(([name, of], i) => {
    const item = items[i]
    p.around.blanks.put(type, name, of, item)
    return `${fieldName(name)}: ${item ? p.fit(item, of) : p.none(of)}`
  })
  return { code: `${p.typed(type)} { ${fields.join(', ')} }`, type, ...originOf(...items) }
}

/** `[id, name]` with a number and a text as a list, `(string | number)[]`. Any other value as it is. */
export function asList(p: Printer, on: Code): Code {
  if (on.type.is !== 'record' || !on.type.tuple) return on
  const fields = [...on.type.fields]
  const of = fields.reduce((all: Type | undefined, [, type]) => all && mix(all, type), NEVER)
  if (!of || present(of).is !== 'mixed') return on
  const type = listOf(of)
  p.typed(type)
  const all = p.fresh('all')
  const items = fields.map(([name, own]) =>
    p.fit({ code: `${all}.${fieldName(name)}`, type: own }, of),
  )
  return { code: p.block([`let ${all} = ${on.code}`], `[${items.join(', ')}]`), type }
}

/** `[first, second]` as the type that both have together. */
export function pair(p: Printer, first: Code, second: Code): string {
  const type = pairType(first.type, second.type)
  if (type.is === 'record') return tuple(p, [first, second], type).code
  const of = type.is === 'list' ? type.of : NEVER
  return `[${p.fit(first, of)}, ${p.fit(second, of)}]`
}

/** `Object.entries(value)` of a table, or of an object whose fields are those of its type. */
export function entriesOf(p: Printer, on: Code, fields: RecordType | undefined): Code {
  if (on.type.is === 'table') {
    const { of } = on.type
    const type = listOf(pairType(TEXT, of))
    p.typed(type)
    const code = tableItems(p, on, of, (name, value) => pair(p, { code: name, type: TEXT }, value))
    return { code, type, ...originOf(on) }
  }
  const own = [...(fields?.fields ?? [])]
  const of = own.reduce((all: Type, [, type]) => p.both(all, type), NEVER)
  const type = pairType(TEXT, of)
  p.typed(type)
  if (own.length === 0) return { code: p.after(on.code, p.empty(type)), type: listOf(type) }
  const all = p.fresh('all')
  const items = own.map(([name, has]) => {
    const value = p.fit({ code: `${all}.${fieldName(name)}`, type: has }, of)
    return pair(p, { code: text(name), type: TEXT }, { code: value, type: of })
  })
  return {
    code: p.block([`let ${all} = ${on.code}`], `[${items.join(', ')}]`),
    type: listOf(type),
    ...originOf(on),
  }
}

/** `list.entries()` and, with only the numbers, `list.keys()`. */
export function counted(p: Printer, on: Code, of: Type, withItems: boolean): Code {
  const [all, out, at] = [p.fresh('all'), p.fresh('out'), p.fresh('at')]
  const type = withItems ? pairType(NUMBER, of) : NUMBER
  p.typed(type)
  const index = { code: `toFloat(${at})`, type: NUMBER }
  const item = withItems ? pair(p, index, { code: `${all}[${at}]`, type: of }) : index.code
  return {
    code: p.block(
      [
        `let ${all} = ${on.code}`,
        `var ${out} = ${p.empty(type)}`,
        `for ${at} in 0..${all}.len { ${out}.push(${item}) }`,
      ],
      out,
    ),
    type: listOf(type),
    ...originOf(on),
  }
}

/** `tuple[0]`, whose place the code writes down. */
export function placeOf(p: Printer, on: Code, type: RecordType, index: number): Code {
  const of = type.fields.get(String(index))
  if (!of) return p.refuse(DUORYN.placeInMixed())
  return { code: `${there(p, on).code}.${fieldName(String(index))}`, type: of, ...originOf(on) }
}
