/** Object literals of the form as records of Duoryn. */

import type { RecordPart, Value } from '../targets/form.ts'
import { missing, present, type RecordType, type Type, typeText } from '../targets/types.ts'
import { made, originOf } from './origin.ts'
import { type Code, fieldName, fieldsOf, type Printer, sameNames } from './print.ts'
import { DUORYN } from './rules.ts'
import { type Of, there } from './values.ts'

/** The fields that a literal has so far, in the order that JavaScript gives them. */
type Fields = Map<string, Code>

const fieldKey = (p: Printer, key: string | Value): string => {
  if (typeof key === 'string') return key
  return key.op === 'text' ? key.value : p.refuse(DUORYN.computedField())
}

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
  const type = wanted?.is === 'record' ? wanted : undefined
  const fields: Fields = new Map()
  const before: string[] = []
  const spreads = parts.some((part) => 'spread' in part)
  const sources: Code[] = []
  /** Fields that JavaScript may not have, though Duoryn has a missing value for them. */
  const loose = new Set<string>()
  const put = (key: string, code: Code): void => {
    if (isIndex(key)) p.refuse(DUORYN.numberField(key), at)
    // The place of the field depends on whether it was there.
    if (loose.has(key) && [...fields.keys()].at(-1) !== key) p.refuse(DUORYN.spreadOver(key), at)
    loose.delete(key)
    if (!spreads && !unseen) {
      fields.set(key, code)
      return
    }
    const name = p.fresh(key)
    before.push(`let ${name} = ${code.code}`)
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
  before.push(`let ${all} = ${from.code}`)
  for (const [key, of] of from.type.fields) {
    const open = missing(of) === 'undefined'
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
  if (
    order.length < own.fields.size ||
    left.some(([, of]) => of.is !== 'markup' && missing(of) !== 'undefined')
  )
    return p.refuse(DUORYN.otherType(fieldsOf(own), fieldsOf(type)))
  if ([...own.fields.keys()].every((key, i) => key === order[i])) return type
  // TypeScript has the fields of a type that nobody wrote in an order of its own.
  if (type.name !== undefined || !sameNames(own, type)) p.refuse(DUORYN.fieldOrder(fieldsOf(type)))
  const fields = [...own.fields].map(([key, of]) => [key, type.fields.get(key) ?? of] as const)
  return { is: 'record', name: undefined, fields: new Map(fields) }
}
