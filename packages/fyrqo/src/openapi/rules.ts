/** The keywords of JSON Schema that Fyrqo's validator checks on both runtimes, and what it can't check in a schema. */
import { isRecord, record } from '#config/guards'

type Schema = Record<string, unknown>
const words = (text: string): Set<string> => new Set(text.split(' '))

const annotations = words(
  'title description examples example default deprecated readOnly writeOnly $comment $id $schema contentEncoding contentMediaType',
)
const rules = words(
  'type enum const minLength maxLength pattern format minimum maximum exclusiveMinimum exclusiveMaximum minItems maxItems required',
)
/** Keywords with schemas inside. */
const parts = words(
  'properties $defs definitions items additionalProperties allOf anyOf oneOf not $ref',
)
/** Rules neither runtime checks (`Kind::of` in crates/fyrqo/src/schema/validation.rs). */
const unsupported = words(
  'prefixItems additionalItems patternProperties propertyNames multipleOf uniqueItems contains minContains maxContains minProperties maxProperties dependentRequired dependentSchemas dependencies if then else unevaluatedProperties unevaluatedItems $dynamicRef $recursiveRef',
)

/** An unsupported rule that takes nothing away, which some libraries write out. */
export function idle(key: string, v: unknown): boolean {
  if (key === 'uniqueItems') return v === false
  if (key === 'minProperties') return v === 0
  if (!['propertyNames', 'unevaluatedProperties', 'unevaluatedItems'].includes(key)) return false
  if (v === true) return true
  const s = record(v)
  if (!s) return false
  const { type, ...rest } = s
  // Every name is a string.
  const says = type !== undefined && !(key === 'propertyNames' && type === 'string')
  return !says && !Object.keys(rest).length
}

/** Something the validator can't check. */
export interface RuleProblem {
  /** JSON Pointer to it in the schema. */
  at: string
  message: string
  /** Not a rule of JSON Schema: a name of the app's own, which says nothing about values. */
  unknown?: boolean
}

export interface SchemaRules {
  problems: RuleProblem[]
  /** A value would be looked at without end: the schema comes back to itself and never goes into a list or object. */
  endless: boolean
  /** Branches can lead to the same `$ref` for one value, so the validator has to remember what it checked. */
  remember: boolean
}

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

const pointer = (key: string): string => `/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`

const known = new WeakMap<Schema, SchemaRules>()

/** Reads a schema once: every problem in it, also inside nested branches. */
export function schemaRules(root: Schema): SchemaRules {
  const before = known.get(root)
  if (before) return before
  const problems: RuleProblem[] = []
  /** Each schema met: where it is, and those that look at the same value. */
  const met = new Map<unknown, { at: string; same: unknown[] }>()
  let refs = false
  let branches = false
  function visit(value: unknown, at: string): void {
    if (typeof value === 'boolean' || met.has(value)) return
    if (!isRecord(value)) {
      problems.push({ at, message: 'Expected a JSON Schema object or boolean' })
      return
    }
    const same: unknown[] = []
    met.set(value, { at, same })
    for (const [key, v] of Object.entries(value)) {
      const here = at + pointer(key)
      if (key === 'properties' || key === '$defs' || key === 'definitions') {
        if (isRecord(v)) {
          for (const [name, child] of Object.entries(v)) visit(child, here + pointer(name))
          continue
        }
      } else if (key === 'items' || key === 'additionalProperties') {
        visit(v, here)
        continue
      } else if (key === 'not') {
        branches = true
        same.push(v)
        visit(v, here)
        continue
      } else if (key === 'allOf' || key === 'anyOf' || key === 'oneOf') {
        branches = true
        if (Array.isArray(v) && v.length) {
          same.push(...v)
          for (const [i, child] of v.entries()) visit(child, `${here}/${i}`)
          continue
        }
      } else if (key === '$ref' && typeof v === 'string') {
        refs = true
        if (value.properties || value.items || value.additionalProperties) branches = true
        const target = referenced(root, v)
        if (target === undefined)
          problems.push({
            at: here,
            message: `Unsupported or unresolved JSON Schema reference ${v}`,
          })
        else {
          same.push(target)
          visit(target, v.slice(1))
        }
        continue
      } else if (annotations.has(key) || rules.has(key) || key.startsWith('x-') || idle(key, v))
        continue
      problems.push({
        at: here,
        message: `Unsupported JSON Schema keyword or value: ${key}`,
        ...(!parts.has(key) && !unsupported.has(key) && { unknown: true }),
      })
    }
  }
  visit(root, '')
  const open = new Map<unknown, boolean>()
  /** Whether a schema leads back to itself through those that look at the same value. */
  const returns = (schema: unknown): boolean => {
    const before = open.get(schema)
    if (before !== undefined) return before
    open.set(schema, true)
    const loop = met.get(schema)?.same.some(returns) === true
    open.set(schema, false)
    return loop
  }
  const loop = [...met].find(([schema]) => returns(schema))
  if (loop)
    problems.push({
      at: loop[1].at,
      message: 'A recursive schema must descend into an object or array',
    })
  const out = { problems, endless: loop !== undefined, remember: refs && branches }
  known.set(root, out)
  return out
}

/** Refuses a schema Fyrqo has to check itself and can't. */
export function checkRules(root: Schema): SchemaRules {
  const found = schemaRules(root)
  const [first] = found.problems
  if (first) throw new TypeError(`${first.message} (at ${first.at || 'the top'})`)
  return found
}
