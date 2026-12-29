/** The `.duo` functions of an app, as the compiled server calls them. */
import {
  type DuoCallable,
  FLAG,
  fieldName,
  listOf,
  NUMBER,
  PLAIN,
  type RecordNames,
  type RecordType,
  TEXT,
  type Type,
  text,
} from '#compiler/duoryn'
import type { DuoField, DuoOutput, DuoShape } from './duo-compiler.ts'

export type Json = Record<string, unknown>

/** `into`: a value of JavaScript goes to Duoryn. `out`: one comes back. */
type Way = 'into' | 'out'

const NOTHING: Type = { is: 'nothing', empty: 'undefined' }

const inside = (duo: string, around: 'List' | 'Option' | 'Result'): string | undefined =>
  duo.startsWith(`${around}<`) ? duo.slice(around.length + 1, -1) : undefined

/** The types of one `.duo` file in both languages, and the code that makes the one of the other. */
class Crossing {
  private readonly shapes: ReadonlyMap<string, DuoShape>
  private readonly made: Record<Way, Map<string, RecordType>> = { into: new Map(), out: new Map() }

  constructor(
    /** What the program calls the file. */
    private readonly file: string,
    shapes: readonly DuoShape[],
  ) {
    this.shapes = new Map(shapes.map((shape) => [shape.name, shape]))
  }

  /** Whether the program has a form for all of a type. `seen`: what is being looked at. */
  crosses(duo: string, seen: readonly string[] = []): boolean {
    const item = inside(duo, 'List')
    if (item !== undefined) return this.crosses(item, seen)
    const some = inside(duo, 'Option')
    if (some !== undefined) return !some.startsWith('Option<') && this.crosses(some, seen)
    if (['Int', 'Float', 'Text', 'Bool'].includes(duo) || seen.includes(duo)) return true
    const shape = this.shapes.get(duo)
    if (!shape) return false
    return (shape.fields ?? []).every(({ type }) => this.crosses(type, [...seen, duo]))
  }

  /** What a type that crosses is to JavaScript. */
  typeOf(duo: string, way: Way): Type {
    const item = inside(duo, 'List')
    if (item !== undefined) return listOf(this.typeOf(item, way))
    const some = inside(duo, 'Option')
    if (some !== undefined) return { is: 'maybe', of: this.typeOf(some, way), empty: 'null' }
    if (duo === 'Int' || duo === 'Float') return NUMBER
    if (duo === 'Bool') return FLAG
    const fields = this.shapes.get(duo)?.fields
    if (!fields) return TEXT
    const known = this.made[way].get(duo)
    if (known) return known
    const record: RecordType = { is: 'record', name: duo, fields: new Map() }
    this.made[way].set(duo, record)
    for (const { json, type, optional } of fields) {
      const of = this.typeOf(type, way)
      const lacks = way === 'into' && optional
      record.fields.set(json, lacks ? { is: 'maybe', of, empty: 'undefined' } : of)
    }
    return record
  }

  /** `value` of the one language as code of the other, which may fail. `at`: the code of the parameter's name. */
  code(value: string, duo: string, way: Way, at: string): string {
    if (duo === 'Int')
      return way === 'into' ? `wholeNumber(${value}, ${at})?` : `safeNumber(${value})?`
    if (duo === 'Float') return way === 'into' ? `realNumber(${value}, ${at})?` : value
    if (duo === 'Text' || duo === 'Bool') return value
    // A name of its own at each depth.
    const own = `of${duo.split('<').length}`
    const item = inside(duo, 'List')
    if (item !== undefined) {
      const each = this.code(own, item, way, at)
      return each === own ? value : `${value}.map(${own} => ${each})`
    }
    const some = inside(duo, 'Option')
    if (some !== undefined) {
      const each = this.code(own, some, way, at)
      return each === own
        ? value
        : `(match ${value} { Some(${own}) { Some(${each}) } None { None } })`
    }
    return `${this.nameOf(duo, way)}(${value}${way === 'into' ? `, ${at}` : ''})?`
  }

  private nameOf(duo: string, way: Way): string {
    return `${this.file}_${way}_${duo}`
  }

  /** Adds the functions to `found` that turn the records and enums in the type `duo` around. */
  functions(duo: string, way: Way, records: RecordNames, found: Map<string, string>): void {
    for (const [name] of duo.matchAll(/\w+/g)) {
      const { fields, names } = this.shapes.get(name) ?? {}
      const own = this.nameOf(name, way)
      if (found.has(own) || !(fields || names)) continue
      found.set(own, '')
      for (const { type } of fields ?? []) this.functions(type, way, records, found)
      const theirs = `${this.file}.${name}`
      const ours = records.named(this.typeOf(name, way))
      const isInto = way === 'into'
      const body = !fields
        ? enumCode(theirs, names ?? [], way)
        : isInto
          ? this.recordInto(theirs, fields)
          : this.recordOut(ours, name, fields, records)
      const [from, to] = isInto ? [`${ours}, at: Text`, theirs] : [theirs, ours]
      found.set(own, `private fn ${own}(from: ${from}) -> Result<${to}> { ${body} }`)
    }
  }

