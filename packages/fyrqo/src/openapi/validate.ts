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
} from '#config/defaults'

import { isRecord, record } from '#config/guards'
import { checkRules, referenced } from './fields.ts'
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

const types = (s: Schema): string[] | undefined =>
  typeof s.type === 'string' ? [s.type] : Array.isArray(s.type) ? (s.type as string[]) : undefined

/** Strings from a URL (path params, query, forms) become numbers or booleans where the schema wants them. */
function coerce(t: string[] | undefined, v: unknown): unknown {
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

function scalarRules(s: Schema, v: unknown, path: string, issues: Issue[]): void {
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

function check(
  raw: unknown,
  input: unknown,
  path: string,
  issues: Issue[],
  strings: boolean,
  root: Schema,
  depth = 0,
): unknown {
  if (issues.length >= SCHEMA_MAX_ISSUES || raw === true) return input
  if (depth > SCHEMA_MAX_DEPTH) {
    issues.push({ path, message: 'Schema depth exceeded' })
    return input
  }
  const s = record(raw)
  if (!s) {
    issues.push({ path, message: 'Value not allowed' })
    return input
  }
  const child = (sub: unknown, value: unknown, at: string, list = issues) =>
    check(sub, value, at, list, strings, root, depth + 1)
  const t = types(s)
  const file = record(s['x-fyrqo-file'])
  if (file) return checkFile(file, input, path, issues, t?.includes('null') === true)
  let v = strings ? coerce(t, input) : input
  if (typeof s.$ref === 'string') v = child(referenced(root, s.$ref), v, path)
  if (Array.isArray(s.allOf)) for (const branch of s.allOf) v = child(branch, v, path)
  for (const key of ['anyOf', 'oneOf']) {
    const branches = s[key]
    if (!Array.isArray(branches)) continue
    let found = 0
    let selected: unknown
    for (const branch of branches) {
      const sub: Issue[] = []
      const result = child(branch, v, path, sub)
      if (!sub.length) {
        selected = result
        if (++found > 1 || key === 'anyOf') break
      }
    }
    if (found !== 1) {
      issues.push({
        path,
        message:
          key === 'anyOf'
            ? 'Does not match any allowed schema'
            : 'Expected exactly one matching schema',
      })
      return v
    }
    v = selected
  }
  if (Object.hasOwn(s, 'not')) {
    const sub: Issue[] = []
    child(s.not, v, path, sub)
    if (!sub.length) {
      issues.push({ path, message: 'Value not allowed' })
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
    if (s.items !== undefined) {
      const out: unknown[] = []
      for (let i = 0; i < v.length && issues.length < SCHEMA_MAX_ISSUES; i++)
        out.push(child(s.items, v[i], `${path}/${i}`))
      return out
    }
  }
  if (isRecord(v) && (s.properties || s.required || s.additionalProperties !== undefined))
    return object(s, v, path, issues, child)
  return v
}

function object(
  s: Schema,
  obj: Schema,
  path: string,
  issues: Issue[],
  child: (sub: unknown, x: unknown, at: string) => unknown,
): unknown {
  const props = record(s.properties) ?? {}
  const required = new Set(
    Array.isArray(s.required) ? s.required.filter((k): k is string => typeof k === 'string') : [],
  )
  const out: Schema = {}
  for (const [k, p] of Object.entries(props)) {
    if (issues.length >= SCHEMA_MAX_ISSUES) break
    const at = `${path}/${k}`
    if (!Object.hasOwn(obj, k) || obj[k] === undefined) {
      const schema = record(p)
      if (schema && 'default' in schema) put(out, k, structuredClone(schema.default))
      else if (required.has(k)) issues.push({ path: at, message: 'Required' })
      continue
    }
    put(out, k, child(p, obj[k], at))
  }
  for (const k of required) {
    if (issues.length >= SCHEMA_MAX_ISSUES) break
    if (!Object.hasOwn(props, k) && !Object.hasOwn(obj, k))
      issues.push({ path: `${path}/${k}`, message: 'Required' })
  }
  for (const k of Object.keys(obj)) {
    if (issues.length >= SCHEMA_MAX_ISSUES) break
    const x = obj[k]
    if (Object.hasOwn(props, k) || x === undefined) continue
    if (s.additionalProperties === false)
      issues.push({ path: `${path}/${k}`, message: 'Unknown property' })
    else if (s.additionalProperties && typeof s.additionalProperties === 'object')
      put(out, k, child(s.additionalProperties, x, `${path}/${k}`))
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

type Compiled = (value: unknown, path: string, issues: Issue[], strings: boolean) => unknown
const helpers = {
  same,
  limit: SCHEMA_MAX_ISSUES,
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

/**
 * Validates `value`; returns it with defaults filled in, plus any issues.
 * `strings: true` coerces URL strings ("2", "true") to the types the schema asks for.
 */
export function validate(schema: Schema, value: unknown, path = '', strings = false): Result {
  checkRules(schema)
  const issues: Issue[] = []
  const run = lookup?.(schema, helpers)
  const out = run
    ? run(value, path, issues, strings)
    : check(schema, value, path, issues, strings, schema)
  if (issues.length > SCHEMA_MAX_ISSUES) issues.length = SCHEMA_MAX_ISSUES
  return { value: out, issues }
}
