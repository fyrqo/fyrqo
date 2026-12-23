import { SCHEMA_MAX_DEPTH } from '#config/defaults'
import { isRecord, record } from '#config/guards'
import { referenced } from './rules.ts'

type Schema = Record<string, unknown>

interface Fields {
  /** What a `$ref` in a field's schema points into. */
  root: Schema
  props: Map<string, Schema>
  /** The schemas of a field that has more than one, from the branches of a union or the parts of `allOf`. */
  others: [name: string, schema: Schema][]
  required: Set<string>
  extra?: Schema
  strict: boolean
}
const noFields = (root: Schema): Fields => ({
  root,
  props: new Map(),
  others: [],
  required: new Set(),
  strict: false,
})
const plans = new WeakMap<Schema, Fields>()
/** Query and form extraction follow the same object branches as validation. */
export function fields(schema: Schema | undefined, document?: Schema): Fields {
  if (!schema) return noFields({})
  const known = !document && plans.get(schema)
  if (known) return known
  const out = noFields(document ?? schema)
  const open = new Set<Schema>()
  function visit(s: Schema, required = out.required) {
    // A `$ref` that leads back here adds nothing.
    if (open.has(s)) return
    open.add(s)
    const target = typeof s.$ref === 'string' && record(referenced(out.root, s.$ref))
    if (target) visit(target, required)
    for (const key of ['anyOf', 'allOf', 'oneOf']) {
      const branches = s[key]
      if (Array.isArray(branches)) {
        const sets = branches.map((branch) => {
          const needed = key === 'allOf' ? required : new Set<string>()
          if (isRecord(branch)) visit(branch, needed)
          return needed
        })
        if (key !== 'allOf')
          for (const name of sets[0] ?? []) if (sets.every((s) => s.has(name))) required.add(name)
      }
    }
    for (const [name, p] of Object.entries(record(s.properties) ?? {})) {
      const other = out.props.get(name)
      if (other) out.others.push([name, other])
      out.props.set(name, record(p) ?? {})
    }
    if (Array.isArray(s.required))
      for (const key of s.required) if (typeof key === 'string') required.add(key)
    if (s.additionalProperties === false) out.strict = true
    else if (s.additionalProperties !== undefined || s.patternProperties)
      out.extra = record(s.additionalProperties) ?? {}
    open.delete(s)
  }
  visit(schema)
  if (!document) plans.set(schema, out)
  return out
}

const names = (s: Schema, type: string): boolean =>
  s.type === type || (Array.isArray(s.type) && s.type.includes(type))

/** Whether a schema takes values of a type; `undefined` when it says nothing about them. `open`: the `$ref`s followed. */
export function takes(
  raw: unknown,
  type: string,
  root: Schema,
  open: readonly unknown[] = [],
): boolean | undefined {
  if (raw === false) return false
  const s = record(raw)
  // A `$ref` that leads back here adds nothing.
  if (!s || open.includes(s)) return undefined
  const refs = typeof s.$ref === 'string' ? [...open, s] : open
  const each = (part: unknown) => takes(part, type, root, refs)
  const said = [
    s.type === undefined ? undefined : names(s, type),
    typeof s.$ref === 'string' ? each(referenced(root, s.$ref)) : undefined,
    ...(Array.isArray(s.allOf) ? s.allOf.map(each) : []),
  ]
  if (type === 'null') {
    if (Array.isArray(s.enum)) said.push(s.enum.includes(null))
    if ('const' in s) said.push(s.const === null)
    if ('not' in s && each(s.not) !== false) said.push(false)
  }
  for (const key of ['anyOf', 'oneOf']) {
    const branches = s[key]
    if (!Array.isArray(branches)) continue
    const left = branches.map(each).filter((x) => x !== false)
    // `oneOf` refuses `null` when two branches take it. Of any other type each can take its own values.
    const twice = type === 'null' && key === 'oneOf' && left.length > 1
    if (!left.length || twice) said.push(false)
    else said.push(left.includes(true) || undefined)
  }
  return said.includes(false) ? false : said.includes(true) || undefined
}

const SCALARS = ['string', 'number', 'integer', 'boolean']
/** Whether a field holds a list: also one that may be `null` instead, or that a `$ref` names. */
function list(p: Schema | undefined, root: Schema): boolean {
  if (!p) return false
  if (p.type !== undefined) return names(p, 'array')
  return takes(p, 'array', root) === true && !SCALARS.some((type) => takes(p, type, root))
}

/** Whether a field takes any text, so that an empty control is a value. */
function text(p: Schema, root: Schema, depth = 0): boolean {
  if (p.minLength || p.format || p.pattern || p.enum || p.const !== undefined) return false
  if (typeof p.$ref !== 'string' || depth > SCHEMA_MAX_DEPTH) return p.type === 'string'
  return text(record(referenced(root, p.$ref)) ?? {}, root, depth + 1)
}

/** Whether an empty control clears a field: its schema names `null`. An empty file picker only says "no new file". */
function clears(plan: Fields, key: string, field: Schema): boolean {
  if (field['x-fyrqo-file']) return false
  const others = plan.others.filter(([name]) => name === key).map(([, schema]) => schema)
  const said = [field, ...others].map((schema) => takes(schema, 'null', plan.root))
  return said.includes(true) && !said.includes(false)
}

/** Refuses a query schema of Fyrqo's own that no query can fit. */
export function checkQuery(schema: Schema): void {
  if (takes(schema, 'object', schema) === false)
    throw new TypeError('query must describe an object of named fields')
}

export function queryValues(
  schema: Schema | undefined,
  params: URLSearchParams,
): Record<string, unknown> {
  const plan = fields(schema)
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
      list(plan.props.get(k) ?? plan.extra, plan.root) || (!schema && values.length > 1)
        ? values
        : values[0],
    ]),
  )
}

/**
 * Adds one control of a form; `false` for a second one of a field that holds one value. A list stays a list with just
 * one control. An empty control of an optional field is `null` where the schema takes it, else as if it was not sent.
 */
export function formField(out: Schema, plan: Fields, key: string, value: unknown): boolean {
  const field = plan.props.get(key) ?? plan.extra
  const existing = Object.hasOwn(out, key) ? out[key] : undefined
  let next = value
  if (value === '' && field && !plan.required.has(key) && !text(field, plan.root)) {
    if (existing !== undefined || !clears(plan, key, field)) return true
    next = null
  } else if (Array.isArray(existing)) {
    existing.push(value)
    return true
  } else if (existing !== undefined && existing !== null) return false
  else if (list(field, plan.root)) next = [value]
  Object.defineProperty(out, key, {
    value: next,
    enumerable: true,
    configurable: true,
    writable: true,
  })
  return true
}
