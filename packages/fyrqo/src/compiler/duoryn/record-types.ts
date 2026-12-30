/** The types of the generated code, and the records among them. */
import { mayLack, type RecordType, same, type Type } from '../targets/types.ts'
import type { Around } from './code.ts'
import { ENDPOINT_NEEDS, named } from './names.ts'

/** The fields of a record, for a message. */
export const fieldsOf = (type: RecordType): string =>
  `\`{ ${[...type.fields.keys()].join(', ')} }\``

/** Whether both have the same fields, in any order. */
export const sameNames = (a: RecordType, b: RecordType): boolean =>
  a.fields.size === b.fields.size && hasNames(a, b)

/** Whether each object that is a `type` is a `to` as well, which has more fields that may be missing. */
export const widens = (type: RecordType, to: RecordType): boolean => {
  const order = [...to.fields.keys()].filter((name) => type.fields.has(name))
  return (
    [...type.fields.keys()].every((name, i) => name === order[i]) &&
    [...to.fields].every(([name, of]) => type.fields.has(name) || mayLack(of))
  )
}

/** Whether `a` has all fields of `b`. */
export const hasNames = (a: RecordType, b: RecordType): boolean =>
  [...b.fields.keys()].every((name) => a.fields.has(name))

/** Whether `a` has all fields of `b` but those that an object may be without. */
export const hasNeeded = (a: RecordType, b: RecordType): boolean =>
  [...b.fields].every(([name, of]) => a.fields.has(name) || mayLack(of))

/** Whether an object of this type may have others of the same type in it, as those of a tree have. */
export function holdsItself(type: RecordType): boolean {
  const seen = new Set<Type>()
  const leadsBack = (to: Type): boolean => {
    if (seen.has(to)) return to === type
    seen.add(to)
    if ('of' in to) return leadsBack(to.of)
    return to.is === 'record' && [...to.fields.values()].some(leadsBack)
  }
  return leadsBack(type)
}

/** The Duoryn of a type that has one. */
export function typeCode(around: Around, type: Type): string {
  switch (type.is) {
    case 'text':
    case 'markup':
    case 'json':
    case 'error':
      return 'Text'
    case 'number':
      return 'Float'
    case 'date':
      return 'Float'
    case 'bytes':
      return 'Bytes'
    case 'key':
      around.helpers.add('js_key')
      return 'JsKey'
    case 'mixed':
      around.helpers.add('js_mixed')
      return 'JsMixed'
    case 'big':
      around.helpers.add('js_big')
      return 'Decimal'
    case 'list':
      return `List<${typeCode(around, type.of)}>`
    case 'table':
      return `Map<Text, ${typeCode(around, type.of)}>`
    case 'keyed':
      return `Map<Text, ${typeCode(around, type.of)}>`
    case 'maybe':
      return `Option<${typeCode(around, type.of)}>`
    case 'address':
      around.helpers.add('js_address')
      return 'JsAddress'
    case 'search':
    case 'form':
    case 'headers':
      return 'List<List<Text>>'
    case 'answer':
    case 'acted':
    case 'leaving':
      return 'Answer'
    case 'received':
      return 'Received'
    case 'part':
      return 'Shown'
    case 'passed':
      return 'Passed'
    case 'function': {
      if (type.closed) return 'Bool'
      const [gives = '', ...params] = [type.gives, ...type.params].map((of) => typeCode(around, of))
      return `fn(${params.join(', ')}) -> Result<${gives}> uses ${ENDPOINT_NEEDS}`
    }
    case 'instance':
      return typeCode(around, type.of)
    case 'record': {
      const known = around.records.find((r) => same(r.type, type))
      if (known) return known.name
      const name = named('R_', type.name ?? 'fields', around.taken)
      around.records.push({ type, name })
      return name
    }
    default:
      // What is always missing has the type of `NOTHING`.
      return 'Bool'
  }
}

/** The field with the JSON that a record was made of (`carried.ts`). */
export const CARRIED = 'json_text'

export const fieldName = (name: string): string => named('f_', name, new Set())

/** The declarations of the records, each with the fields that JSON shows. */
export function recordCode(around: Around): string[] {
  const out: string[] = []
  // The type of a field may be one more record.
  for (let i = 0; i < around.records.length; i++) {
    const record = around.records[i]
    if (!record) continue
    const fields = [...record.type.fields].map(
      ([name, type]) => `${fieldName(name)}: ${typeCode(around, type)} as ${JSON.stringify(name)}`,
    )
    if (around.carried(record.type)) fields.push(`${CARRIED}: Text`)
    out.push(`record ${record.name} { ${fields.join(', ')} }`)
  }
  return out
}
