/** Object literals of the form as records of Duoryn. */

import { held, type RecordPart, type Value } from '../targets/form.ts'
import {
  FLAG,
  JSON_TEXT,
  mayLack,
  present,
  type RecordType,
  type Type,
  typeText,
} from '../targets/types.ts'
import {
  isPlainly,
  jsonOfParts,
  type LiteralPart,
  ofLiteral,
  spreadOver,
  withoutFields,
} from './carried.ts'
import type { Code } from './code.ts'
import type { NamedField } from './json.ts'
import { text } from './names.ts'
import { originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { fieldName, fieldsOf, hasNames } from './record-types.ts'
import { DUORYN } from './rules.ts'
import { table } from './tables.ts'
import { type Of, there } from './values.ts'

/** The fields that a literal has so far, in the order that JavaScript gives them. */
type Fields = Map<string, Code>

const fieldKey = (p: Printer, key: string | Value): string => {
  if (typeof key === 'string') return key
  return key.op === 'text' ? key.value : p.refuse(DUORYN.computedField())
}

/** Whether a part of an object literal has a name that the program works out. */
const isWorkedOut = (part: RecordPart): boolean =>
  'fields' in part && part.fields.some(({ name }) => typeof name !== 'string' && name.op !== 'text')

/** JavaScript puts names like `1` before all others, in the order of the numbers. */
export const isIndex = (key: string): boolean => /^(0|[1-9]\d*)$/.test(key)

/** Whether fields that are written in this order stay in it: numbers first, from the smallest on. */
const staysInOrder = (keys: readonly string[]): boolean =>
  keys.every((key, i) => {
    const before = keys[i - 1]
    return (
      !isIndex(key) || before === undefined || (isIndex(before) && Number(before) < Number(key))
    )
  })

/**
 * `unseen`: nobody can tell the order of its fields. `given`: it is made for a parameter, so its values may have more
 * fields than `want` has.
 */
export function record(
  p: Printer,
  { parts, at }: Of<'record'>,
  want: Type | undefined,
  { unseen = false, given = false } = {},
): Code {
  const wanted = want && present(want)
  if (wanted?.is === 'table') return table(p, parts, wanted)
  if (parts.some(isWorkedOut)) return table(p, parts, undefined)
  // What the constructor of a class gives. Nobody sees the order of its fields.
  const instance = wanted?.is === 'instance' ? wanted : undefined
  const type = wanted?.is === 'record' ? wanted : instance?.of
  const fields: Fields = new Map()
  const before: string[] = []
  const spreads = parts.some((part) => 'spread' in part)
  const written: LiteralPart[] = []
  const moved = type !== undefined && isMoved(parts, type)
  /** Fields that JavaScript may not have, though Duoryn has a missing value for them. */
  const loose = new Set<string>()
  /** Whether a field may have another place than it has here: the last one, where nothing was there before. */
  let isMixed = false
  const put = (key: string, code: Code): void => {
    if (
      isIndex(key) &&
      !(staysInOrder([...fields.keys(), key]) && staysInOrder([...(type?.fields.keys() ?? [])]))
    )
      p.refuse(DUORYN.numberField(key), at)
    // The place of the field depends on whether it was there.
    if (loose.has(key) && [...fields.keys()].at(-1) !== key) {
      if (!p.writesJson && !(type && (p.around.carried(type) || p.loosens())))
        p.refuse(DUORYN.spreadOver(key), at)
      isMixed = true
    }
    loose.delete(key)
    if (!spreads && !unseen && !moved) {
      fields.set(key, code)
      return
    }
    const name = p.fresh(key)
    before.push(p.bound(name, code))
    fields.set(key, { ...code, code: name, whole: undefined })
  }
  for (const part of parts) fieldsIn(p, part, type, { fields, loose, before, written, put, at })
  p.here = at
  if (isMixed && p.writesJson)
    return {
      code: p.block(before, jsonOfParts(p, written)),
      type: JSON_TEXT,
      made: true,
      own: true,
    }
  const all = (unseen || instance) && type ? inOrder(fields, type) : fields
  const record = finished(p, all, before, type, given, written, isMixed)
  // A spread copies all that is there.
  const origin = originOf(...fields.values())
  const spread = written.filter((part) => 'code' in part)
  const made = !isMixed && origin.made && spread.every((part) => isPlainly(p, part))
  return { ...record, ...origin, made, type: instance ?? record.type }
}

/** `const { id, ...rest } = row`: the fields of `row` that have no name there. */
export function restOf(p: Printer, { name, names, at }: Of<'rest'>): Code {
  const from = p.held(name)
  p.here = at
  const { type } = from
  if (type.is === 'table') {
    const without = `[${names.map(text).join(', ')}]`
    return { ...from, code: p.js('js_without', from.code, without) }
  }
  if (type.is !== 'record' || type.tuple) return p.refuse(DUORYN.rest())
  const left = [...type.fields].filter(([key]) => !names.includes(key))
  const leftOut = new Set([...(type.leftOut ?? [])].filter((key) => !names.includes(key)))
  const is: RecordType = {
    is: 'record',
    name: undefined,
    fields: new Map(left),
    ...(leftOut.size ? { leftOut } : {}),
  }
  const more = withoutFields(p, from, type, is, names)
  const fields = left.map(([key, of]) => {
    p.around.blanks.put(is, key, of, { code: '', type: of, blank: p.around.blanks.in(type, key) })
    return `${fieldName(key)}: ${from.code}.${fieldName(key)}`
  })
  return { ...from, code: `${p.typed(is)} { ${[...fields, ...more].join(', ')} }`, type: is }
}

/** Whether a literal has its fields in another order than `type`: they are worked out in the order of the literal. */
function isMoved(parts: readonly RecordPart[], { fields }: RecordType): boolean {
  const names = parts.flatMap((part) => ('fields' in part ? part.fields : []))
  const order = [...fields.keys()]
  const places = names.map(({ name }) => (typeof name === 'string' ? order.indexOf(name) : -1))
  return places.some((place, i) => i > 0 && place < (places[i - 1] ?? 0))
}

/** The fields in the order of `type`, as far as it has them. */
const inOrder = (fields: Fields, type: RecordType): Fields =>
  new Map([
    ...[...type.fields.keys()].flatMap((key) => {
      const code = fields.get(key)
      return code ? [[key, code] as const] : []
    }),
    ...fields,
  ])

interface Putting {
  fields: Fields
  loose: Set<string>
  before: string[]
  /** What it is made of, in the order of the code. */
  written: LiteralPart[]
  put(key: string, code: Code): void
  at: number
}

const NONE_THERE: Value = { op: 'undefined' }

/** What `...(test ? { a: 1 } : {})` gives on each side: fields that are there or not. */
interface Either {
  readonly test: Value
  readonly names: readonly string[]
  readonly sides: readonly ReadonlyMap<string, Value>[]
}

function eitherOf(value: Value): Either | undefined {
  if (value.op !== 'choice') return undefined
  const sides = [value.then, value.otherwise].map(writtenFields)
  const [then, otherwise] = sides
  if (!then || !otherwise) return undefined
  return {
    test: value.test,
    names: [...new Set([...then.keys(), ...otherwise.keys()])],
    sides: [then, otherwise],
  }
}

/** Whether a field with this value, where it is written, is never `undefined`. */
const isAlwaysValue = (p: Printer, value: Value | undefined): boolean =>
  !value || !mayLack(p.value(value).type)

/** The fields of an object literal that has nothing else. */
function writtenFields(value: Value): ReadonlyMap<string, Value> | undefined {
  if (value.op !== 'record') return undefined
  const named = new Map<string, Value>()
  for (const part of value.parts) {
    if (!('fields' in part)) return undefined
    for (const { name, value: of } of part.fields) {
      if (typeof name !== 'string' || isIndex(name) || named.has(name)) return undefined
      named.set(name, of)
    }
  }
  return named
}

function fieldsIn(
  p: Printer,
  part: RecordPart,
  type: RecordType | undefined,
  { fields, loose, before, written, put, at }: Putting,
): void {
  if ('fields' in part) {
    const own: [string, Code][] = []
    for (const { name, value } of part.fields) {
      const key = fieldKey(p, name)
      put(key, p.value(value, type?.fields.get(key)))
      own.push([key, fields.get(key) ?? p.refuse(DUORYN.unfinished(), at)])
    }
    written.push(own)
    return
  }
  const either = eitherOf(part.spread)
  if (either && !either.names.some((name) => fields.has(name))) {
    const test = p.fresh('has')
    before.push(`let ${test} = ${p.test(either.test)}`)
    p.hold(test, { code: test, type: FLAG })
    const own: NamedField[] = []
    for (const name of either.names) {
      const [then, otherwise] = either.sides.map((side) => side.get(name) ?? NONE_THERE)
      if (!then || !otherwise) continue
      const value: Value = { op: 'choice', test: held(test), then, otherwise }
      put(name, p.value(value, type?.fields.get(name)))
      loose.add(name)
      const code = fields.get(name) ?? p.refuse(DUORYN.unfinished(), at)
      own.push([name, code, either.sides.every((side) => isAlwaysValue(p, side.get(name)))])
    }
    written.push(own)
    return
  }
  const from = there(p, p.value(part.spread))
  if (from.type.is !== 'record') {
    p.refuse(DUORYN.otherType(typeText(from.type), 'an object'))
    return
  }
  const all = p.fresh('all')
  written.push({ ...from, code: all })
  const carries = type !== undefined && p.around.carried(type)
  // `{ ...stage, cap }` where fewer fields are wanted: nobody reads the others.
  const kept = [...from.type.fields].filter(
    ([key]) => !type || type.tuple || type.fields.has(key) || !(carries || p.loosens()),
  )
  before.push(`let ${kept.length || carries ? all : '_'} = ${from.code}`)
  for (const [key, of] of kept) {
    const blank = p.around.blanks.in(from.type, key)
    const value: Code = { code: `${all}.${fieldName(key)}`, type: of, ...originOf(from), blank }
    const under = mayLack(of) ? fields.get(key) : undefined
    put(key, under ? spreadOver(p, { ...from, code: all }, value, under, key) : value)
    if (mayLack(of) && !under) loose.add(key)
  }
}

/** The record of these fields. */
function finished(
  p: Printer,
  fields: Fields,
  before: readonly string[],
  type: RecordType | undefined,
  given: boolean,
  written: readonly LiteralPart[],
  isMixed: boolean,
): Code {
  const own: RecordType = {
    is: 'record',
    name: type?.name,
    fields: new Map([...fields].map(([key, { type: of }]) => [key, of])),
  }
  const all = type ? asWanted(p, own, type) : own
  const code = [...all.fields].map(([key, of]) => {
    const value = fields.get(key)
    const none = of.is === 'markup' ? '""' : value ? '' : p.none(of)
    p.around.blanks.put(all, key, of, value)
    return `${fieldName(key)}: ${value ? p.fit(value, of, given) : none}`
  })
  const order = [...all.fields.keys()].filter((key) => fields.has(key))
  const isWhole =
    !isMixed &&
    written.every((part) => !('code' in part) || isSpread(p, part, all)) &&
    [...own.fields.keys()].every((key, i) => key === order[i])
  code.push(...ofLiteral(p, all, written, isWhole))
  return {
    code: p.block(before, `${p.typed(all)} { ${code.join(', ')} }`),
    type: all,
  }
}

/** Whether `to` has all that a spread of `from` gives it. */
const isSpread = (p: Printer, from: Code, to: RecordType): boolean =>
  from.type.is === 'record' && isPlainly(p, from) && hasNames(to, from.type)

/** The type of a record with the fields of `own` where one of the type `type` is wanted. */
function asWanted(p: Printer, own: RecordType, type: RecordType): RecordType {
  const order = [...type.fields.keys()].filter((key) => own.fields.has(key))
  const left = [...type.fields].filter(([key]) => !own.fields.has(key))
  if (order.length < own.fields.size || left.some(([, of]) => of.is !== 'markup' && !mayLack(of)))
    return p.refuse(DUORYN.otherType(fieldsOf(own), fieldsOf(type)))
  if ([...own.fields.keys()].every((key, i) => key === order[i])) return type
  // TypeScript has the fields of a type that nobody wrote in an order of its own.
  if (type.name !== undefined) {
    if (p.around.carried(type) || p.loosens()) return type
    p.refuse(DUORYN.fieldOrder(fieldsOf(type)))
  }
  const fields = [...own.fields].map(([key, of]) => [key, type.fields.get(key) ?? of] as const)
  const { leftOut } = type
  return { is: 'record', name: undefined, fields: new Map(fields), ...(leftOut && { leftOut }) }
}
