/**
 * Data that is written out: a table in a module, an imported `.json` file. As Rust code, 500 rows took `rustc` half a
 * minute and more than a gigabyte. So it goes into the program as JSON (`fyrqo::js::from_json`), which is read when the
 * value is made.
 */
import { unwrapTs } from '../ast.ts'
import type { Node } from './emit.ts'

/** A literal of so many characters in the source is a table. A shorter one costs `rustc` nothing that anyone notices. */
const TABLE = 2000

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

/** Writes a literal's JSON to `out`. False when there is code in it, or a value that JSON has not. */
function write(node: Node | null, out: string[]): boolean {
  if (!node) return false
  const e = unwrapTs(node)
  if (e.type === 'ArrayExpression') {
    const elements: (Node | null)[] = e.elements
    for (const [i, element] of elements.entries()) {
      out.push(i ? ',' : '[')
      if (!write(element, out)) return false
    }
    out.push(elements.length ? ']' : '[]')
    return true
  }
  if (e.type === 'ObjectExpression') {
    const fields: Node[] = e.properties
    for (const [i, p] of fields.entries()) {
      if (p.type !== 'Property' || p.kind !== 'init' || p.method || p.computed) return false
      const key = String(p.key.name ?? p.key.value)
      // It names the prototype, which is no field.
      if (key === '__proto__') return false
      out.push(`${i ? ',' : '{'}${textJson(key)}:`)
      if (!write(p.value, out)) return false
    }
    out.push(fields.length ? '}' : '{}')
    return true
  }
  const json = plainJson(e)
  if (json !== undefined) out.push(json)
  return json !== undefined
}

/** The JSON of a literal that is a table, or `undefined`. */
export function tableJson(node: Node): string | undefined {
  if (node.end - node.start < TABLE) return undefined
  const out: string[] = []
  return write(node, out) ? out.join('') : undefined
}
