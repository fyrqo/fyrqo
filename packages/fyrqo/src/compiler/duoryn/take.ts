/** Functions that make a value of a type out of JSON that a schema has checked. */

import { isRecord } from '#config/guards'
import { missing, type Type, typeText } from '../targets/types.ts'
import { HALF } from './errors.ts'
import { text } from './names.ts'
import { holdsRecord } from './origin.ts'
import { type Around, fieldName, typeCode } from './print.ts'
import { DUORYN } from './rules.ts'

/** Whether something in the type may be missing. A type in itself has a list or a missing value between. */
function holdsMissing(type: Type, seen: readonly Type[] = []): boolean {
  if (seen.includes(type)) return false
  if (type.is === 'record')
    return [...type.fields.values()].some((of) => holdsMissing(of, [...seen, type]))
  return type.is === 'list' ? holdsMissing(type.of, seen) : missing(type) !== undefined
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
    const key = `${of} ${missing(type) ?? ''}`
    const known = this.names.get(key)
    if (known) return known
    const name = `take_${this.names.size}`
    this.names.set(key, name)
    this.around.helpers.add('js_never')
    const other = `else { return js_never<${of}>() }`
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
    const slowly = `match readJson(_t.asBytes()) { Ok(_j) { return if ${fits}(_j) { Ok(${take}(_j)) } else { Err(${text(HALF)}) } } Err(_why) { return Err(${text(HALF)}) } }`
    const quick = holdsMissing(type)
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
    const [fits, take, exact] = [this.fits(type, at), this.taker(type, at), this.exact(type)]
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
  exact(type: Type): string | undefined {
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
    if (type.is === 'maybe')
      return ['Items(_)', 'Fields(_, _)']
        .map((c) => `${c} { ${this.exact(type.of)}(_x) }`)
        .join(' ')
    const fields = type.is === 'record' ? [...type.fields] : []
    const inner = fields.flatMap(([name, of]) => {
      const check = this.exact(of)
      return check ? [`${check}(fieldOf(_n, _v, ${text(name)}))`] : []
    })
    const names = `inOrder(_n, [${fields.map(([name]) => text(name)).join(', ')}])`
    return `Fields(_n, _v) { ${[fields.length ? names : '_n.len == 0', ...inner].join(' && ')} }`
  }

  private key(type: Type): string {
    return `${typeCode(this.around, type)} ${missing(type) ?? ''}`
  }

  /** The name of the function that tells whether JSON is a `type`, whatever other fields it has. */
  private fits(type: Type, at: number): string {
    const key = this.key(type)
    const known = this.checks.get(key)
    if (known) return known
    const name = `is_${this.checks.size}`
    this.checks.set(key, name)
    this.code.push(
      `private fn ${name}(_x: Json) -> Bool { return match _x { ${this.tests(type, at)} else { false } } }`,
    )
    return name
  }

  private tests(type: Type, at: number): string {
    switch (type.is) {
      case 'text':
        return 'Word(_) { true }'
      case 'number':
        return 'Number(_) { true }'
      case 'flag':
        return 'Flag(_) { true }'
      case 'list':
        return `Items(_v) { _v.all(_i => ${this.fits(type.of, at)}(_i)) }`
      case 'maybe': {
        const empty = type.empty === 'null' ? 'Null { true }' : 'Missing { true }'
        const some = this.fits(type.of, at)
        return [empty, ...['Word(_)', ...PRESENT].map((c) => `${c} { ${some}(_x) }`)].join(' ')
      }
      case 'record': {
        const all = [...type.fields].map(
          ([name, of]) => `${this.fits(of, at)}(fieldOf(_n, _v, ${text(name)}))`,
        )
        return `Fields(_n, _v) { ${all.join(' && ') || 'true'} }`
      }
      default:
        return this.around.refuse(DUORYN.type(typeText(type)), at)
    }
  }

  private cases(type: Type, at: number): string[] {
    switch (type.is) {
      case 'text':
        return ['Word(_v) { return _v }']
      case 'number':
        return ['Number(_v) { return _v }']
      case 'flag':
        return ['Flag(_v) { return _v }']
      case 'list': {
        const item = this.taker(type.of, at)
        return [`Items(_v) { return _v.map(_i => ${item}(_i)) }`]
      }
      case 'maybe': {
        const none = `return None<${typeCode(this.around, type.of)}>()`
        const some = this.taker(type.of, at)
        const empty = [
          ...(type.empty === 'null' ? [] : [`Missing { ${none} }`]),
          ...(type.empty === 'undefined' ? [] : [`Null { ${none} }`]),
        ]
        return type.empty === 'either'
          ? this.around.refuse(DUORYN.whichMissing(), at)
          : [
              ...empty,
              `Word(_v) { return Some(${some}(_x)) }`,
              ...PRESENT.map((c) => `${c} { return Some(${some}(_x)) }`),
            ]
      }
      case 'record': {
        const fields = [...type.fields].map(
          ([name, of]) =>
            `${fieldName(name)}: ${this.taker(of, at)}(fieldOf(_n, _v, ${text(name)}))`,
        )
        return [`Fields(_n, _v) { return ${typeCode(this.around, type)} { ${fields.join(', ')} } }`]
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
