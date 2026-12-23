/**
 * What the schemas of one OpenAPI document say, ready to be compared (`diff-schemas.ts`): `$ref`s are followed, `allOf`
 * is merged, and a union is the list of its alternatives. A rule that can't be worked in is kept as it is.
 */
import { isRecord, record } from '#config/guards'
import { idle } from './rules.ts'
import { pointer, pointerName } from './types.ts'

type Json = Record<string, unknown>
/** A schema as the document has it. `true` takes any value, `false` none. */
export type Node = Json | boolean

/** What a schema says about a value. */
export interface Shape {
  /** The JSON types; any without. */
  types: string[] | undefined
  /** The only values (`enum`, `const`). */
  values: unknown[] | undefined
  limits: Map<string, number>
  /** The other rules by keyword, each a schema of its own. `allOf` can give one several times. */
  rules: Map<string, Json[]>
  fields: Map<string, Node>
  /** Whether it lists its fields. Without, an object can have any. */
  listed: boolean
  required: Set<string>
  /** Fields by a pattern of their name. */
  patterns: Map<string, Node>
  /** All other fields, when it says something about them. */
  others: Node | undefined
  /** The first items of a list, one by one, and all others. */
  tuple: Node[]
  items: Node
  /** Schemas of what a text holds, by the words that a report puts behind the place. */
  parts: Map<string, Node>
  union: Union | undefined
}
interface Union {
  key: 'oneOf' | 'anyOf'
  of: Node[]
  discriminator: Json | undefined
}

/** One alternative of a schema, of one type. */
export interface Alternative {
  shape: Shape
  /** The place of its branch: ` (oneOf 2)`. Empty without a union. */
  at: string
  /** The union's keyword. */
  key?: string
  /** The schema that the branch names. */
  name?: unknown
  /** The branch as the document has it, when that says all of `shape`. */
  node?: Node | undefined
  /** The other branches of each `oneOf` around it: a value may fit one of them only. */
  rivals: Branch[]
}
export interface Branch {
  node: Node
  all: Alternative[]
}

const byKey = (of: Record<string, string>): Map<string, string> => new Map(Object.entries(of))
/** The limits, with the types each is for. */
export const LIMITS = byKey({
  maxLength: 'string',
  minLength: 'string',
  maximum: 'number integer',
  minimum: 'number integer',
  exclusiveMaximum: 'number integer',
  exclusiveMinimum: 'number integer',
  maxItems: 'array',
  minItems: 'array',
  maxProperties: 'object',
  minProperties: 'object',
})
/** The other rules, with the types each is for (any type: empty). */
const RULES = byKey({
  pattern: 'string',
  format: 'string number integer',
  multipleOf: 'number integer',
  uniqueItems: 'array',
  contains: 'array',
  unevaluatedItems: 'array',
  propertyNames: 'object',
  dependentRequired: 'object',
  dependentSchemas: 'object',
  dependencies: 'object',
  unevaluatedProperties: 'object',
  not: '',
  if: '',
  discriminator: '',
  $dynamicRef: '',
  $recursiveRef: '',
})
/** Keywords that say something only beside another one. */
const BESIDE = new Map([
  ['if', ['then', 'else']],
  ['contains', ['minContains', 'maxContains']],
])
const UNORDERED = new Set(['allOf', 'anyOf', 'oneOf'])
/** Keywords that hold a schema or a list of them, and those that hold schemas by name. */
const HOLDS = new Set([
  ...['items', 'prefixItems', 'additionalItems', 'unevaluatedItems', 'contains', 'contentSchema'],
  ...['additionalProperties', 'unevaluatedProperties', 'propertyNames'],
  ...['not', 'if', 'then', 'else', ...UNORDERED],
])
const BY_NAME = new Set(['properties', 'patternProperties', 'dependentSchemas'])
/** All keywords that say something about a value. */
const WORDS = new Set([
  ...['$ref', 'type', 'nullable', 'enum', 'const', 'required', 'x-fyrqo-file'],
  ...[...LIMITS.keys(), ...RULES.keys(), ...[...BESIDE.values()].flat(), ...HOLDS, ...BY_NAME],
])
/** Rules that can name a field which the schema itself does not. */
const NAMING = [
  ...['if', 'dependentSchemas', 'dependencies', 'unevaluatedProperties', ...UNORDERED],
  ...['$ref', '$dynamicRef', '$recursiveRef'],
]
/** A schema with more alternatives stays one rule. */
const MOST = 1000

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
export const text = (v: unknown): string => JSON.stringify(v)
export const has = (values: readonly unknown[], v: unknown): boolean =>
  values.some((x) => x === v || (typeof x === 'object' && text(x) === text(v)))

