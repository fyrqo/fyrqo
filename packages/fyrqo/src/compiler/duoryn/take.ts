/** Functions that make a value of a type out of JSON that a schema has checked. */

import { isRecord } from '#config/guards'
import { type Empty, missing, type RecordType, type Type, typeText } from '../targets/types.ts'
import { recordsIn } from './carried.ts'
import { type Around, NOTHING } from './code.ts'
import { HALF } from './errors.ts'
import { text } from './names.ts'
import { holdsRecord } from './origin.ts'
import { CARRIED, fieldName, typeCode } from './record-types.ts'
import { DUORYN } from './rules.ts'

/** How many items the lists in the type always have, which their code does not say. */
const placesIn = (type: Type, seen: readonly Type[] = []): string => {
  if (seen.includes(type)) return ''
  if (type.is === 'record')
    return [...type.fields.values()].map((of) => placesIn(of, [...seen, type])).join()
  if (type.is === 'maybe') return `${type.empty}?${placesIn(type.of, seen)}`
  if (type.is === 'table') return `{${placesIn(type.of, seen)}}`
  return type.is === 'list' ? `${type.places ?? ''}[${placesIn(type.of, seen)}]` : ''
}

/** Whether there is a case for all that JSON has, so that Duoryn takes no `else`. */
const takesAll = (type: Type): boolean => type.is === 'maybe' && missing(type) === 'either'

/** What JSON has for a missing value. */
const emptyCases = (empty: Empty): string[] => [
  ...(empty === 'null' ? [] : ['Missing']),
  ...(empty === 'undefined' ? [] : ['Null']),
]

/** Whether something in the type may be missing, or is a list that has to have so many items. A type in itself has a list or a missing value between. */
function holdsMissing(type: Type, seen: readonly Type[] = []): boolean {
  if (seen.includes(type)) return false
  // The quick way has no form for a list whose items are of different types.
  if (type.is === 'record' && type.tuple) return true
  if (type.is === 'record')
    return [...type.fields.values()].some((of) => holdsMissing(of, [...seen, type]))
  if (type.is === 'table') return holdsMissing(type.of, seen)
  if (type.is === 'list') return type.places !== undefined || holdsMissing(type.of, seen)
  return type.is === 'big' || type.is === 'mixed' || missing(type) !== undefined
}

/**
 * The type with the fields of its objects as `schema` has them, which is how the check gives them: TypeScript has those of
 * a type that nobody wrote in the order of the alphabet.
 */
export function inSchemaOrder(type: Type, schema: unknown, root = schema): Type {
  if (!isRecord(schema)) return type
  if (typeof schema.$ref === 'string') {
    const [, defs = '', name = ''] = /^#\/(\$defs|definitions)\/([^/~]+)$/.exec(schema.$ref) ?? []
    const all = isRecord(root) ? root[defs] : undefined
    const of = isRecord(all) ? all[name] : undefined
    // One that is within itself has a type with a name.
    return isRecord(of) && of !== schema && type.is === 'record' && type.name === undefined
      ? inSchemaOrder(type, of, root)
      : type
  }
  if (type.is === 'list') return { ...type, of: inSchemaOrder(type.of, schema.items, root) }
  if (type.is === 'table')
    return { ...type, of: inSchemaOrder(type.of, schema.additionalProperties, root) }
  if (type.is === 'maybe') return { ...type, of: inSchemaOrder(type.of, schema, root) }
  const { properties } = schema
  if (type.is !== 'record' || !isRecord(properties)) return type
  const names = Object.keys(properties).filter((name) => type.fields.has(name))
  const fields = [...new Set([...names, ...type.fields.keys()])].flatMap((name) => {
    const of = type.fields.get(name)
    return of ? [[name, inSchemaOrder(of, properties[name], root)] as const] : []
  })
  return { ...type, fields: new Map(fields) }
}

/** The takers of a module, one for each type. */
export class Takers {
  private readonly names = new Map<string, string>()
  private readonly readers = new Map<string, string>()
  private readonly pickers = new Map<string, string>()
  private readonly checks = new Map<string, string>()
  private readonly exacts = new Map<string, string>()
  readonly code: string[] = []

  constructor(private readonly around: Around) {}

  /** The name of the function that takes a `type`. What the check let through always has it. */
  taker(type: Type, at: number): string {
    const of = typeCode(this.around, type)
    const key = this.key(type)
    const known = this.names.get(key)
    if (known) return known
    const name = `take_${this.names.size}`
    this.names.set(key, name)
    if (!takesAll(type)) this.around.helpers.add('js_never')
    const other = takesAll(type) ? '' : `else { return js_never<${of}>() }`
    this.code.push(
      `private fn ${name}(_x: Json) -> ${of} {\n    match _x {\n        ${this.cases(type, at).join('\n        ')}\n        ${other}\n    }\n}`,
    )
    return name
  }

