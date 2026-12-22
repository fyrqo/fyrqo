import { SCHEMA_MAX_DEPTH } from '#config/defaults'
import { isRecord, record } from '#config/guards'

type Schema = Record<string, unknown>
const annotations = new Set(
  'title description examples example default deprecated readOnly writeOnly $comment $id $schema contentEncoding contentMediaType'.split(
    ' ',
  ),
)
const rules = new Set(
  'type enum const minLength maxLength pattern format minimum maximum exclusiveMinimum exclusiveMaximum minItems maxItems required'.split(
    ' ',
  ),
)

/** Local JSON pointers only. Never fetch a schema or traverse inherited properties. */
export function referenced(root: Schema, ref: string): unknown {
  if (ref === '#') return root
  if (!ref.startsWith('#/')) return undefined
  let current: unknown = root
  for (const part of ref.slice(2).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~')
    if (!current || typeof current !== 'object' || !Object.hasOwn(current, key)) return undefined
    current = Reflect.get(current, key)
  }
  return current
}

const supported = new WeakSet<Schema>()

/** Reject constraints the portable validator cannot enforce, even inside a nested branch. */
export function checkRules(root: Schema): void {
  if (supported.has(root)) return
  const seen = new Set<object>()
  const active = new Map<object, number>()
  function visit(value: unknown, depth = 0) {
    if (typeof value === 'boolean') return
    if (!isRecord(value)) throw new TypeError('Expected a JSON Schema object or boolean')
    if (active.get(value) === depth)
      throw new TypeError('A recursive schema must descend into an object or array')
    if (seen.has(value)) return
    seen.add(value)
    active.set(value, depth)
    for (const [key, v] of Object.entries(value)) {
      if (annotations.has(key) || rules.has(key) || key.startsWith('x-')) continue
      if (key === 'properties' || key === '$defs' || key === 'definitions') {
        if (isRecord(v)) {
          for (const child of Object.values(v)) visit(child, depth + 1)
          continue
        }
      } else if (key === 'items' || key === 'additionalProperties' || key === 'not') {
        visit(v, key === 'not' ? depth : depth + 1)
        continue
      } else if (key === 'allOf' || key === 'anyOf' || key === 'oneOf') {
        if (Array.isArray(v) && v.length) {
          for (const child of v) visit(child, depth)
          continue
        }
      } else if (key === '$ref' && typeof v === 'string') {
        const target = referenced(root, v)
        if (target === undefined)
          throw new TypeError(`Unsupported or unresolved JSON Schema reference ${v}`)
        visit(target, depth)
        continue
      }
      throw new TypeError(`Unsupported JSON Schema keyword or value: ${key}`)
    }
    active.delete(value)
  }
  visit(root)
  supported.add(root)
}

type Fields = { props: Map<string, Schema>; required: Set<string>; extra?: Schema; strict: boolean }
const plans = new WeakMap<Schema, Fields>()
const queries = new WeakMap<Schema, Fields>()
/** Query and form extraction follow the same object branches as validation. */
export function fields(schema: Schema | undefined, query = false, document?: Schema): Fields {
  if (!schema) return { props: new Map(), required: new Set(), strict: false }
  const cache = query ? queries : plans
  const known = !document && cache.get(schema)
  if (known) return known
  const out: Fields = { props: new Map(), required: new Set(), strict: false }
  function visit(s: Schema, depth: number, required = out.required) {
    if (depth > SCHEMA_MAX_DEPTH)
      throw new TypeError('Recursive query schema needs an object boundary')
    if (
      query &&
      s.type !== undefined &&
      s.type !== 'object' &&
      !(Array.isArray(s.type) && s.type.includes('object'))
    )
      throw new TypeError('query must describe an object of named fields')
    const target =
      typeof s.$ref === 'string' && record(referenced(document ?? schema ?? {}, s.$ref))
    if (target) visit(target, depth + 1, required)
    for (const key of ['anyOf', 'allOf', 'oneOf']) {
      const branches = s[key]
      if (Array.isArray(branches)) {
        const sets = branches.map((branch) => {
          const needed = key === 'allOf' ? required : new Set<string>()
          if (isRecord(branch)) visit(branch, depth + 1, needed)
          return needed
        })
        if (key !== 'allOf')
          for (const name of sets[0] ?? []) if (sets.every((s) => s.has(name))) required.add(name)
      }
    }
    for (const [name, p] of Object.entries(record(s.properties) ?? {}))
      out.props.set(name, record(p) ?? {})
    if (Array.isArray(s.required))
      for (const key of s.required) if (typeof key === 'string') required.add(key)
    if (s.additionalProperties === false) out.strict = true
    else if (s.additionalProperties !== undefined) out.extra = record(s.additionalProperties) ?? {}
  }
  visit(schema, 0)
  if (!document) cache.set(schema, out)
  return out
}

function array(p: Schema | undefined) {
  return p?.type === 'array' || (Array.isArray(p?.type) && p.type.includes('array'))
}

export function queryValues(
  schema: Schema | undefined,
  params: URLSearchParams,
): Record<string, unknown> {
  const plan = fields(schema, true)
  const grouped = new Map<string, string[]>()
  for (const [k, v] of params) {
    if (schema && !plan.props.has(k) && !plan.required.has(k) && !plan.extra && !plan.strict)
      continue
    const values = grouped.get(k)
    if (values) values.push(v)
    else grouped.set(k, [v])
  }
  return Object.fromEntries(
    Array.from(grouped, ([k, values]) => [
      k,
      array(plan.props.get(k) ?? plan.extra) || (!schema && values.length > 1) ? values : values[0],
    ]),
  )
}

/** Repeated form scalars are ambiguous. Keep list fields as arrays even for just one control. */
export function formField(out: Schema, plan: Fields, key: string, value: unknown): boolean {
  const field = plan.props.get(key) ?? plan.extra
  const multiple = array(field)
  if (Object.hasOwn(out, key)) {
    const existing = out[key]
    if (!multiple || !Array.isArray(existing)) return false
    existing.push(value)
    return true
  }
  if (
    value === '' &&
    field &&
    !plan.required.has(key) &&
    !(
      field.type === 'string' &&
      !field.minLength &&
      !field.format &&
      !field.pattern &&
      !field.enum &&
      field.const === undefined
    )
  )
    return true
  Object.defineProperty(out, key, {
    value: multiple ? [value] : value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
  return true
}