/** The keywords of a schema that say something. */
const words = (s: Json): string[] =>
  Object.keys(s).filter((k) => WORDS.has(k) && s[k] !== undefined)
/** A schema of a document. One without a rule takes any value, and a union of one is that one. */
export function node(v: unknown): Node {
  if (!isRecord(v)) return v !== false
  const [k, ...more] = words(v)
  if (k === undefined) return true
  const [one, ...others] = more.length || !UNORDERED.has(k) ? [] : list(v[k])
  return one === undefined || others.length ? v : node(one)
}
const nodes = (v: unknown): Map<string, Node> =>
  new Map(Object.entries(record(v) ?? {}).map(([k, s]) => [k, node(s)]))

function jsonType(v: unknown): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return Number.isInteger(v) ? 'integer' : typeof v
}
/** Whether a value of type `t` is allowed by `types` (an integer is a number). */
export const covers = (types: string[] | undefined, t: string): boolean =>
  !types || types.includes(t) || (t === 'integer' && types.includes('number'))
/** The types that both allow. */
export function common(a: string[] | undefined, b: string[] | undefined): string[] | undefined {
  if (!a || !b) return a ?? b
  return [...new Set([...a.filter((t) => covers(b, t)), ...b.filter((t) => covers(a, t))])]
}
/** The types that are meant. A schema that describes fields or items without a type means an object or a list. */
export function kinds(s: Shape): string[] | undefined {
  if (s.types) return s.types
  if (s.values) return [...new Set(s.values.map(jsonType))]
  if (s.listed || s.patterns.size || s.others !== undefined) return ['object']
  return s.tuple.length || s.items !== true ? ['array'] : undefined
}
/** Whether a limit or rule says something about values of these types. */
export function about(k: string, types: string[] | undefined): boolean {
  const of = LIMITS.get(k) ?? RULES.get(k)
  return !of || !types || types.some((t) => of.includes(t))
}
const naming = (s: Shape): string[] => NAMING.filter((k) => s.rules.has(k))
/** Whether an object can have fields that the schema does not list. */
export const open = (s: Shape): boolean => !s.listed || s.patterns.size > 0 || naming(s).length > 0

export const isMax = (limit: string): boolean => /max/i.test(limit)
function within(limit: string, n: number, v: unknown): boolean {
  if (!about(limit, [jsonType(v)])) return true
  const over = (typeof v === 'string' ? [...v].length : Number(v)) - n
  return (isMax(limit) ? over < 0 : over > 0) || (over === 0 && !limit.startsWith('exclusive'))
}
function matches(pattern: unknown, v: unknown): boolean | undefined {
  try {
    return typeof v !== 'string' || new RegExp(String(pattern), 'u').test(v)
  } catch {
    return undefined
  }
}

/** Whether a single value keeps the types, values, limits and patterns of a shape. `undefined`: that can't be told. */
export function fits(s: Shape, v: unknown): boolean | undefined {
  const type = jsonType(v)
  if (!covers(kinds(s), type)) return false
  if (type === 'object' || type === 'array') {
    // What is said about its fields or items is not tried.
    const more = kinds({ ...s, types: undefined, values: undefined }) || s.required.size
    return s.values && has(s.values, v) && !more && !s.limits.size ? true : undefined
  }
  if (s.values && !has(s.values, v)) return false
  const tried = [
    ...[...s.limits].map(([limit, n]) => within(limit, n, v)),
    ...(s.rules.get('pattern') ?? []).map((rule) => matches(rule.pattern, v)),
  ]
  return tried.includes(false) ? false : tried.includes(undefined) ? undefined : true
}
/** Whether a single value is shown to fit an alternative. */
export const sure = (s: Shape, v: unknown): boolean =>
  fits(s, v) === true && [...s.rules.keys()].every((k) => k === 'pattern')

const nothing = (): Shape => ({
  types: undefined,
  values: undefined,
  limits: new Map(),
  rules: new Map(),
  fields: new Map(),
  listed: false,
  required: new Set(),
  patterns: new Map(),
  others: undefined,
  tuple: [],
  items: true,
  parts: new Map(),
  union: undefined,
})

