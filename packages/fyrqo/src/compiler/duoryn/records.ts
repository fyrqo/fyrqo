/** Object literals of the form as records of Duoryn. */

import type { RecordPart, Value } from '../targets/form.ts'
import {
  mayLack,
  missing,
  present,
  type RecordType,
  type Type,
  typeText,
} from '../targets/types.ts'
import type { Code } from './code.ts'
import { made, originOf } from './origin.ts'
import type { Printer } from './print.ts'
import { fieldName, fieldsOf } from './record-types.ts'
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
  const type = wanted?.is === 'record' ? wanted : undefined
  const fields: Fields = new Map()
  const before: string[] = []
  const spreads = parts.some((part) => 'spread' in part)
  const sources: Code[] = []
  const moved = type !== undefined && isMoved(parts, type)
  /** Fields that JavaScript may not have, though Duoryn has a missing value for them. */
  const loose = new Set<string>()
  const put = (key: string, code: Code): void => {
    if (isIndex(key)) p.refuse(DUORYN.numberField(key), at)
    // The place of the field depends on whether it was there.
    if (loose.has(key) && [...fields.keys()].at(-1) !== key) p.refuse(DUORYN.spreadOver(key), at)
    loose.delete(key)
    if (!spreads && !unseen && !moved) {
      fields.set(key, code)
      return
    }
    const name = p.fresh(key)
    before.push(p.bound(name, code))
    fields.set(key, { ...code, code: name, whole: undefined })
  }
  for (const part of parts) fieldsIn(p, part, type, { fields, loose, before, sources, put, at })
  p.here = at
  const all = unseen && type ? inOrder(fields, type) : fields
  const record = finished(p, all, before, type, given)
  // A spread copies all that is there.
  const origin = originOf(...fields.values())
  return { ...record, ...origin, made: origin.made && sources.every(made) }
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
  /** What is spread into it. */
  sources: Code[]
  put(key: string, code: Code): void
  at: number
}

function fieldsIn(
  p: Printer,
  part: RecordPart,
  type: RecordType | undefined,
  { fields, loose, before, sources, put, at }: Putting,
): void {
  if ('fields' in part) {
    for (const { name, value } of part.fields) {
      const key = fieldKey(p, name)
      put(key, p.inside(value, type?.fields.get(key)))
    }
    return
  }
  const from = there(p, p.value(part.spread))
  if (from.type.is !== 'record') {
    p.refuse(DUORYN.otherType(typeText(from.type), 'an object'))
    return
  }
  sources.push(from)
  const all = p.fresh('all')
  // `{ ...stage, cap }` where fewer fields are wanted: nobody reads the others.
  const kept = [...from.type.fields].filter(
    ([key]) => !type || type.tuple || type.fields.has(key) || !p.loosens(),
  )
  before.push(`let ${kept.length ? all : '_'} = ${from.code}`)
  for (const [key, of] of kept) {
    const open = mayLack(of)
    if (open && fields.has(key)) p.refuse(DUORYN.spreadOver(key), at)
    put(key, { code: `${all}.${fieldName(key)}`, type: of, ...originOf(from) })
    if (open) loose.add(key)
  }
}

/** The record of these fields. */
function finished(
  p: Printer,
  fields: Fields,
  before: readonly string[],
  type: RecordType | undefined,
  given: boolean,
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
    return `${fieldName(key)}: ${value ? p.fit(value, of, given) : none}`
  })
  return {
    code: p.block(before, `${p.typed(all)} { ${code.join(', ')} }`),
    type: all,
  }
}

/** The type of a record with the fields of `own` where one of the type `type` is wanted. */
function asWanted(p: Printer, own: RecordType, type: RecordType): RecordType {
  const order = [...type.fields.keys()].filter((key) => own.fields.has(key))
  const left = [...type.fields].filter(([key]) => !own.fields.has(key))
  if (order.length < own.fields.size || left.some(([, of]) => of.is !== 'markup' && !mayLack(of)))
    return p.refuse(DUORYN.otherType(fieldsOf(own), fieldsOf(type)))
  if ([...own.fields.keys()].every((key, i) => key === order[i])) return type
  // TypeScript has the fields of a type that nobody wrote in an order of its own.
  if (type.name !== undefined) {
    if (p.loosens()) return type
    p.refuse(DUORYN.fieldOrder(fieldsOf(type)))
  }
  const fields = [...own.fields].map(([key, of]) => [key, type.fields.get(key) ?? of] as const)
  return { is: 'record', name: undefined, fields: new Map(fields) }
}
