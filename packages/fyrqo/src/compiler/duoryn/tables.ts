/** Objects that are read by a name that the program works out: tables (`Record<string, V>`), and fields of records. */

import type { RecordPart } from '../targets/form.ts'
import { INHERITED } from '../targets/rules/values.ts'
import {
  FLAG,
  listOf,
  missing,
  NEVER,
  type RecordType,
  type TableType,
  TEXT,
  type Type,
  tableOf,
  typeText,
} from '../targets/types.ts'
import { blankAs, blankOfAll } from './blank.ts'
import type { Code } from './code.ts'
import { keysOf } from './json.ts'
import { text } from './names.ts'
import { made, originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { fieldName } from './record-types.ts'
import { DUORYN } from './rules.ts'
import { asText, type Of, there } from './values.ts'

/** What JavaScript takes for the name of a field. */
export const nameText = (p: Printer, key: Code): string =>
  /^(number|mixed)$/.test(key.type.is) ? asText(p, key) : p.fit(there(p, key), TEXT)

/** `record[key]`, where TypeScript knows that `key` is the name of a field. */
export function chosen(p: Printer, on: Code, type: RecordType, key: Code, at: number): Code {
  // `row[sort]` with `'name' | 'at'` is one of these two, whatever else a row has.
  const only = p.around.types.chosen(at)
  const names = [...type.fields].filter(([name]) => only?.includes(name) ?? true)
  const of = names.reduce((all: Type, [, field]) => p.both(all, field), NEVER)
  p.typed(of)
  const [all, name] = [p.fresh('all'), p.fresh('name')]
  const before = [`let ${all} = ${on.code}`, `let ${name} = ${nameText(p, key)}`]
  const [last] = only?.length === names.length ? names.slice(-1) : []
  if (last) {
    // TypeScript is sure of the name, and the program has looked at each that code only claims.
    const field = ([own, has]: readonly [string, Type]): string =>
      p.fit({ code: `${all}.${fieldName(own)}`, type: has }, of)
    const code = names
      .slice(0, -1)
      .reduceRight(
        (other, one) => `(if ${name} == ${text(one[0])} { ${field(one)} } else { ${other} })`,
        field(last),
      )
    return {
      code: p.block(names.length > 1 ? before : before.slice(0, 1), code),
      type: of,
      ...originOf(on),
    }
  }
  const code = names.reduceRight(
    (other, [field, has]) => {
      const value = p.fit({ code: `${all}.${fieldName(field)}`, type: has }, of)
      return `if ${name} == ${text(field)} { Some(${value}) } else { ${other} }`
    },
    // The brackets are for functions, as in `Printer.none`.
    `(None<${p.typed(of)}>())`,
  )
  // A name that no type speaks of is one for the JavaScript.
  return { code: p.cut(p.js('js_local', p.block(before, code))), type: of, ...originOf(on) }
}

/** `key in value` */
export function inside(p: Printer, { key, of, at }: Of<'in'>): Code {
  p.here = at
  const on = there(p, p.value(of))
  const name = nameText(p, there(p, p.value(key)))
  const all = on.type.is === 'table' ? on : undefined
  // Every object has `toString` and such, which no type speaks of.
  if (all) return { code: `${p.cut(p.js('js_look', all.code, name))}.isSome()`, type: FLAG }
  if (on.type.is !== 'record' || on.type.tuple)
    return p.refuse(DUORYN.portable('`in` with a list'), at)
  return { code: p.cut(p.js('js_among', keysOf(p, on).code, name)), type: FLAG }
}

/** `table[key]`. `written`: the name as it stands in the code. */
export function looked(
  p: Printer,
  on: Code,
  { of }: TableType,
  key: Code | { readonly written: string },
): Code {
  const isWritten = 'written' in key
  if (isWritten && INHERITED.has(key.written)) p.refuse(DUORYN.method(key.written))
  const found = isWritten
    ? `${on.code}.get(${text(key.written)})`
    : p.cut(p.js('js_look', on.code, nameText(p, key)))
  return { ...p.found(found, of), ...originOf(on), blank: on.blank }
}

/** A part of an object literal: a name with its value, or another object. */
type Entry = { readonly name: string; readonly value: Code } | { readonly all: Code }

/** An object literal that is a table: one is wanted, or a name in it is worked out. */
export function table(p: Printer, parts: readonly RecordPart[], want: TableType | undefined): Code {
  const entries = parts.flatMap((part): Entry[] => {
    if ('spread' in part) return [{ all: there(p, p.value(part.spread)) }]
    return part.fields.map(({ name, value }) => {
      if (name === '__proto__') p.refuse(DUORYN.method(name))
      const key = typeof name === 'string' ? text(name) : nameText(p, p.value(name))
      return { name: key, value: p.value(value, want?.of) }
    })
  })
  const of = want?.of ?? entries.map(valueType).reduce((a, b) => p.both(a, b), NEVER)
  const type = tableOf(of)
  p.typed(type)
  const made = p.fresh('table')
  const steps = entries.flatMap((entry) =>
    'all' in entry
      ? copied(p, made, entry.all, of)
      : [`${made}.put(${entry.name}, ${p.fit(entry.value, of)})`],
  )
  return {
    code: p.block([`var ${made} = ${emptyTable(p, of)}`, ...steps], made),
    type,
    ...originOf(...entries.map((entry) => ('all' in entry ? entry.all : entry.value))),
    blank: blankOfAll(
      ...entries.map((entry) =>
        'all' in entry ? blankAs(type, entry.all) : blankAs(of, entry.value),
      ),
    ),
  }
}

const emptyTable = (p: Printer, of: Type): string => `emptyMap<Text, ${p.typed(of)}>()`

const valueType = (entry: Entry): Type => {
  if (!('all' in entry)) return entry.value.type
  const { type } = entry.all
  if (type.is === 'table') return type.of
  return type.is === 'record' && type.fields.size === 0 ? NEVER : type
}

/** The steps that put all that is in `from` into the table of the name `to`. */
function copied(p: Printer, to: string, from: Code, of: Type): string[] {
  const { type, code } = from
  const all = p.fresh('all')
  const before = `let ${all} = ${code}`
  if (type.is === 'table') {
    const name = p.fresh('name')
    const value = p.fit({ ...originOf(from), code: `${all}[${name}]`, type: type.of }, of)
    return [before, `for ${name} in ${all}.keys() { ${to}.put(${name}, ${value}) }`]
  }
  if (type.is !== 'record') return p.refuse(DUORYN.otherType(typeText(type), 'an object'))
  if (!made(from)) p.needsExact()
  return [
    before,
    ...[...type.fields].map(([field, has]) => {
      // Whether the name is there, the type does not say.
      if (missing(has) && missing(has) !== 'null') p.refuse(DUORYN.looseFields(field))
      const value = p.fit({ ...originOf(from), code: `${all}.${fieldName(field)}`, type: has }, of)
      return `${to}.put(${text(field)}, ${value})`
    }),
  ]
}

/** `from`, a record or a table with values of another type, as a table. */
export function asTable(p: Printer, from: Code, { of }: TableType): string {
  const made = p.fresh('table')
  const steps = copied(p, made, from, of)
  return p.block([`var ${made} = ${emptyTable(p, of)}`, ...steps], made)
}

/** `Object.fromEntries(list)` */
export function fromEntries(p: Printer, list: Code): Code {
  const { type } = list
  const item = type.is === 'list' ? type.of : NEVER
  const isPair = item.is === 'list'
  const [first, of] =
    item.is === 'record' && item.tuple && item.fields.size === 2
      ? [...item.fields.values()]
      : isPair
        ? [item.of, item.of]
        : []
  if (!first || !of) return p.refuse(DUORYN.builtin('Object.fromEntries()'))
  const [made, one] = [p.fresh('table'), p.fresh('one')]
  const [key, value] = isPair
    ? [`${one}[0]`, `${one}[1]`]
    : [`${one}.${fieldName('0')}`, `${one}.${fieldName('1')}`]
  const name = nameText(p, { code: key, type: first })
  // How many items one of these has, its type may not say.
  const pairs = isPair && (item.places ?? 0) < 2 ? p.cut(p.js('js_pairs', list.code)) : list.code
  return {
    code: p.block(
      [
        `var ${made} = ${emptyTable(p, of)}`,
        `for ${one} in ${pairs} { ${made}.put(${name}, ${value}) }`,
      ],
      made,
    ),
    type: tableOf(of),
    ...originOf(list),
  }
}

/** `Object.keys(table)`: JavaScript puts the names that are numbers before all others. */
export const tableKeys = (p: Printer, on: Code): Code => ({
  code: p.js('js_keys', on.code),
  type: listOf(TEXT),
  own: true,
})

/** What `write` makes of each name and value of a table, in the order of JavaScript: a list. */
export function tableItems(
  p: Printer,
  on: Code,
  of: Type,
  write: (name: string, value: Code) => string,
): string {
  const [all, name] = [p.fresh('all'), p.fresh('name')]
  const value: Code = { ...originOf(on), code: `${all}[${name}]`, type: of }
  return p.block(
    [`let ${all} = ${on.code}`],
    `${p.js('js_keys', all)}.map(${name} => ${write(name, value)})`,
  )
}
