/** Lists of the fields that an object has, where some may be left out: `Object.keys(patch)`, `Object.entries(patch)`. */
import type { Value } from '../targets/form.ts'
import {
  mayLack,
  missing,
  NEVER,
  present,
  type RecordType,
  TEXT,
  type Type,
} from '../targets/types.ts'
import type { Code } from './code.ts'
import { text } from './names.ts'
import { made } from './origin.ts'
import type { Printer } from './print.ts'
import { CARRIED, fieldName } from './record-types.ts'
import { DUORYN } from './rules.ts'

/** Whether the field may not be there. Refused is one that may be `undefined` as well, which is there. */
export function mayBeLeftOut(p: Printer, { fields, leftOut }: RecordType, name: string): boolean {
  const type = fields.get(name)
  if (!type || !mayLack(type)) return false
  if (missing(type) !== 'undefined' || !leftOut?.has(name)) p.refuse(DUORYN.looseFields(name))
  return true
}

/** Whether nobody knows the names or the order of the fields of `on`, so that they are read from what it carries. */
function isRead(p: Printer, on: Code, type: RecordType): boolean {
  if (made(on)) return false
  if (p.around.carried(type)) return true
  // The module is written once more, where it carries its JSON.
  if (!p.around.carries([type])) p.refuse(DUORYN.outsideFields())
  return false
}

/**
 * What `write` makes of each field that the object `on` has, a variable, one after the other. `value`: that of the
 * field, which is there.
 */
export function eachField(
  p: Printer,
  on: Code,
  type: RecordType,
  write: (name: string, value: Code) => string,
): string[] {
  const fields = [...type.fields].map(([name, of]) => {
    const code = `${on.code}.${fieldName(name)}`
    if (!mayBeLeftOut(p, type, name)) return { name, line: write(name, { code, type: of }) }
    const line = write(name, { code: p.sure({ code, type: of }), type: present(of) })
    return { name, line, isThere: `${code}.isSome()` }
  })
  const inOrder = fields.map(({ line, isThere }) => (isThere ? `if ${isThere} { ${line} }` : line))
  if (!isRead(p, on, type)) return inOrder
  const [names, name] = [p.fresh('names'), p.fresh('name')]
  const cases = fields.map(({ name: field, line, isThere }) => {
    const test = `${name} == ${text(field)}${isThere ? ` && ${isThere}` : ''}`
    return `if ${test} { ${line} } else `
  })
  // A name that no type speaks of is one for the JavaScript.
  const other = `{ let _ = ${p.cut(p.js('js_from_json', text('')))} }`
  return [
    `let ${names} = ${p.js('js_names', `${on.code}.${CARRIED}`)}`,
    `if ${names}.len == 0 { ${inOrder.join('\n')} }`,
    `for ${name} in ${names} { ${cases.join('')}${other} }`,
  ]
}

/** The names of the fields that `on` has, a list. */
export function namesOf(p: Printer, on: Code, type: RecordType): string {
  const names = [...type.fields.keys()]
  if (made(on) && !names.some((name) => mayBeLeftOut(p, type, name)))
    return p.after(on.code, names.length ? `[${names.map(text).join(', ')}]` : p.empty(TEXT))
  if (!isRead(p, on, type)) return listOfFields(p, { ...on, made: true }, type, TEXT, text)
  const [all, found] = [p.fresh('all'), p.fresh('names')]
  const own = listOfFields(p, { code: all, type, made: true }, type, TEXT, text)
  return p.block(
    [`let ${all} = ${on.code}`, `let ${found} = ${p.js('js_names', `${all}.${CARRIED}`)}`],
    `if ${found}.len > 0 { ${found} } else { ${own} }`,
  )
}

/** The type of what the fields hold that are there. */
export const thoseThere = (p: Printer, type: RecordType): Type =>
  [...type.fields]
    .map(([name, of]) => (mayBeLeftOut(p, type, name) ? present(of) : of))
    .reduce((a, b) => p.both(a, b), NEVER)

/** A list with an item of the type `of` for each field that the object `on` has. */
export function listOfFields(
  p: Printer,
  on: Code,
  type: RecordType,
  of: Type,
  item: (name: string, value: Code) => string,
): string {
  const [all, out] = [p.fresh('all'), p.fresh('out')]
  const from = { ...on, code: all }
  const isOpen = [...type.fields.keys()].some((name) => mayBeLeftOut(p, type, name))
  if (!isOpen && made(on)) {
    const items = [...type.fields].map(([name, is]) =>
      item(name, { code: `${all}.${fieldName(name)}`, type: is }),
    )
    return p.block([`let ${all} = ${on.code}`], `[${items.join(', ')}]`)
  }
  const lines = eachField(p, from, type, (name, value) => `${out}.push(${item(name, value)})`)
  return p.block([`let ${all} = ${on.code}`, `var ${out} = ${p.empty(of)}`, ...lines], out)
}

/**
 * The type of a constant that is written with its fields in another order than `type` has them, which JSON and
 * `Object.keys()` show: `const LABELS: Record<State, string> = { open: 'Open', closed: 'Closed' }`.
 */
export function asWritten(type: Type, value: Value): Type {
  if (type.is !== 'record' || type.tuple || value.op !== 'record') return type
  const written = value.parts.flatMap((part) => ('fields' in part ? part.fields : []))
  const fields = new Map<string, Type>()
  for (const { name } of written) {
    const of = typeof name === 'string' ? type.fields.get(name) : undefined
    // Names that are numbers stand first in JavaScript, wherever they are written.
    if (typeof name !== 'string' || !of || /^\d/.test(name)) return type
    fields.set(name, of)
  }
  const names = [...fields.keys()]
  const isSame = [...type.fields.keys()].every((name, i) => name === names[i])
  return isSame || fields.size < type.fields.size ? type : { ...type, name: undefined, fields }
}
