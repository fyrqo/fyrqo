/**
 * JSON Schema 2020-12 validation for the keywords `s.*` emits (and common hand-written ones).
 * The Rust runtime (`fyrqo::schema`) implements the same rules with the same messages, so an
 * invalid request gets the same problem response on both.
 *
 * Supported: type, enum, const, minLength, maxLength, pattern, format (email, uuid, uri, date,
 * date-time), minimum, maximum, exclusiveMinimum, exclusiveMaximum, items, minItems, maxItems,
 * properties, required, additionalProperties, anyOf, oneOf, allOf, local $ref, not, default.
 */
import {
  SCHEMA_FORMAT_DATE,
  SCHEMA_FORMAT_DATE_TIME,
  SCHEMA_FORMAT_EMAIL,
  SCHEMA_FORMAT_URI,
  SCHEMA_FORMAT_UUID,
  SCHEMA_MAX_DEPTH,
  SCHEMA_MAX_ISSUES,
  SCHEMA_NUMERIC,
  SCHEMA_PATTERN_CACHE,
} from '#config/defaults-schema'

import { isRecord, record } from '#config/guards'
import { listed } from './fields.ts'
import { checkRules, referenced, schemaRules } from './rules.ts'
import { checkFile } from './upload.ts'

export interface Issue {
  /** JSON Pointer to the value, e.g. `/body/tags/0`. */
  path: string
  message: string
}

export interface Result {
  value: unknown
  issues: Issue[]
}

type Schema = { [key: string]: unknown }

/** The formats checked, from the rules both runtimes share (`#config/defaults`). */
const FORMATS: Record<string, RegExp> = {
  email: new RegExp(SCHEMA_FORMAT_EMAIL),
  uuid: new RegExp(SCHEMA_FORMAT_UUID),
  uri: new RegExp(SCHEMA_FORMAT_URI),
  date: new RegExp(SCHEMA_FORMAT_DATE),
  'date-time': new RegExp(SCHEMA_FORMAT_DATE_TIME),
}

/** Compiled `pattern`s, kept for reuse up to a bound: a schema's patterns are compiled once, not per request. */
const patterns = new Map<string, RegExp>()
function patternOf(source: string): RegExp {
  let re = patterns.get(source)
  if (!re) {
    re = new RegExp(source, 'u')
    if (patterns.size < SCHEMA_PATTERN_CACHE) patterns.set(source, re)
  }
  return re
}

/** Numbers in query strings and path params: decimal only, the same rule as Rust. */
const NUMERIC = new RegExp(SCHEMA_NUMERIC)

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

const typeOf = (v: unknown): string => {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number'
  return typeof v
}

const matches = (want: string, v: unknown): boolean => {
  if (
    typeof v === 'number' &&
    (!Number.isFinite(v) || (want === 'integer' && !Number.isSafeInteger(v)))
  )
    return false
  const t = typeOf(v)
  return want === t || (want === 'number' && t === 'integer')
}

const show = (v: unknown): string => JSON.stringify(v)

export const types = (s: Schema): string[] | undefined =>
  typeof s.type === 'string' ? [s.type] : Array.isArray(s.type) ? (s.type as string[]) : undefined

/** Strings from a URL (path params, query, forms) become numbers or booleans where the schema wants them. */
export function coerce(t: string[] | undefined, v: unknown): unknown {
  if (typeof v !== 'string') return v
  if (!t || t.includes('string')) return v
  if ((t.includes('number') || t.includes('integer')) && NUMERIC.test(v)) return Number(v)
  if (t.includes('boolean') && (v === 'true' || v === 'on' || v === 'false')) return v !== 'false'
  if (t.includes('null') && v === '') return null
  return v
}

function same(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    depth >= SCHEMA_MAX_DEPTH ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && same(Reflect.get(a, key), Reflect.get(b, key), depth + 1),
    )
  )
}

/** Where issues go: the list of the answer, or a probe. The check stops once it is full. */
interface Issues {
  readonly length: number
  push(issue: Issue): unknown
}

/** A branch of a union, or `not`: its first issue settles it, so one fills it. */
class Probe implements Issues {
  length = SCHEMA_MAX_ISSUES - 1
  issue: Issue | undefined
  value: unknown
  push(issue: Issue): void {
    this.issue ??= issue
    this.length++
  }
  /** The value goes on deeper than a check looks, so whether it fits is not known. */
  get deep(): boolean {
    return this.issue?.message === TOO_DEEP
  }
}

