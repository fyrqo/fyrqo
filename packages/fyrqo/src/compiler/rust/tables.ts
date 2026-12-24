/**
 * Data that is written out: a table in a module, an imported `.json` file. As Rust code, 500 rows took `rustc` half a
 * minute and more than a gigabyte. So it goes into the program as JSON (`fyrqo::js::from_json`), which is read when the
 * value is made. Of a table with some code in it (`unit: KG`, `sold: undefined`), only that is Rust code.
 */
import { unwrapTs } from '../ast.ts'
import type { Node } from './emit.ts'

/** A literal of so many characters in the source is a table. A shorter one costs `rustc` nothing that anyone notices. */
const TABLE = 2000

/** Begins the text that stands in the JSON for a part that is code: this character, which no text has, and its number. */
const PART = '\u{10ffff}'

/** `text` as JSON. Rust text has no half of an emoji: it is `�` there, also in a literal that is written as code. */
const textJson = (text: string): string => JSON.stringify(text.replace(/\p{Surrogate}/gu, '\ufffd'))

/** `value`, which came from JSON, as JSON again. */
export function dataJson(value: unknown): string {
  if (typeof value === 'string') return textJson(value)
  if (Array.isArray(value)) return `[${value.map(dataJson).join(',')}]`
  if (typeof value !== 'object' || value === null) return JSON.stringify(value)
  const fields = Object.entries(value)
  return `{${fields.map(([key, v]) => `${textJson(key)}:${dataJson(v)}`).join(',')}}`
}

/** The JSON of one text, number, `true`, `false` or `null`, or `undefined` for anything else (also for `-0`). */
function plainJson(e: Node): string | undefined {
  if (e.type === 'TemplateLiteral' && e.expressions.length === 0)
    return textJson(e.quasis[0].value.cooked)
  const minus = e.type === 'UnaryExpression' && e.operator === '-'
  const { type, raw, value } = minus ? unwrapTs(e.argument) : e
  if (type !== 'Literal') return undefined
  if (typeof value === 'number' && Number.isFinite(value) && (value !== 0 || !minus))
    return minus ? `-${value}` : `${value}`
  if (minus) return undefined
  if (typeof value === 'string') return textJson(value)
  return typeof value === 'boolean' || raw === 'null' ? raw : undefined
}

/** A literal as data. */
export interface Table {
  /** Its JSON, with a text of `PART` and a number for each part. */
  json: string
  /** What is code in it, in order. */
  parts: Node[]
}

const keyOf = (p: Node): string => String(p.key.name ?? p.key.value)

/** `name: value`, with a name that is written out. `__proto__` names the prototype, which is no field. */
const isField = (p: Node): boolean =>
  p.type === 'Property' && p.kind === 'init' && !p.method && !p.computed && keyOf(p) !== '__proto__'

/** Writes a literal's JSON to `out`. `place` gives the number of a part, which has none. Returns how many values do. */
function write(node: Node, out: string[], place: (part: Node) => number): number {
  const e = unwrapTs(node)
  const items: (Node | null)[] = e.type === 'ArrayExpression' ? e.elements : []
  const fields: Node[] = e.type === 'ObjectExpression' ? e.properties : []
  let data = 0
  if (e.type === 'ArrayExpression' && items.every((x) => x && x.type !== 'SpreadElement')) {
    for (const [i, item] of items.entries()) {
      out.push(i ? ',' : '[')
      if (item) data += write(item, out, place)
    }
    out.push(items.length ? ']' : '[]')
  } else if (e.type === 'ObjectExpression' && fields.every(isField)) {
    for (const [i, p] of fields.entries()) {
      out.push(`${i ? ',' : '{'}${textJson(keyOf(p))}:`)
      data += write(p.value, out, place)
    }
    out.push(fields.length ? '}' : '{}')
  } else {
    const json = plainJson(e)
    const plain = json !== undefined && !json.startsWith(`"${PART}`)
    out.push(plain ? json : textJson(`${PART}${place(node)}`))
    return plain ? 1 : 0
  }
  return data
}

/**
 * A literal that is a table, or `undefined`. One with more code than data in it is made as quickly by the code.
 * `constant`: the name of a part that has the same value wherever it stands, and so is one part.
 */
export function tableOf(
  node: Node,
  constant: (part: Node) => string | undefined,
): Table | undefined {
  const length = node.end - node.start
  if (length < TABLE) return undefined
  const [out, parts]: [string[], Node[]] = [[], []]
  const places = new Map<string, number>()
  const data = write(node, out, (part) => {
    const name = constant(part)
    if (name === undefined) return parts.push(part) - 1
    const at = places.get(name) ?? parts.push(part) - 1
    places.set(name, at)
    return at
  })
  const code = parts.reduce((sum, p) => sum + p.end - p.start, 0)
  if (parts.length && (length - code < TABLE || data < parts.length)) return undefined
  return { json: out.join(''), parts }
}
