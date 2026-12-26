/** Functions that make a value of a type out of JSON that a schema has checked. */

import { missing, type Type, typeText } from '../targets/types.ts'
import { text } from './names.ts'
import { type Around, fieldName, typeCode } from './print.ts'
import { DUORYN } from './rules.ts'

/** The takers of a module, one for each type. */
export class Takers {
  private readonly names = new Map<string, string>()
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
