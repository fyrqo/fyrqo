/**
 * What the build makes of a JSON Schema before it prints its check (`validator-code.ts`): one node for each part, with
 * every message finished. A `$ref` is the node it leads to, so parts that say the same are one node, whatever their names.
 */
import { SCHEMA_MAX_DEPTH } from '#config/defaults-schema'
import { isRecord, record } from '#config/guards'
import { holdsList, referenced } from '#openapi/portable'

export type Json = Record<string, unknown>

export interface Field {
  name: string
  required: boolean
  fallback?: string | undefined
  /** Whether the field holds a list: one text from a URL or a form is a list of one. */
  list: boolean
  check: string
}

export interface Limit {
  op: string
  value: number
  message: string
}

/** The names in it are those of other nodes. A check runs its parts in the order they stand here. */
export interface CheckNode {
  types: string[]
  file: Json | undefined
  /** `false` as a schema: no value fits. */
  nothing: boolean
  /** The target of a `$ref`, then each of `allOf`: they look at the same value, one after the other. */
  all: string[]
  any: string[] | undefined
  one: string[] | undefined
  not: string | undefined
  choices: { values: string[]; message: string }[]
  lengths: Limit[]
  pattern: string | undefined
  format: string | undefined
  numbers: Limit[]
  sizes: Limit[]
  item: string | undefined
  /** Whether it says something of the fields of an object. */
  object: boolean
  fields: Field[]
  /** Fields that have to be there, and of which it says nothing else. */
  needs: string[]
  extra: string | false | undefined
}

export const NOTHING = 'Value not allowed'
export const NONE = 'Does not match any allowed schema'
export const NOT_ONE = 'Expected exactly one matching schema'

export const quote = (value: unknown): string => JSON.stringify(value)

export const list = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []

function limits(s: Json, unit: string, keys: string[]): Limit[] {
  return keys.flatMap((key, i) => {
    const value = s[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) return []
    const op = ['<', '>', '<=', '>='][i] ?? '<'
    const label = ['At least', 'At most', 'Greater than', 'Less than'][i]
    const suffix = unit ? ` ${unit}${value === 1 ? '' : 's'}` : ''
    return [{ op, value, message: `${label} ${value}${suffix}` }]
  })
}

/** The schemas in `s` that look at the same value as it. */
function same(s: Json, root: Json): unknown[] {
  const target = typeof s.$ref === 'string' ? [referenced(root, s.$ref)] : []
  const branches = ['allOf', 'anyOf', 'oneOf'].flatMap((key) => {
    const of = s[key]
    return Array.isArray(of) ? of : []
  })
  return [...target, ...branches, ...(Object.hasOwn(s, 'not') ? [s.not] : [])]
}

/** The schemas in `s` for the items or the fields of its value. */
const within = (s: Json): unknown[] => [
  ...Object.values(record(s.properties) ?? {}),
  ...(s.items === undefined ? [] : [s.items]),
  ...(s.additionalProperties === undefined ? [] : [s.additionalProperties]),
]

/** What is known of a schema whose check can be printed. */
interface Size {
  /** How many lists and objects it goes into. */
  depth: number
  /** How often it looks at its value, at most. */
  own: number
  /** How often it looks at one value inside of its value, at most. */
  inner: number
}

/**
 * Whether the check of a schema can be printed. One that contains itself stays with the interpreter, which remembers
 * what it has checked. So does one where branches lead to the same `$ref` on one level after another: each level would
 * multiply the checks of the values below. Without a `$ref` a value gets no more checks than the schema has parts,
 * and that is the limit for all.
 */