const full = (issues: Issues): boolean => issues.length >= SCHEMA_MAX_ISSUES

/** What a `$ref`'s target made of one list or object. The facts about one value are linked. */
interface Fact {
  target: unknown
  value: unknown
  /** Why the value does not fit. Only a probe can use it again: a list wants every issue. */
  issue: Issue | undefined
  /** Whether `value` says something else than the input: a default filled in, a text converted. */
  changed: boolean
  next: Fact | undefined
}

type Known = Map<unknown, Fact | undefined>

/** One call of `validate`. */
interface Run {
  root: Schema
  strings: boolean
  /** Whether defaults are filled in. */
  fill: boolean
  /** How many values were changed so far. */
  changes: number
  /**
   * What is known about the lists and objects met. Only through a `$ref` can branches lead to the same value with
   * the same schema again, and each level of a recursive schema would double the work.
   */
  known: Known | undefined
}

/** Too many lists and objects inside each other to look further, so nothing is known about the value. */
const TOO_DEEP = 'Schema depth exceeded'

function scalarRules(s: Schema, v: unknown, path: string, issues: Issues): void {
  if (typeof v === 'string') {
    const len = s.minLength === undefined && s.maxLength === undefined ? 0 : [...v].length
    if (typeof s.minLength === 'number' && len < s.minLength)
      issues.push({ path, message: `At least ${plural(s.minLength, 'character')}` })
    if (typeof s.maxLength === 'number' && len > s.maxLength)
      issues.push({ path, message: `At most ${plural(s.maxLength, 'character')}` })
    if (typeof s.pattern === 'string' && !patternOf(s.pattern).test(v))
      issues.push({ path, message: `Does not match ${s.pattern}` })
    const f =
      typeof s.format === 'string' && Object.hasOwn(FORMATS, s.format)
        ? FORMATS[s.format]
        : undefined
    if (f && !f.test(v)) issues.push({ path, message: `Invalid ${s.format}` })
  }
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum)
      issues.push({ path, message: `At least ${s.minimum}` })
    if (typeof s.maximum === 'number' && v > s.maximum)
      issues.push({ path, message: `At most ${s.maximum}` })
    if (typeof s.exclusiveMinimum === 'number' && v <= s.exclusiveMinimum)
      issues.push({ path, message: `Greater than ${s.exclusiveMinimum}` })
    if (typeof s.exclusiveMaximum === 'number' && v >= s.exclusiveMaximum)
      issues.push({ path, message: `Less than ${s.exclusiveMaximum}` })
  }
}

/** Checks one value. `depth` counts the lists and objects around it: a `$ref` or a branch looks at the same value. */
function check(
  raw: unknown,
  input: unknown,
  path: string,
  issues: Issues,
  run: Run,
  depth: number,
): unknown {
  if (full(issues) || raw === true) return input
  if (depth > SCHEMA_MAX_DEPTH) {
    issues.push({ path, message: TOO_DEEP })
    return input
  }
  const s = record(raw)
  if (!s) {
    issues.push({ path, message: 'Value not allowed' })
    return input
  }
  const t = types(s)
  const file = record(s['x-fyrqo-file'])
  if (file) return checkFile(file, input, path, issues, t?.includes('null') === true)
  let v = run.strings ? coerce(t, input) : input
  if (v !== input) run.changes++
  if (typeof s.$ref === 'string')
    v = refer(referenced(run.root, s.$ref), v, path, issues, run, depth)
  if (Array.isArray(s.allOf))
    for (const branch of s.allOf) v = check(branch, v, path, issues, run, depth)
  if (full(issues)) return v
  for (const key of ['anyOf', 'oneOf'] as const) {
    const branches = s[key]
    if (!Array.isArray(branches)) continue
    const chosen = choose(key, branches, v, path, run, depth)
    if (typeof chosen === 'string') {
      issues.push({ path, message: chosen })
      return v
    }
    v = chosen.value
  }
  if (Object.hasOwn(s, 'not')) {
    const { changes } = run
    const tried = probe(s.not, v, path, run, depth)
    run.changes = changes
    if (!tried.issue || tried.deep) {
      issues.push({ path, message: tried.deep ? TOO_DEEP : 'Value not allowed' })
      return v
    }
  }
  if (t && !t.some((x) => matches(x, v))) {
    issues.push({ path, message: `Expected ${t.join(' or ')}` })
    return v
  }
  if ('const' in s && !same(s.const, v)) {
    issues.push({ path, message: `Expected ${show(s.const)}` })
    return v
  }
  if (Array.isArray(s.enum) && !s.enum.some((e) => same(e, v))) {
    issues.push({ path, message: `Expected one of: ${s.enum.map(show).join(', ')}` })
    return v
  }
  scalarRules(s, v, path, issues)
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems)
      issues.push({ path, message: `At least ${plural(s.minItems, 'item')}` })
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) {
      issues.push({ path, message: `At most ${plural(s.maxItems, 'item')}` })
      return v
    }
    // A library's tuple: `items` is about those after its first ones.
    if (s.items !== undefined && !s.prefixItems) {
      const out: unknown[] = []
      for (let i = 0; i < v.length && !full(issues); i++)
        out.push(check(s.items, v[i], `${path}/${i}`, issues, run, depth + 1))
      return out
    }
  }
  if (isRecord(v) && (s.properties || s.required || s.additionalProperties !== undefined))
    return object(s, v, path, issues, run, depth + 1)
  return v
}