/** What a schema's own keywords say. */
function own(s: Json): Shape {
  const types = typeof s.type === 'string' ? [s.type] : strings(s.type)
  const limits = new Map<string, number>()
  for (const k of LIMITS.keys()) {
    const n = s[k]
    // OpenAPI 3.0: `exclusiveMaximum: true` beside `maximum`.
    const exclusive = `exclusive${k[0]?.toUpperCase()}${k.slice(1)}`
    // A length or count is never less than 0.
    if (typeof n === 'number' && (n !== 0 || !/^min[A-Z]/.test(k)))
      limits.set(s[exclusive] === true ? exclusive : k, n)
  }
  const rules = new Map<string, Json[]>()
  for (const k of RULES.keys()) {
    if (s[k] === undefined || idle(k, s[k])) continue
    // Beside a union it names the branches.
    if (k === 'discriminator' && (s.oneOf || s.anyOf)) continue
    const group = [k, ...(BESIDE.get(k) ?? [])].filter((word) => s[word] !== undefined)
    // What is left over depends on all the rest of the schema.
    const rule = k.startsWith('unevaluated') ? s : Object.fromEntries(group.map((w) => [w, s[w]]))
    rules.set(k, [rule])
  }
  const parts = new Map<string, Node>()
  const file = record(s['x-fyrqo-file'])
  if (s.contentSchema !== undefined) parts.set(' data', node(s.contentSchema))
  if (typeof file?.maxBytes === 'number') parts.set(' file bytes', { maxLength: file.maxBytes })
  if (Array.isArray(file?.types)) parts.set(' file types', { enum: file.types })
  const older = Array.isArray(s.items)
  return {
    ...nothing(),
    types: types.length ? types : undefined,
    values: s.const !== undefined ? [s.const] : Array.isArray(s.enum) ? s.enum : undefined,
    limits,
    rules,
    fields: nodes(s.properties),
    listed: isRecord(s.properties),
    required: new Set(strings(s.required)),
    patterns: nodes(s.patternProperties),
    others: s.additionalProperties === undefined ? undefined : node(s.additionalProperties),
    tuple: list(older ? s.items : s.prefixItems).map(node),
    items: node(older ? s.additionalItems : s.items),
    parts,
  }
}

/** One schema for two that both hold. */
function both(x: Node, y: Node): Node {
  const parts = [x, y].flatMap((n) =>
    typeof n === 'object' && Object.keys(n).join() === 'allOf' ? list(n.allOf).map(node) : [n],
  )
  const said = parts.filter((n) => n !== true)
  const [one = true, ...more] = new Map(said.map((n) => [text(n), n])).values()
  return more.length ? { allOf: [one, ...more] } : one
}
function zip(x: Map<string, Node>, y: Map<string, Node>): Map<string, Node> {
  const out = new Map(x)
  for (const [k, n] of y) out.set(k, both(x.get(k) ?? true, n))
  return out
}
const add = (rules: Map<string, Json[]>, k: string, more: Json[]): Map<string, Json[]> =>
  new Map(rules).set(k, [...(rules.get(k) ?? []), ...more])

const asRule = ({ key, of, discriminator }: Union): Json => ({ [key]: of, discriminator })

/** What two shapes say together. When they can't be merged, the second stays a rule: `rule`, by its keyword. */
function meet(x: Shape, y: Shape, key: string, rule: Json): Shape {
  const free = (s: Shape): boolean => s.others === undefined || s.others === true
  const closed = (s: Shape): boolean => !free(s) || s.patterns.size > 0
  const lists = (s: Shape): boolean => s.items !== true || s.tuple.length > 0
  /** Whether `p` says something about a field that only `q` names. */
  const limits = (p: Shape, q: Shape): boolean =>
    closed(p) && (closed(q) || [...q.fields.keys(), ...q.required].some((k) => !p.fields.has(k)))
  if (limits(x, y) || limits(y, x) || (lists(x) && lists(y)) || (x.union && y.union))
    return { ...x, rules: add(x.rules, key, [rule]) }
  const out: Shape = {
    types: common(x.types, y.types),
    values: x.values && y.values ? x.values.filter((v) => has(y.values ?? [], v)) : x.values,
    limits: new Map(x.limits),
    rules: x.rules,
    fields: zip(x.fields, y.fields),
    listed: x.listed || y.listed,
    required: new Set([...x.required, ...y.required]),
    patterns: zip(x.patterns, y.patterns),
    others: free(x) ? (y.others ?? x.others) : x.others,
    ...(lists(x) ? { tuple: x.tuple, items: x.items } : { tuple: y.tuple, items: y.items }),
    parts: zip(x.parts, y.parts),
    union: x.union ?? y.union,
  }
  out.values ??= y.values
  for (const [k, n] of y.limits)
    out.limits.set(k, (isMax(k) ? Math.min : Math.max)(n, x.limits.get(k) ?? n))
  for (const [k, more] of y.rules) out.rules = add(out.rules, k, more)
  return out
}