export function isPrinted(root: Json): boolean {
  const sizes = new Map<unknown, Size | undefined>()
  let parts = 0
  function sizeOf(s: unknown): Size | undefined {
    // Where it leads back to itself, nothing is known yet.
    if (isRecord(s) && sizes.has(s)) return sizes.get(s)
    parts++
    const size = { depth: 0, own: 1, inner: 0 }
    if (typeof s === 'boolean') return size
    if (!isRecord(s)) return undefined
    sizes.set(s, undefined)
    if (!record(s['x-fyrqo-file'])) {
      for (const part of within(s)) {
        const of = sizeOf(part)
        if (!of) return undefined
        size.depth = Math.max(size.depth, of.depth + 1)
        size.inner = Math.max(size.inner, of.own, of.inner)
      }
      for (const other of same(s, root)) {
        const of = sizeOf(other)
        if (!of) return undefined
        size.depth = Math.max(size.depth, of.depth)
        size.own += of.own
        size.inner += of.inner
      }
    }
    if (size.depth > SCHEMA_MAX_DEPTH) return undefined
    sizes.set(s, size)
    return size
  }
  const size = sizeOf(root)
  return size !== undefined && Math.max(size.own, size.inner) <= parts
}

/** Makes the nodes of schemas. `add` gets each new one, after those it names, and gives its name. */
export class CheckNodes {
  private readonly names = new Map<string, string>()

  constructor(private readonly add: (node: CheckNode) => string) {}

  /** The name of the node for `root`, which `isPrinted`. */
  of(root: Json): string {
    const known = new Map<unknown, string>()
    const visit = (schema: unknown): string => {
      const before = known.get(schema)
      if (before) return before
      const node = nodeOf(schema, root, visit)
      const key = quote(node)
      const name = this.names.get(key) ?? this.add(node)
      this.names.set(key, name)
      known.set(schema, name)
      return name
    }
    return visit(root)
  }
}

function nodeOf(schema: unknown, root: Json, visit: (schema: unknown) => string): CheckNode {
  const s = record(schema) ?? {}
  const file = record(s['x-fyrqo-file'])
  const branches = (key: string): string[] | undefined => {
    const of = s[key]
    return Array.isArray(of) && !file ? of.map(visit) : undefined
  }
  const choices: CheckNode['choices'] = []
  if (Object.hasOwn(s, 'const'))
    choices.push({ values: [quote(s.const)], message: `Expected ${quote(s.const)}` })
  if (Array.isArray(s.enum)) {
    const values = s.enum.map(quote)
    choices.push({ values, message: `Expected one of: ${values.join(', ')}` })
  }
  const props = file ? {} : (record(s.properties) ?? {})
  const required = new Set(list(s.required))
  const fields = Object.entries(props).map(([name, raw]) => {
    const prop = record(raw) ?? {}
    return {
      name,
      required: required.has(name),
      fallback: Object.hasOwn(prop, 'default') ? quote(prop.default) : undefined,
      list: holdsList(prop, root),
      check: visit(raw),
    }
  })
  const extra = file ? undefined : s.additionalProperties
  return {
    types: typeof s.type === 'string' ? [s.type] : list(s.type),
    file,
    nothing: schema === false,
    all: [
      ...(typeof s.$ref === 'string' && !file ? [visit(referenced(root, s.$ref))] : []),
      ...(branches('allOf') ?? []),
    ],
    any: branches('anyOf'),
    one: branches('oneOf'),
    not: Object.hasOwn(s, 'not') && !file ? visit(s.not) : undefined,
    choices,
    lengths: limits(s, 'character', ['minLength', 'maxLength']),
    pattern: typeof s.pattern === 'string' ? s.pattern : undefined,
    format: typeof s.format === 'string' ? s.format : undefined,
    numbers: limits(s, '', ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']),
    sizes: limits(s, 'item', ['minItems', 'maxItems']),
    item: s.items === undefined || file ? undefined : visit(s.items),
    object: !!(s.properties || s.required) || extra !== undefined,
    fields,
    needs: [...required].filter((name) => !Object.hasOwn(props, name)),
    extra: extra === false ? false : isRecord(extra) ? visit(extra) : undefined,
  }
}