  private recordOut(
    ours: string,
    name: string,
    fields: readonly DuoField[],
    records: RecordNames,
  ): string {
    const type = this.typeOf(name, 'out')
    const all = [
      ...fields.map(
        (of) => `${fieldName(of.json)}: ${this.code(`from.${of.name}`, of.type, 'out', '')}`,
      ),
      ...(type.is === 'record' ? records.more(type) : []),
    ]
    return `return Ok(${ours} { ${all.join(', ')} })`
  }

  /** What makes a record of Duoryn. A field with a default has that until the value is there. */
  private recordInto(theirs: string, fields: readonly DuoField[]): string {
    const isLate = ({ type, optional }: DuoField): boolean =>
      optional && !type.startsWith('Option<')
    const now = fields.flatMap((of) => {
      if (isLate(of)) return []
      const given = `from.${fieldName(of.json)}`
      if (!of.optional) return [`${of.name}: ${this.code(given, of.type, 'into', 'at')}`]
      // An `Option` may be missing as well as `null`.
      return [
        `${of.name}: (match ${given} { Some(there) { ${this.code('there', of.type, 'into', 'at')} } None { None } })`,
      ]
    })
    const late = fields.filter(isLate)
    const set = late.map(
      (of) =>
        ` match from.${fieldName(of.json)} { Some(there) { made.${of.name} = ${this.code('there', of.type, 'into', 'at')} } None { } }`,
    )
    return `${late.length ? 'var' : 'let'} made = ${theirs} { ${now.join(', ')} }${set.join('')} return Ok(made)`
  }
}

/** The names of an enum and the texts that JSON has for them. */
function enumCode(theirs: string, names: NonNullable<DuoShape['names']>, way: Way): string {
  if (way === 'out')
    return `return Ok(match from { ${names.map((of) => `${theirs}.${of.name} { ${text(of.json)} }`).join(' ')} })`
  const cases = names.map((of) => `${text(of.json)} { return Ok(${theirs}.${of.name}) }`).join(' ')
  const all = names.map(({ json }) => json).join(' or ')
  return `match from { ${cases} else { return Err(${text(PLAIN)} + at + ${text(`: expected ${all}, found another text`)}) } }`
}

/** The functions of `.duo` files that endpoints can call, each with the code of what calls it. */
export function callables(files: readonly DuoOutput[]): DuoCallable[] {
  return files.flatMap((file, m) => {
    const crossing = new Crossing(`m${m}`, file.shapes)
    return file.functions.flatMap((fn): DuoCallable[] => {
      const result = inside(fn.result, 'Result') ?? fn.result
      const isEmpty = result === ''
      if (![...fn.takes, ...(isEmpty ? [] : [result])].every((duo) => crossing.crosses(duo)))
        return []
      const name = `d${m}_${fn.name}`
      const params = fn.takes.map((duo) => crossing.typeOf(duo, 'into'))
      const gives = isEmpty ? NOTHING : crossing.typeOf(result, 'out')
      const effects = fn.needs.length > 0
      const code = (records: RecordNames): string[] => {
        const { named } = records
        const given = fn.takes.map((duo, i) =>
          crossing.code(`a${i}`, duo, 'into', text(fn.parameters[i] ?? '')),
        )
        const types = params.map((type, i) => `a${i}: ${named(type)}`).join(', ')
        const uses = effects ? ` uses ${[...new Set([...fn.needs, 'workspace'])].join(', ')}` : ''
        const call = `m${m}.${fn.name}(${given.join(', ')})`
        const back = crossing.code('value', result, 'out', '')
        const body = isEmpty
          ? `${call} return Ok(false)`
          : fn.gives === 'result'
            ? `match ${call} { Ok(value) { return Ok(${back}) } Err(reason) { return Err(${text(PLAIN)} + reason) } }`
            : `let value = ${call} return Ok(${back})`
        const found = new Map<string, string>()
        for (const duo of fn.takes) crossing.functions(duo, 'into', records, found)
        if (!isEmpty) crossing.functions(result, 'out', records, found)
        return [
          ...found.values(),
          `private fn ${name}(${types}) -> Result<${named(gives)}>${uses} { ${effects ? 'doesOnce() ' : ''}${body} }`,
        ]
      }
      return [{ name, params, gives, effects, code, from: `duo:${file.name}`, exported: fn.name }]
    })
  })
}