/** `nullable: true` of OpenAPI 3.0: the value may be `null` as well. */
function orNull(s: Shape): Shape {
  const types = kinds(s)
  return {
    ...s,
    types: types && [...new Set([...types, 'null'])],
    values: s.values && [...s.values.filter((v) => v !== null), null],
    union: s.union && { ...s.union, of: [...s.union.of, { type: 'null' }] },
  }
}

/** A shape for each of its types, with what says something about that type. */
function split(s: Shape): Shape[] {
  return (
    kinds(s)?.flatMap((type) => {
      const listed = s.values?.filter((v) => covers([type], jsonType(v)))
      if (listed?.length === 0) return []
      const keep = <T>(from: Map<string, T>): Map<string, T> =>
        new Map([...from].filter(([k]) => about(k, [type])))
      const { fields, required, patterns, others, tuple, items } = nothing()
      return {
        ...s,
        types: [type],
        values: listed ?? (type === 'null' ? [null] : undefined),
        limits: keep(s.limits),
        rules: keep(s.rules),
        ...(type !== 'object' && { fields, listed: false, required, patterns, others }),
        ...(type !== 'array' && { tuple, items }),
      }
    }) ?? [s]
  )
}

/** The schemas of one document. Each is read once. */
export class Shapes {
  /** How many alternatives and fields were put together. Over `most`, a union stays one rule. */
  work = 0
  private readonly texts = new WeakMap<Json, string>()
  private readonly shapes = new Map<string, Shape>()
  private readonly all = new Map<string, Alternative[]>()

  constructor(
    private readonly doc: Json,
    private readonly most: number,
  ) {}

  /** The keywords that count. OpenAPI 3.0 knows none beside a `$ref`. */
  private words(s: Json): string[] {
    const alone = typeof s.$ref === 'string' && String(this.doc.openapi).startsWith('3.0')
    return alone ? ['$ref'] : words(s)
  }

  private target(ref: unknown): Node | undefined {
    const local = typeof ref === 'string' && ref.startsWith('#/')
    const at = local ? pointer(this.doc, ref) : undefined
    return at === undefined ? undefined : node(at)
  }