/** Tries a schema on a value, up to the first issue. */
function probe(schema: unknown, v: unknown, path: string, run: Run, depth: number): Probe {
  const found = new Probe()
  found.value = check(schema, v, path, found, run, depth)
  return found
}

/** The first branch of `anyOf` that fits, or the only one of `oneOf`; else what is wrong. */
function choose(
  key: 'anyOf' | 'oneOf',
  branches: unknown[],
  v: unknown,
  path: string,
  run: Run,
  depth: number,
): Probe | string {
  const wrong =
    key === 'anyOf' ? 'Does not match any allowed schema' : 'Expected exactly one matching schema'
  const { changes } = run
  let found: Probe | undefined
  let changed = changes
  let deep = false
  for (const branch of branches) {
    // What a branch changed counts only when it is the one.
    run.changes = changes
    const tried = probe(branch, v, path, run, depth)
    if (tried.issue) {
      deep ||= tried.deep
      continue
    }
    if (key === 'anyOf') return tried
    if (found) return wrong
    found = tried
    changed = run.changes
  }
  run.changes = changed
  return deep ? TOO_DEEP : (found ?? wrong)
}

/** Whether a list or object holds another one. */
const nests = (v: object): boolean =>
  (Array.isArray(v) ? v : Object.values(v)).some((x) => typeof x === 'object' && x !== null)

/**
 * Checks a value by the target of a `$ref`. A list or object with others inside is checked by each target once.
 * To check a flat one again costs no more than to remember it.
 */
function refer(
  target: unknown,
  v: unknown,
  path: string,
  issues: Issues,
  run: Run,
  depth: number,
): unknown {
  const { known, changes } = run
  if (!known || typeof v !== 'object' || v === null || !nests(v))
    return check(target, v, path, issues, run, depth)
  const probing = issues instanceof Probe
  for (let fact = known.get(v); fact; fact = fact.next) {
    if (fact.target !== target || (fact.issue && !probing)) continue
    if (fact.issue) issues.push(fact.issue)
    if (fact.changed) run.changes++
    return fact.value
  }
  const before = issues.length
  const value = check(target, v, path, issues, run, depth)
  const issue = probing ? issues.issue : undefined
  if (!probing && issues.length > before) return value
  const changed = run.changes > changes
  learn(known, v, { target, value, issue, changed, next: undefined })
  // The result fits as well. One that says the same shares all that is known about the value.
  if (issue || value === v) return value
  if (changed) learn(known, value, { target, value, issue, changed: false, next: undefined })
  else known.set(value, known.get(v))
  return value
}

/** Adds a fact to those of a value. */
function learn(known: Known, v: unknown, fact: Fact): void {
  const first = known.get(v)
  if (first) {
    fact.next = first.next
    first.next = fact
  } else known.set(v, fact)
}