  /**
   * The name of the function that makes a `type` of the text of JSON that nobody has checked. The quick way is for what
   * has no missing value: where one may be `null` or left out, only the long way tells which.
   */
  reader(type: Type, at: number): string {
    const of = typeCode(this.around, type)
    const known = this.readers.get(this.key(type))
    if (known) return known
    const name = `read_${this.readers.size}`
    this.readers.set(this.key(type), name)
    const [fits, take] = [this.fits(type, at), this.taker(type, at)]
    // The text is that of `JSON.stringify` already, so it is what a record of it carries.
    const isCarried = type.is === 'record' && this.around.carried(type)
    const made = isCarried
      ? `match _j { Fields(_n, _v) { return if ${fits}(_j) { Ok(${this.record(type, at, '_t')}) } else { Err(${text(HALF)}) } } else { return Err(${text(HALF)}) } }`
      : `return if ${fits}(_j) { Ok(${take}(_j)) } else { Err(${text(HALF)}) }`
    const slowly = `match readJson(_t.asBytes()) { Ok(_j) { ${made} } Err(_why) { return Err(${text(HALF)}) } }`
    const quick =
      holdsMissing(type) || this.carries(type)
        ? slowly
        : `match fromJson<${of}>(_t) { Ok(_v) { return Ok(_v) } Err(_other) { ${slowly} } }`
    this.code.push(`private fn ${name}(_t: Text) -> Result<${of}> { ${quick} }`)
    return name
  }

  /**
   * The name of the function that makes a `type` of JSON that was read and that nobody has checked. Where an object has
   * other fields than the type, or in another order, the JavaScript goes on: it would show all of them.
   */
  picker(type: Type, at: number): string {
    const known = this.pickers.get(this.key(type))
    if (known) return known
    const name = `pick_${this.pickers.size}`
    this.pickers.set(this.key(type), name)
    const [fits, take, exact] = [
      this.fits(type, at),
      this.taker(type, at),
      this.carries(type) ? undefined : this.exact(type),
    ]
    const is = `${fits}(_x)${exact ? ` && ${exact}(_x)` : ''}`
    this.code.push(
      `private fn ${name}(_x: Json) -> Result<${typeCode(this.around, type)}> { return if ${is} { Ok(${take}(_x)) } else { Err(${text(HALF)}) } }`,
    )
    return name
  }

  /**
   * The name of the function that tells whether checked JSON has the fields of the type in its order and no others, or none
   * when there is no object in it.
   */
  private exact(type: Type): string | undefined {
    if (!holdsRecord(type)) return undefined
    const key = this.key(type)
    const known = this.exacts.get(key)
    if (known) return known
    const name = `exact_${this.exacts.size}`
    this.exacts.set(key, name)
    this.code.push(
      `private fn ${name}(_x: Json) -> Bool { return match _x { ${this.alone(type)} else { true } } }`,
    )
    return name
  }

  private alone(type: Type): string {
    if (type.is === 'list') return `Items(_v) { _v.all(_i => ${this.exact(type.of)}(_i)) }`
    if (type.is === 'table') return `Fields(_n, _v) { _v.all(_i => ${this.exact(type.of)}(_i)) }`
    if (type.is === 'maybe')
      return ['Items(_)', 'Fields(_, _)']
        .map((c) => `${c} { ${this.exact(type.of)}(_x) }`)
        .join(' ')
    const fields = type.is === 'record' ? [...type.fields] : []
    const inner = fields.flatMap(([name, of]) => {
      const check = this.exact(of)
      return check ? [`${check}(fieldOf(_n, _v, ${text(name)}))`] : []
    })
    if (type.is === 'record' && type.tuple) {
      const items = fields.flatMap(([name, of]) => {
        const check = this.exact(of)
        return check ? [`${check}(_v[${name}])`] : []
      })
      return `Items(_v) { ${items.join(' && ') || 'true'} }`
    }
    const names = `inOrder(_n, [${fields.map(([name]) => text(name)).join(', ')}])`
    return `Fields(_n, _v) { ${[fields.length ? names : '_n.len == 0', ...inner].join(' && ')} }`
  }

  private key(type: Type): string {
    return `${typeCode(this.around, type)} ${missing(type) ?? ''} ${placesIn(type)}`
  }

  /** The name of the function that tells whether JSON is a `type`, whatever other fields it has. */
  private fits(type: Type, at: number): string {
    const key = this.key(type)
    const known = this.checks.get(key)
    if (known) return known
    const name = `is_${this.checks.size}`
    this.checks.set(key, name)
    this.code.push(
      `private fn ${name}(_x: Json) -> Bool { return match _x { ${this.tests(type, at)}${takesAll(type) ? '' : ' else { false }'} } }`,
    )
    return name
  }

