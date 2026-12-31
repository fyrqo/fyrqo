import { parseSync } from 'oxc-parser'
import { record, records } from '#config/guards'

/** Types of the language and the platform that a detail may name without a word of where they are from. */
const KNOWN = new Set([
  'Array',
  'ReadonlyArray',
  'Record',
  'Partial',
  'Date',
  'File',
  'Blob',
  'URL',
])
const KEYWORDS: Record<string, string> = {
  TSStringKeyword: 'string',
  TSNumberKeyword: 'number',
  TSBooleanKeyword: 'boolean',
  TSNullKeyword: 'null',
  TSVoidKeyword: 'void',
  TSUndefinedKeyword: 'undefined',
  TSUnknownKeyword: 'unknown',
  TSAnyKeyword: 'any',
}
const PACKAGE = /^(?:@[\w.-]+\/)?[\w.-]+$/

/** Where the manifest says that the name at a place of the text is imported from (`type.references` of the standard). */
type Origin = (name: string, at: number) => string | undefined

/**
 * A type of a manifest as this file writes it, never as it stands there: a manifest is data and may hold any text.
 * `undefined` for a form that is not known here.
 */
function rewritten(node: unknown, from: Origin): string | undefined {
  const type = record(node)
  if (typeof type?.type !== 'string') return
  const all = (nodes: unknown, joined: string): string | undefined => {
    const made = records(nodes).map((each) => rewritten(each, from))
    return made.length > 0 && made.every((each) => each !== undefined)
      ? made.join(joined)
      : undefined
  }
  const around = (inner: string | undefined, before: string, after: string): string | undefined =>
    inner === undefined ? undefined : before + inner + after
  switch (type.type) {
    case 'TSLiteralType': {
      const value = record(type.literal)?.value
      return ['string', 'number', 'boolean'].includes(typeof value)
        ? JSON.stringify(value)
        : undefined
    }
    case 'TSUnionType':
      return all(type.types, ' | ')
    case 'TSIntersectionType':
      return all(type.types, ' & ')
    case 'TSParenthesizedType':
      return around(rewritten(type.typeAnnotation, from), '(', ')')
    case 'TSArrayType':
      return around(rewritten(type.elementType, from), '', '[]')
    case 'TSTupleType':
      return around(all(type.elementTypes, ', '), '[', ']')
    case 'TSTypeLiteral':
      return fields(records(type.members), from)
    case 'TSTypeReference': {
      const { name, start } = record(type.typeName) ?? {}
      if (typeof name !== 'string' || typeof start !== 'number') return
      const place = from(name, start)
      // Only the package knows it: with `unknown`, a handler that names the package's own type would be refused.
      if (place === undefined && !KNOWN.has(name)) return 'any'
      const own = place ? `import(${JSON.stringify(place)}).${name}` : name
      const given = record(type.typeArguments)
      return given ? around(all(given.params, ', '), `${own}<`, '>') : own
    }
    default:
      return KEYWORDS[type.type]
  }
}

function fields(members: Record<string, unknown>[], from: Origin): string | undefined {
  const made = members.map((member) => {
    const key = record(member.key)
    const name = key?.type === 'Identifier' ? key.name : key?.value
    const type = rewritten(record(member.typeAnnotation)?.typeAnnotation, from)
    if (member.type !== 'TSPropertySignature' || member.computed || typeof name !== 'string')
      return undefined
    return type && `${JSON.stringify(name)}${member.optional ? '?' : ''}: ${type}`
  })
  return made.every((field) => field) ? `{ ${made.join('; ')} }` : undefined
}

/**
 * What a handler finds in `event.detail`, by the type that a manifest has for the event. A name that it says where to
 * import from is that type, where `reaches` finds the package.
 */
export function eventDetail(
  type: Record<string, unknown> | undefined,
  reaches: (name: string) => boolean,
): string {
  const { text } = type ?? {}
  if (typeof text !== 'string') return 'unknown'
  const { program, errors, comments } = parseSync('detail.ts', `type T = ${text}`)
  const [only, more] = program.body
  if (errors.length > 0 || comments.length > 0 || more) return 'unknown'
  const event = record(record(only)?.typeAnnotation)
  const [detail] = records(record(event?.typeArguments)?.params)
  if (record(event?.typeName)?.name !== 'CustomEvent' || !detail) return 'unknown'
  const references = records(type?.references)
  const written = rewritten(detail, (name, at) => {
    const found =
      references.find((each) => each.name === name && each.start === at - 'type T = '.length) ??
      references.find((each) => each.name === name && each.start === undefined)
    const place = found?.package
    if (typeof place !== 'string') return
    // The standard's word for what the platform has.
    if (place === 'global:') return ''
    return PACKAGE.test(place) && reaches(place) ? place : undefined
  })
  return written === undefined || written === 'any' ? 'unknown' : written
}