/** Checks an object. `depth` is that of its values. */
function object(
  s: Schema,
  obj: Schema,
  path: string,
  issues: Issues,
  run: Run,
  depth: number,
): unknown {
  const props = record(s.properties) ?? {}
  const required = new Set(
    Array.isArray(s.required) ? s.required.filter((k): k is string => typeof k === 'string') : [],
  )
  const out: Schema = {}
  for (const [k, p] of Object.entries(props)) {
    if (full(issues)) break
    const at = `${path}/${k}`
    if (!Object.hasOwn(obj, k) || obj[k] === undefined) {
      const schema = record(p)
      if (schema && 'default' in schema) {
        if (!run.fill) continue
        put(out, k, structuredClone(schema.default))
        run.changes++
      } else if (required.has(k)) issues.push({ path: at, message: 'Required' })
      continue
    }
    const x = run.strings ? listed(p, obj[k], run.root) : obj[k]
    put(out, k, check(p, x, at, issues, run, depth))
  }
  for (const k of required) {
    if (full(issues)) break
    if (!Object.hasOwn(props, k) && !Object.hasOwn(obj, k))
      issues.push({ path: `${path}/${k}`, message: 'Required' })
  }
  for (const k of Object.keys(obj)) {
    if (full(issues)) break
    const x = obj[k]
    if (Object.hasOwn(props, k) || x === undefined) continue
    if (s.additionalProperties === false)
      issues.push({ path: `${path}/${k}`, message: 'Unknown property' })
    else if (s.additionalProperties && typeof s.additionalProperties === 'object')
      put(out, k, check(s.additionalProperties, x, `${path}/${k}`, issues, run, depth))
    else put(out, k, x)
  }
  return out
}

/**
 * Sets an own property, also for the key `__proto__` (from JSON.parse it is an ordinary key; plain assignment would
 * replace the result's prototype, so the attacker's object would supply values for optional fields).
 */
function put(out: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
}

type Compiled = (value: unknown, path: string, issues: Issues, strings: boolean) => unknown
const helpers = {
  same,
  limit: SCHEMA_MAX_ISSUES,
  probe: () => new Probe(),
  checkFile,
  coerce,
  matches,
  patternOf,
  formats: FORMATS,
  put,
}
let lookup: ((schema: Schema, h: typeof helpers) => Compiled | undefined) | undefined

/** Keep the interpreter tree-shakeable when an endpoint has no schema, and link each schema once. */
export function bindValidators(
  factory: (bindings: typeof helpers) => ReadonlyMap<string, Compiled>,
): void {
  const linked = new WeakMap<Schema, Compiled | undefined>()
  let table: ReadonlyMap<string, Compiled> | undefined
  lookup = (schema, h) => {
    if (!linked.has(schema)) {
      table ??= factory(h)
      linked.set(schema, table.get(JSON.stringify(schema)))
    }
    return linked.get(schema)
  }
}

const memory = (remember: boolean): Known | undefined => (remember ? new Map() : undefined)

/**
 * Validates `value`; returns it with defaults filled in, plus any issues.
 * `strings: true` coerces URL strings ("2", "true") to the types the schema asks for.
 */
export function validate(schema: Schema, value: unknown, path = '', strings = false): Result {
  const { remember } = checkRules(schema)
  const issues: Issue[] = []
  const run = lookup?.(schema, helpers)
  const known = memory(remember)
  const out = run
    ? run(value, path, issues, strings)
    : check(
        schema,
        value,
        path,
        issues,
        { root: schema, strings, fill: true, changes: 0, known },
        0,
      )
  if (issues.length > SCHEMA_MAX_ISSUES) issues.length = SCHEMA_MAX_ISSUES
  return { value: out, issues }
}

/**
 * Reads a value, text unless `strings` is `false`, by a schema of `root` that belongs to a library. Its rules only help
 * to tell what the value means: those Fyrqo does not know are skipped, and defaults are the library's to fill in.
 */
export function scan(
  root: Schema,
  schema: unknown,
  value: unknown,
  path: string,
  strings = true,
): Result {
  const known = memory(schemaRules(root).remember)
  const issues: Issue[] = []
  const run = { root, strings, fill: false, changes: 0, known }
  try {
    return { value: check(schema, value, path, issues, run, 0), issues }
  } catch (e) {
    // A pattern may be written for other flags than `u`.
    if (!(e instanceof SyntaxError)) throw e
    return { value, issues: [{ path, message: e.message }] }
  }
}
