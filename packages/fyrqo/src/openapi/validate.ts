/**
 * JSON Schema 2020-12 validation for the keywords `s.*` emits (and common hand-written ones).
 * The Rust runtime (`fyrqo::schema`) implements the same rules with the same messages, so an
 * invalid request gets the same problem response on both.
 *
 * Supported: type, enum, const, minLength, maxLength, pattern, format (email, uuid, uri, date,
 * date-time), minimum, maximum, exclusiveMinimum, exclusiveMaximum, items, minItems, maxItems,
 * properties, required, additionalProperties, anyOf, default.
 */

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

const FORMATS: Record<string, RegExp> = {
  // Rust's `[^\s@]+@[^\s@]+\.[^\s@]+$`, rewritten: both runs could take the dots, which is quadratic on `a@....…` here
  // (Rust's regex crate is linear). The same set: a dot that is neither the domain's first nor its last character.
  email: /^[^\s@]+@[^\s@][^\s@.]*\.[^\s@]+$/,
  uuid: /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
  uri: /^[a-zA-Z][a-zA-Z0-9+.-]*:\S*$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  'date-time': /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
}

/**
 * Numbers in query strings and path params: decimal only, the same rule as Rust. `\d+(?:\.\d*)?` where Rust has
 * `\d+\.?\d*`: here that splits a run of digits every way, quadratic on `000…0x` (Rust's regex crate is linear).
 */
const NUMERIC = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

const typeOf = (v: unknown): string => {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number'
  return typeof v
}

const matches = (want: string, v: unknown): boolean => {
  const t = typeOf(v)
  return want === t || (want === 'number' && t === 'integer')
}

const show = (v: unknown): string => JSON.stringify(v)

const types = (s: Schema): string[] | undefined =>
  typeof s.type === 'string' ? [s.type] : Array.isArray(s.type) ? (s.type as string[]) : undefined

/** Strings from a URL (path params, query, forms) become numbers or booleans where the schema wants them. */
function coerce(s: Schema, v: unknown): unknown {
  if (typeof v !== 'string') return v
  const t = types(s)
  if (!t || t.includes('string')) return v
  if ((t.includes('number') || t.includes('integer')) && NUMERIC.test(v)) return Number(v)
  if (t.includes('boolean') && (v === 'true' || v === 'false')) return v === 'true'
  if (t.includes('null') && v === '') return null
  return v
}

function check(
  s: Schema,
  input: unknown,
  path: string,
  issues: Issue[],
  strings: boolean,
): unknown {
  const v = strings ? coerce(s, input) : input
  const t = types(s)
  if (t && !t.some((x) => matches(x, v))) {
    issues.push({ path, message: `Expected ${t.join(' or ')}` })
    return v
  }
  if ('const' in s && JSON.stringify(s.const) !== JSON.stringify(v)) {
    issues.push({ path, message: `Expected ${show(s.const)}` })
    return v
  }
  if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) {
    issues.push({ path, message: `Expected one of: ${s.enum.map(show).join(', ')}` })
    return v
  }
  if (Array.isArray(s.anyOf)) {
    for (const option of s.anyOf as Schema[]) {
      const sub: Issue[] = []
      const out = check(option, input, path, sub, strings)
      if (sub.length === 0) return out
    }
    issues.push({ path, message: 'Does not match any allowed schema' })
    return v
  }
  if (typeof v === 'string') {
    const len = [...v].length
    if (typeof s.minLength === 'number' && len < s.minLength)
      issues.push({ path, message: `At least ${plural(s.minLength, 'character')}` })
    if (typeof s.maxLength === 'number' && len > s.maxLength)
      issues.push({ path, message: `At most ${plural(s.maxLength, 'character')}` })
    if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v))
      issues.push({ path, message: `Does not match ${s.pattern}` })
    const f = typeof s.format === 'string' ? FORMATS[s.format] : undefined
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
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems)
      issues.push({ path, message: `At least ${plural(s.minItems, 'item')}` })
    if (typeof s.maxItems === 'number' && v.length > s.maxItems)
      issues.push({ path, message: `At most ${plural(s.maxItems, 'item')}` })
    if (s.items && typeof s.items === 'object')
      return v.map((x, i) => check(s.items as Schema, x, `${path}/${i}`, issues, strings))
  }
  if (typeOf(v) === 'object') {
    const obj = v as Record<string, unknown>
    const props = (s.properties ?? {}) as Record<string, Schema>
    const required = new Set((s.required ?? []) as string[])
    const out: Record<string, unknown> = {}
    for (const [k, p] of Object.entries(props)) {
      const at = `${path}/${k}`
      if (obj[k] === undefined) {
        if ('default' in p) put(out, k, structuredClone(p.default))
        else if (required.has(k)) issues.push({ path: at, message: 'Required' })
        continue
      }
      put(out, k, check(p, obj[k], at, issues, strings))
    }
    for (const [k, x] of Object.entries(obj)) {
      if (Object.hasOwn(props, k) || x === undefined) continue
      if (s.additionalProperties === false)
        issues.push({ path: `${path}/${k}`, message: 'Unknown property' })
      else if (s.additionalProperties && typeof s.additionalProperties === 'object')
        put(out, k, check(s.additionalProperties as Schema, x, `${path}/${k}`, issues, strings))
      else put(out, k, x)
    }
    return out
  }
  return v
}

/**
 * Sets an own property, also for the key `__proto__` (from JSON.parse it is an ordinary key; plain assignment would
 * replace the result's prototype, so the attacker's object would supply values for optional fields).
 */
function put(out: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true })
}

/**
 * Validates `value`; returns it with defaults filled in, plus any issues.
 * `strings: true` coerces URL strings ("2", "true") to the types the schema asks for.
 */
export function validate(schema: Schema, value: unknown, path = '', strings = false): Result {
  const issues: Issue[] = []
  const out = check(schema, value, path, issues, strings)
  return { value: out, issues }
}