  private tests(type: Type, at: number): string {
    switch (type.is) {
      case 'text':
        return 'Word(_) { true }'
      case 'number':
        return 'Number(_) { true }'
      case 'big':
        return 'Word(_v) { decimal(_v).isOk() }'
      case 'flag':
        return 'Flag(_) { true }'
      case 'nothing':
        return `${emptyCases(type.empty).join(' { true } ')} { true }`
      case 'mixed':
        if (type.kinds.includes('big')) this.around.refuse(DUORYN.type(typeText(type)), at)
        return type.kinds.map((is) => this.tests({ is }, at)).join(' ')
      case 'list':
        return `Items(_v) { ${type.places ? `_v.len >= ${type.places} && ` : ''}_v.all(_i => ${this.fits(type.of, at)}(_i)) }`
      case 'table':
        return `Fields(_n, _v) { _v.all(_i => ${this.fits(type.of, at)}(_i)) }`
      case 'maybe': {
        const empty = emptyCases(type.empty).map((none) => `${none} { true }`)
        const some = this.fits(type.of, at)
        const others = ['Word(_)', ...PRESENT, ...(type.of.is === 'maybe' ? ['Null'] : [])]
        return [...empty, ...others.map((c) => `${c} { ${some}(_x) }`)].join(' ')
      }
      case 'record': {
        if (type.tuple) {
          const items = [...type.fields].map(([name, of]) => `${this.fits(of, at)}(_v[${name}])`)
          return `Items(_v) { ${[`_v.len == ${items.length}`, ...items].join(' && ')} }`
        }
        const all = [...type.fields].map(
          ([name, of]) => `${this.fits(of, at)}(fieldOf(_n, _v, ${text(name)}))`,
        )
        return `Fields(_n, _v) { ${all.join(' && ') || 'true'} }`
      }
      default:
        return this.around.refuse(DUORYN.type(typeText(type)), at)
    }
  }

  /** Whether a record in the type carries its JSON. */
  private carries(type: Type): boolean {
    return recordsIn(type).some((one) => this.around.carried(one))
  }

  /** The record of the fields `_n` and `_v`, whose JSON is `json`. */
  private record(type: RecordType, at: number, json: string): string {
    const fields = [...type.fields].map(
      ([name, of]) => `${fieldName(name)}: ${this.taker(of, at)}(fieldOf(_n, _v, ${text(name)}))`,
    )
    if (this.around.carried(type)) fields.push(`${CARRIED}: ${json}`)
    return `${typeCode(this.around, type)} { ${fields.join(', ')} }`
  }

  private cases(type: Type, at: number): string[] {
    switch (type.is) {
      case 'text':
        return ['Word(_v) { return _v }']
      case 'number':
        return ['Number(_v) { return _v }']
      case 'big':
        return ['Word(_v) { return decimal(_v).getOr(decimal(0)) }']
      case 'flag':
        return ['Flag(_v) { return _v }']
      case 'nothing':
        return emptyCases(type.empty).map((none) => `${none} { return ${NOTHING} }`)
      case 'mixed':
        return [
          'Word(_v) { return JsMixed.MixedText(_v) }',
          'Number(_v) { return JsMixed.MixedNumber(_v) }',
          'Flag(_v) { return JsMixed.MixedFlag(_v) }',
        ]
      case 'list': {
        const item = this.taker(type.of, at)
        return [`Items(_v) { return _v.map(_i => ${item}(_i)) }`]
      }
      case 'table': {
        const none = `emptyMap<Text, ${typeCode(this.around, type.of)}>()`
        const value = this.taker(type.of, at)
        return [
          `Fields(_n, _v) { var _all = ${none} for _i in 0.._n.len { _all.put(_n[_i], ${value}(_v[_i])) } return _all }`,
        ]
      }
      case 'maybe': {
        const none = `return None<${typeCode(this.around, type.of)}>()`
        const some = this.taker(type.of, at)
        const empty = emptyCases(type.empty).map((one) => `${one} { ${none} }`)
        return [
          ...empty,
          `Word(_v) { return Some(${some}(_x)) }`,
          ...[...PRESENT, ...(type.of.is === 'maybe' ? ['Null'] : [])].map(
            (c) => `${c} { return Some(${some}(_x)) }`,
          ),
        ]
      }
      case 'record': {
        if (type.tuple) {
          const items = [...type.fields].map(
            ([name, of]) => `${fieldName(name)}: ${this.taker(of, at)}(_v[${name}])`,
          )
          return [`Items(_v) { return ${typeCode(this.around, type)} { ${items.join(', ')} } }`]
        }
        if (this.around.carried(type)) this.around.helpers.add('js_written')
        return [`Fields(_n, _v) { return ${this.record(type, at, 'js_written(_x)')} }`]
      }
      case 'unclear':
        return this.around.refuse(DUORYN.type(type.what), at)
      default:
        return this.around.refuse(DUORYN.type(typeText(type)), at)
    }
  }
}

/** The kinds of JSON that are a value. */
const PRESENT = ['Number(_)', 'Flag(_)', 'Items(_)', 'Fields(_, _)']
