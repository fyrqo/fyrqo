/** Text of a query, a path or a form for a schema that checks its values itself, such as Zod's. */
import { SCHEMA_MAX_DEPTH, SCHEMA_MAX_ISSUES } from '#config/defaults-schema'
import { isPlainObject, record } from '#config/guards'
import { fields, listed, takes } from './fields.ts'
import { referenced } from './rules.ts'
import { coerce, type Issue, scan, types } from './validate.ts'

type Schema = Record<string, unknown>
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** What a library says about the item at a place: a tuple is `prefixItems`, or a list of `items` in older drafts. */
const itemAt = (s: Schema, i: number): unknown =>
  Array.isArray(s.items) ? (s.items[i] ?? s.additionalItems) : (list(s.prefixItems)[i] ?? s.items)

/** The schemas of a field: by its name, by the patterns it matches, else the one of all others. */
function fieldAt(root: Schema, s: Schema, name: string): unknown[] {
  const props = record(s.properties) ?? {}
  const found = Object.hasOwn(props, name) ? [props[name]] : []
  for (const [pattern, schema] of Object.entries(record(s.patternProperties) ?? {}))
    if (!scan(root, { pattern }, name, '').issues.length) found.push(schema)
  return found.length ? found : [s.additionalProperties]
}

/**
 * Turns text into the types the schema asks for (`"5"` into `5` where it wants a number) as far as it can. It refuses
 * nothing, so that the library judges the values and says what is wrong in its own words. `left` holds the text that is
 * none of the types asked for: a library that guesses (`z.coerce`) must not take `"yes"` for a number or a boolean.
 */
export function convert(
  root: Schema,
  input: unknown,
  at: string,
): { value: unknown; left: Issue[] } {
  const left: Issue[] = []
  // `additionalProperties: false` says nothing here: whether a field is known is for the library to say.
  const text = (raw: unknown, v: unknown): boolean =>
    typeof v === 'string' && record(raw) !== undefined && takes(raw, 'string', root) === false

  /** Whether a constant of the branch, such as a `kind`, says that the value is meant for another one. */
  const elsewhere = (branch: unknown, v: unknown): boolean => {
    const { props } = fields(record(branch), root)
    return Object.entries(isPlainObject(v) ? v : {}).some(([k, x]) => {
      const field = props.get(k)
      return field !== undefined && 'const' in field && scan(root, field, x, '').issues.length > 0
    })
  }

  /** Reads a value by the branch that fits, else by the one with the least to say about it. */
  function choose(branches: unknown[], v: unknown, path: string, depth: number): unknown {
    let best: { value: unknown; texts: Issue[] } = { value: v, texts: [] }
    let least = Number.POSITIVE_INFINITY
    for (const branch of branches) {
      const before = left.length
      const value = follow(branch, v, path, depth)
      const texts = left.splice(before)
      let n = scan(root, branch, v, '').issues.length + texts.length + Number(text(branch, value))
      if (n && elsewhere(branch, v)) n += SCHEMA_MAX_ISSUES
      if (n < least) best = { value, texts }
      least = Math.min(n, least)
      if (!n) break
    }
    left.push(...best.texts)
    return best.value
  }

  function follow(raw: unknown, input: unknown, path: string, depth: number): unknown {
    const s = record(raw)
    if (!s || depth > SCHEMA_MAX_DEPTH) return input
    let v = input
    if (typeof s.$ref === 'string') v = follow(referenced(root, s.$ref), v, path, depth)
    for (const part of list(s.allOf)) v = follow(part, v, path, depth)
    for (const key of ['anyOf', 'oneOf'])
      if (Array.isArray(s[key])) v = choose(s[key], v, path, depth)
    v = coerce(types(s), v)
    if (Array.isArray(v)) return v.map((x, i) => one(itemAt(s, i), x, `${path}/${i}`, depth + 1))
    if (!isPlainObject(v)) return v
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => {
        const read = (x: unknown, schema: unknown): unknown =>
          one(schema, listed(schema, x, root), `${path}/${k}`, depth + 1)
        return [k, fieldAt(root, s, k).reduce(read, x)]
      }),
    )
  }

  /** One value: a field, an item, or the whole input. */
  function one(raw: unknown, input: unknown, path: string, depth: number): unknown {
    const v = follow(raw, input, path, depth)
    if (left.length < SCHEMA_MAX_ISSUES && text(raw, v))
      left.push({ path, message: `Expected ${wanted(raw)}` })
    return v
  }

  function wanted(raw: unknown): string {
    const all = ['number', 'integer', 'boolean', 'null', 'array', 'object']
    const names = all.filter((type) => takes(raw, type, root))
    return names.join(' or ') || 'another type'
  }

  return { value: one(root, input, at, 0), left }
}