  /** What a reference leads to, as text: a place, or each schema with that anchor. Empty when it leads elsewhere. */
  behind(ref: string): string {
    const target = this.target(ref)
    if (target !== undefined) return this.text(target)
    const found: string[] = []
    const look = (v: unknown): void => {
      if (typeof v !== 'object' || v === null) return
      const s = record(v)
      if (s && [s.$anchor, s.$dynamicAnchor].includes(ref.slice(1))) found.push(this.text(s))
      for (const x of Object.values(v)) look(x)
    }
    if (/^#[^/]/.test(ref)) look(this.doc)
    return found.join()
  }

  /** A schema as text, the same for all that say the same in the same words. Notes and the order of keys don't count. */
  text(raw: unknown): string {
    const s = node(raw)
    if (typeof s === 'boolean') return String(s)
    const known = this.texts.get(s)
    if (known !== undefined) return known
    const all = this.words(s).sort()
    const out = `{${all.map((k) => `"${k}":${this.word(k, s[k])}`).join()}}`
    this.texts.set(s, out)
    return out
  }

  private word(k: string, v: unknown): string {
    const named = BY_NAME.has(k) ? record(v) : undefined
    if (named) {
      const fields = Object.keys(named).sort()
      return `{${fields.map((name) => `${text(name)}:${this.text(named[name])}`).join()}}`
    }
    if (!HOLDS.has(k)) return text(v)
    if (!Array.isArray(v)) return this.text(v)
    const all = v.map((s) => this.text(s))
    return `[${(UNORDERED.has(k) ? all.sort() : all).join()}]`
  }

  shape(raw: Node): Shape {
    const key = this.text(raw)
    let out = this.shapes.get(key)
    if (!out) {
      // As a part of itself it adds nothing.
      this.shapes.set(key, nothing())
      out = typeof raw === 'boolean' ? { ...nothing(), ...(!raw && { types: [] }) } : this.read(raw)
      this.shapes.set(key, out)
      this.work += out.fields.size * (1 + list(record(raw)?.allOf).length)
    }
    return out
  }

  /** What a schema stands for that is only a `$ref`. */
  private alias(s: Node): Node | undefined {
    return typeof s === 'object' && this.words(s).length === 1 ? this.target(s.$ref) : undefined
  }

  private read(s: Json): Shape {
    const alias = this.alias(s)
    if (alias !== undefined) return this.shape(alias)
    const target = this.target(s.$ref)
    let out = own(s)
    if (target !== undefined) out = meet(out, this.shape(target), 'allOf', { allOf: [target] })
    // It leads out of the document: all that can be compared is where to.
    else if (s.$ref !== undefined) out.rules.set('$ref', [{ $ref: s.$ref }])
    for (const part of list(s.allOf).map(node))
      out = meet(out, this.shape(part), 'allOf', { allOf: [part] })
    for (const key of ['oneOf', 'anyOf'] as const) {
      if (!Array.isArray(s[key])) continue
      const union = { key, of: s[key].map(node), discriminator: record(s.discriminator) }
      out = meet(out, { ...nothing(), union }, key, asRule(union))
    }
    // It is about the fields that nothing here names. When only the lists can, that means all others.
    const [rest, ...more] = out.rules.get('unevaluatedProperties') ?? []
    if (rest === s && !more.length && naming(out).length === 1 && !out.union) {
      out.others ??= node(s.unevaluatedProperties)
      out.rules.delete('unevaluatedProperties')
    }
    return s.nullable === true ? orNull(out) : out
  }

  /** The alternatives of a schema, one for each way through its unions and for each type. None when no value fits. */
  alternatives(raw: Node): Alternative[] {
    const key = this.text(raw)
    const known = this.all.get(key)
    if (known) return known
    // As an alternative of itself it adds nothing.
    this.all.set(key, [])
    const alias = this.alias(raw)
    const out = alias === undefined ? this.expand(raw) : this.alternatives(alias)
    this.all.set(key, out)
    return out
  }

  private expand(raw: Node): Alternative[] {
    const { union, ...rest } = this.shape(raw)
    const beside = { ...rest, union: undefined }
    if (union) {
      const only = [union.key, 'discriminator', 'nullable']
      const alone = typeof raw === 'object' && words(raw).every((k) => only.includes(k))
      const out = this.branches(beside, union, alone)
      if (out) return out
      beside.rules = add(rest.rules, union.key, [asRule(union)])
    }
    return split(beside).map((shape) => ({ shape, at: '', rivals: [] }))
  }

  /** The branches of a union, each together with the keywords beside it (`alone`: none). `undefined`: too many. */
  private branches(
    beside: Shape,
    { key, of, discriminator }: Union,
    alone: boolean,
  ): Alternative[] | undefined {
    const out: Alternative[] = []
    const branches: Branch[] = of.map((x) => ({ node: x, all: [] }))
    for (const [i, branch] of branches.entries()) {
      if (of.length > MOST || out.length > MOST || this.work > this.most) return undefined
      const inside = this.alternatives(branch.node)
      const rivals = key === 'oneOf' ? branches.filter((other) => other !== branch) : []
      const name = record(branch.node)?.$ref
      branch.all = inside.flatMap((x) => {
        const shape = this.tagged(x.shape, name, discriminator)
        const whole = x.node ?? (inside.length === 1 ? branch.node : undefined)
        return split(meet(beside, shape, 'allOf', { allOf: [branch.node] })).map((one) => ({
          shape: one,
          at: ` (${key} ${i + 1})${x.at}`,
          key,
          name: x.name ?? name,
          node: alone && shape === x.shape ? whole : undefined,
          rivals: [...rivals, ...x.rivals],
        }))
      })
      out.push(...branch.all)
      for (const x of branch.all) this.work += 1 + x.shape.fields.size
    }
    return out
  }

  /** A discriminator says by which value of a field a branch is chosen, also when the branch does not. */
  private tagged(s: Shape, name: unknown, discriminator: Json | undefined): Shape {
    const field = discriminator?.propertyName
    if (typeof field !== 'string' || typeof name !== 'string') return s
    const now = s.fields.get(field) ?? true
    if (this.alternatives(now).every((x) => x.shape.values)) return s
    const own = pointerName(name.slice(name.lastIndexOf('/') + 1))
    const mapped = Object.entries(record(discriminator?.mapping) ?? {})
      .filter(([, to]) => to === name || to === own)
      .map(([value]) => value)
    const tag = both(now, { enum: mapped.length ? mapped : [own] })
    return {
      ...s,
      fields: new Map(s.fields).set(field, tag),
      required: new Set([...s.required, field]),
    }
  }
}
