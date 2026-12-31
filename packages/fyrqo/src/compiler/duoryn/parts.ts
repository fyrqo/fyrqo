/** What changes inside of an object that nobody else has: `order.address.city = city`, `grid[y][x] += 1`. */

import type { Place, Step, Value } from '../targets/form.ts'
import { missing, type RecordType, same, type Type } from '../targets/types.ts'
import type { Key } from '../targets/view.ts'
import { addressSet } from './addresses.ts'
import { carriedAfter, carriedBefore } from './carried.ts'
import type { Code, Level } from './code.ts'
import { mayBeLeftOut } from './fields.ts'
import { keyText } from './keyed.ts'
import { text } from './names.ts'
import { originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { fieldName } from './record-types.ts'
import { DUORYN } from './rules.ts'
import { nameText } from './tables.ts'
import { numeric, there } from './values.ts'

/** A part of an object, by its place in Duoryn. */
interface Reached {
  /** The lines that work out where it is. */
  readonly lines: readonly string[]
  readonly on: Code
  readonly levels: readonly Level[]
}

const isValue = (key: Key): key is Value => typeof key !== 'string' && 'op' in key

/** The field `key` of the record `type`, which has to be there. */
function fieldOf(p: Printer, type: RecordType, key: Key): { name: string; of: Type } {
  const of = typeof key === 'string' ? type.fields.get(key) : undefined
  if (typeof key !== 'string' || !of || type.tuple) return p.refuse(DUORYN.chosenField())
  return { name: key, of }
}

/** The name in a table that `key` says, in a variable. */
function nameFor(p: Printer, key: Key): { name: string; line: string } {
  if (key === '__proto__') p.refuse(DUORYN.method(key))
  if (typeof key !== 'string' && !isValue(key)) return p.refuse(DUORYN.chosenField())
  const name = p.fresh('name')
  const code =
    typeof key === 'string' ? text(key) : p.cut(p.js('js_own', nameText(p, p.value(key))))
  return { name, line: `let ${name} = ${code}` }
}

/** One step on the way. JavaScript has an error where nothing is there, so it answers then. */
function into(p: Printer, { lines, on, levels }: Reached, key: Key): Reached {
  const { code, type } = on
  const next = (
    at: string,
    of: Type,
    more: readonly string[],
    level: readonly Level[],
  ): Reached => {
    // What may be missing has to be taken out of its place first.
    if (missing(of)) p.refuse(DUORYN.whichMissing())
    return {
      lines: [...lines, ...more],
      on: { ...on, code: at, type: of },
      levels: [...levels, ...level],
    }
  }
  if (type.is === 'record') {
    const { name, of } = fieldOf(p, type, key)
    return next(`${code}.${fieldName(name)}`, of, [], [{ on: code, type, name }])
  }
  if (type.is === 'list' && isValue(key)) {
    const index = p.fresh('index')
    const line = `let ${index} = ${p.cut(p.js('js_spot', numeric(p, p.value(key)), `${code}.len`))}`
    return next(`${code}[${index}]`, type.of, [line], [])
  }
  const isThere = (name: string): string => `let _ = ${p.cut(p.js('js_in', code, name))}`
  if (type.is === 'keyed' && type.map && typeof key !== 'string' && 'get' in key) {
    const name = p.fresh('name')
    const line = `let ${name} = ${keyText(p, type, there(p, p.value(key.get, type.key)))}`
    return next(`${code}[${name}]`, type.of, [line, isThere(name)], [])
  }
  if (type.is !== 'table') return p.refuse(DUORYN.chosenField())
  const { name, line } = nameFor(p, key)
  return next(`${code}[${name}]`, type.of, [line, isThere(name)], [])
}

/** What `through` leads to from `place`. */
export function reached(p: Printer, place: Place, through: readonly Key[]): Reached {
  if (!('name' in place)) return p.refuse(DUORYN.state())
  const held = p.held(place.name)
  const { code, type, blank } = held
  const on = { code, type, blank, ...originOf(held), root: held.root ?? place.name }
  const start: Reached = { lines: [], on, levels: held.levels ?? [] }
  const all = through.reduce((from, key) => into(p, from, key), start)
  return { ...all, on: { ...all.on, levels: all.levels } }
}

/**
 * `counts[row.state] += 1` and `lists[row.state].push(row)` of an object with fields of one type, where TypeScript knows
 * which of them `key` may name. `undefined`: it does not, or a field may be left out.
 */
function chosenPart(
  p: Printer,
  { on, levels }: Reached,
  key: Value,
  names: readonly string[] | undefined,
  write: (of: Type) => (field: string) => string,
): string[] | undefined {
  const { code, type } = on
  if (type.is !== 'record' || type.tuple || !names?.length) return undefined
  const fields = names.map((name) => ({ name, of: type.fields.get(name) }))
  const of = fields[0]?.of
  const isKnown = fields.every(
    (field) => of && field.of && same(field.of, of) && !mayBeLeftOut(p, type, field.name),
  )
  if (!of || !isKnown) return undefined
  const name = p.fresh('name')
  const line = `let ${name} = ${nameText(p, p.value(key))}`
  const next = write(of)
  const sides = names.map((one) =>
    [next(`${code}.${fieldName(one)}`), ...carriedAfter(p, code, type, one)].join('; '),
  )
  // It is one of these: the program has looked at each that code only claims.
  const last = sides.pop() ?? ''
  const all = sides.reduceRight(
    (other, side, i) => `if ${name} == ${text(names[i] ?? '')} { ${side} } else { ${other} }`,
    last,
  )
  return [line, all, ...carriedUp(p, levels)]
}

/** `sums[kind] = 1`, and `byKind[kind].push(row)` where the step `adds` something. */
export function setPart(
  p: Printer,
  { place, through = [], operator, value, adds, sure, at, keyAt }: Extract<Step, { op: 'set' }>,
  key: Key,
): string[] {
  p.here = at
  const names = keyAt === undefined || operator ? undefined : p.around.types.chosen(keyAt)
  if (names && isValue(key) && !sure) {
    const to = reached(p, place, through)
    const next = p.fresh('next')
    let given = ''
    const lines = chosenPart(p, to, key, names, (of) => {
      if (adds && of.is !== 'list') return p.refuse(DUORYN.method('push'), at)
      const want = adds && of.is === 'list' ? of.of : of
      const code = p.fitted(p.value(value, want), want)
      if ('name' in place) p.sets(place.name, code)
      given = `let ${next} = ${code.code}`
      return (field) => (adds ? `${field}.push(${next})` : `${field} = ${next}`)
    })
    const [name = '', ...rest] = lines ?? []
    if (lines) return [...to.lines, name, given, ...rest]
  }
  if (adds && !sure) {
    const { lines, on, levels } = reached(p, place, [...through, key])
    if (on.type.is !== 'list') return p.refuse(DUORYN.method('push'), at)
    const item = p.fitted(p.value(value, on.type.of), on.type.of)
    if ('name' in place) p.sets(place.name, item)
    return [...lines, `${on.code}.push(${item.code})`, ...carriedUp(p, levels)]
  }
  const { lines: before, on: held, levels } = reached(p, place, through)
  const lines = [...before]
  const { code: on, type } = held
  const outer = carriedUp(p, levels)
  /** The value for a place of the type `of`. */
  const given = (of: Type): string => {
    const code = p.fitted(p.value(value, of), of)
    if ('name' in place) p.sets(place.name, code)
    return code.code
  }
  const grown = (list: Type): string =>
    list.is === 'list' ? given(list.of) : p.refuse(DUORYN.method('push'), at)
  if (type.is === 'record') {
    const { name, of } = fieldOf(p, type, key)
    const field = `${on}.${fieldName(name)}`
    // One that was not there comes behind the others.
    const isOpen = mayBeLeftOut(p, type, name)
    if (isOpen && !p.around.carried(type) && !p.loosens()) p.refuse(DUORYN.looseFields(name), at)
    if (isOpen && 'name' in place) p.sets(place.name, { ...held, made: false })
    if (isOpen) lines.push(...carriedBefore(p, on, type, name))
    const carries = [...carriedAfter(p, on, type, name), ...outer]
    if (adds) return [...lines, `${field}.push(${grown(of)})`, ...carries]
    const set = [`${field} = ${given(of)}`, ...carries]
    if (operator !== '??') return [...lines, ...set]
    return missing(of) ? [...lines, `if ${field}.isNone() { ${set.join('; ')} }`] : lines.slice()
  }
  if (type.is === 'list' && isValue(key) && !operator && !adds) {
    const [index, next] = [p.fresh('index'), p.fresh('next')]
    return [
      ...lines,
      `let ${index} = ${p.cut(p.js('js_next', numeric(p, p.value(key)), `${on}.len`))}`,
      `let ${next} = ${given(type.of)}`,
      `if ${index} == ${on}.len { ${on}.push(${next}) } else { ${on}[${index}] = ${next} }`,
      ...outer,
    ]
  }
  if (type.is === 'address' && !operator && !adds)
    return [...lines, ...addressSet(p, on, key, p.value(value)), ...outer]
  if (type.is !== 'table') return p.refuse(DUORYN.chosenField(), at)
  const { name, line } = nameFor(p, key)
  const named = [...lines, line]
  if (adds) return [...named, `${on}[${name}].push(${grown(type.of)})`, ...outer]
  const set = `${on}.put(${name}, ${given(type.of)})`
  if (operator !== '??') return [...named, set, ...outer]
  if (missing(type.of)) p.refuse(DUORYN.whichMissing(), at)
  return [...named, `if !${on}.has(${name}) { ${[set, ...outer].join('; ')} }`]
}

/** `delete byKind[kind]` */
export function dropPart(
  p: Printer,
  { place, through = [], key, at }: Extract<Step, { op: 'drop' }>,
): string[] {
  p.here = at
  const { lines, on, levels } = reached(p, place, through)
  const { code, type } = on
  const outer = carriedUp(p, levels)
  if (type.is === 'table') {
    const { name, line } = nameFor(p, key)
    return [...lines, line, `${code}.remove(${name})`, ...outer]
  }
  if (type.is !== 'record') return p.refuse(DUORYN.chosenField(), at)
  const { name, of } = fieldOf(p, type, key)
  if (missing(of) !== 'undefined') return p.refuse(DUORYN.looseFields(name), at)
  const none = `${code}.${fieldName(name)} = ${p.none(of)}`
  return [...lines, none, ...carriedAfter(p, on.code, type, name), ...outer]
}

/** What the records on the way carry of what they were read from has the new value too, from the inside out. */
const carriedUp = (p: Printer, levels: readonly Level[]): string[] =>
  [...levels].reverse().flatMap(({ on, type, name }) => carriedAfter(p, on, type, name))
