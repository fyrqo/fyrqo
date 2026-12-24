/**
 * TS declarations for the typed client, from an OpenAPI 3.0, 3.1 or 3.2 document: the app's own (`ApiPaths`) and
 * other services' (`Clients`, RFC 0019 §4). Every JSON Schema becomes the type of a value that matches it; what has
 * no TS form (`not`, `if`, a `pattern`) is left out, so a type is never wrong, only sometimes wider.
 */
import { isRecord, record } from '#config/guards'

type Json = Record<string, unknown>

/** How one document's schemas become types. */
export interface TsContext {
  /** The whole document: what a `$ref` that isn't a named schema points into. */
  doc: Json
  /** The type of a named schema (`#/components/schemas/<name>`), as the declarations call it. */
  named: (name: string, sent: boolean) => string
  /** A field with a `default` is present: the validated shape, as the app's own endpoints get it. */
  defaults: boolean
  /**
   * For a value that a call sends: a `default` may be left out. A required `readOnly` field is required in answers
   * alone, a `writeOnly` one in what is sent, as OpenAPI says.
   */
  sent: boolean
  /** The pointers being expanded: one that comes back is a cycle, and stays `unknown`. */
  open: Set<string>
}

const SCHEMAS = '#/components/schemas/'
const ANY_OBJECT = 'Record<string, unknown>'
/** The methods the typed client calls. */
export const CLIENT_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

export const key = (k: string): string => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k))
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
/** Whether a type has a `|` or `&` outside brackets and strings: it needs parentheses before `[]` or `&`. */
function compound(t: string): boolean {
  let depth = 0
  let quoted = false
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (quoted) {
      if (c === '\\') i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === '(' || c === '{' || c === '[' || c === '<') depth++
    else if (c === ')' || c === '}' || c === ']' || c === '>') depth--
    else if (depth === 0 && (c === '|' || c === '&')) return true
  }
  return false
}
/** A type that is safe before `[]` or inside `&`. */
const wrap = (t: string): string => (compound(t) ? `(${t})` : t)
export const union = (types: string[]): string => {
  const unique = [...new Set(types)]
  return unique.includes('unknown') ? 'unknown' : unique.length ? unique.join(' | ') : 'never'
}

export function pointerName(name: string): string {
  try {
    return decodeURIComponent(name).replaceAll('~1', '/').replaceAll('~0', '~')
  } catch {
    return name
  }
}

/** Text from a document or the config, safe in a comment on one line. */
export const comment = (text: string): string =>
  text.replaceAll('*/', '* /').replace(/[\r\n\u2028\u2029]+/g, ' ')

/** What a local JSON Pointer (`#/components/parameters/Id`) points at in `doc`. */
export function pointer(doc: Json, ref: string): unknown {
  if (!ref.startsWith('#')) return undefined
  let at: unknown = doc
  for (const raw of ref.slice(1).split('/').slice(1)) {
    const part = pointerName(raw)
    if (!at || typeof at !== 'object' || !Object.hasOwn(at, part)) return undefined
    at = Reflect.get(at, part)
    if (at === undefined) return undefined
  }
  return at
}

/** Follows `$ref`s (a parameter, a response, a request body) to the object; `undefined` past a cycle or outside. */
export function deref(doc: Json, value: unknown): Json | undefined {
  let at = record(value)
  for (let hops = 0; at && typeof at.$ref === 'string'; hops++) {
    if (hops > 32) return undefined
    at = record(pointer(doc, at.$ref))
  }
  return at
}

/** A JSON Schema as a TS type; `$ref`s to named schemas point at `ApiSchemas`. */
export function schemaToTs(s: Json | undefined, indent = ''): string {
  return toTs(s, indent, {
    doc: {},
    named: (n) => `ApiSchemas[${JSON.stringify(n)}]`,
    defaults: true,
    sent: false,
    open: new Set(),
  })
}

/** A JSON Schema (an object or `true`/`false`) as a TS type, in `ctx`'s document. */
export function toTs(s: unknown, indent: string, ctx: TsContext): string {
  if (s === false) return 'never'
  const schema = record(s)
  if (!schema || Object.keys(schema).length === 0) return 'unknown'
  if (typeof schema.$ref === 'string') return refTs(schema.$ref, indent, ctx)
  const parts: string[] = []
  if (Array.isArray(schema.allOf)) for (const x of schema.allOf) parts.push(toTs(x, indent, ctx))
  for (const k of ['oneOf', 'anyOf'] as const) {
    const list = schema[k]
    if (Array.isArray(list)) parts.push(union(list.map((x) => toTs(x, indent, ctx))))
  }
  const own = ownTs(schema, indent, ctx)
  // `type: object` next to `oneOf` adds nothing the branches don't say.
  if (own !== undefined && !(parts.length > 0 && own === ANY_OBJECT)) parts.push(own)
  const known = parts.filter((p) => p !== 'unknown')
  const type = known.length > 1 ? known.map(wrap).join(' & ') : (known[0] ?? 'unknown')
  // OpenAPI 3.0's `nullable`; 3.1 says it with `type: [..., 'null']`, which `ownTs` reads.
  return schema.nullable === true && type !== 'unknown' ? `${type} | null` : type
}

function refTs(ref: string, indent: string, ctx: TsContext): string {
  const name = ref.startsWith(SCHEMAS) ? ref.slice(SCHEMAS.length) : undefined
  // A named schema is declared once and referred to by name, so recursion is fine.
  if (name !== undefined && !name.includes('/')) return ctx.named(pointerName(name), ctx.sent)
  if (ctx.open.has(ref)) return 'unknown'
  const target = pointer(ctx.doc, ref)
  // Another file's schema: not read (the document is meant to be bundled).
  if (target === undefined) return 'unknown'
  ctx.open.add(ref)
  try {
    return toTs(target, indent, ctx)
  } finally {
    ctx.open.delete(ref)
  }
}

/** The type the schema's own keywords say (`const`, `enum`, `type`), `undefined` when it says none. */
function ownTs(s: Json, indent: string, ctx: TsContext): string | undefined {
  if (record(s['x-fyrqo-file'])) return strings(s.type).includes('null') ? 'Blob | null' : 'Blob'
  if (record(s['x-fyrqo-stream'])) return `AsyncIterable<${toTs(s['x-fyrqo-stream'], indent, ctx)}>`
  if ('const' in s) return JSON.stringify(s.const)
  if (Array.isArray(s.enum)) return union(s.enum.map((v) => JSON.stringify(v)))
  const types = typeof s.type === 'string' ? [s.type] : strings(s.type)
  if (types.length === 0) {
    if ('properties' in s || 'additionalProperties' in s) types.push('object')
    else if ('items' in s || 'prefixItems' in s) types.push('array')
    else return undefined
  }
  return union(types.map((t) => typeTs(t, s, indent, ctx)))
}

function typeTs(type: string, s: Json, indent: string, ctx: TsContext): string {
  switch (type) {
    case 'string':
      return 'string'
    case 'number':
    case 'integer':
      return 'number'
    case 'boolean':
      return 'boolean'
    case 'null':
      return 'null'
    case 'array':
      return arrayTs(s, indent, ctx)
    case 'object':
      return objectTs(s, indent, ctx)
  }
  return 'unknown'
}

function arrayTs(s: Json, indent: string, ctx: TsContext): string {
  if (Array.isArray(s.prefixItems)) {
    const fixed = s.prefixItems.map((x) => toTs(x, indent, ctx))
    const rest = s.items === false ? [] : [`...${wrap(toTs(s.items, indent, ctx))}[]`]
    return `[${[...fixed, ...rest].join(', ')}]`
  }
  return `${wrap(toTs(s.items, indent, ctx))}[]`
}

function objectTs(s: Json, indent: string, ctx: TsContext): string {
  const props = record(s.properties) ?? {}
  const required = new Set(strings(s.required))
  const inner = `${indent}  `
  const elsewhere = ctx.sent ? 'readOnly' : 'writeOnly'
  const lines = Object.entries(props).map(([k, v]) => {
    const present =
      (required.has(k) &&
        record(v)?.[elsewhere] !== true &&
        deref(ctx.doc, v)?.[elsewhere] !== true) ||
      (ctx.defaults && !ctx.sent && isRecord(v) && 'default' in v)
    return `${inner}${key(k)}${present ? '' : '?'}: ${toTs(v, inner, ctx)}`
  })
  const extra = s.additionalProperties
  const open = extra === true || (isRecord(extra) && Object.keys(extra).length === 0)
  if (lines.length === 0) {
    if (extra === false) return 'Record<string, never>'
    if (isRecord(extra) && !open) return `{ [key: string]: ${toTs(extra, inner, ctx)} }`
    return ANY_OBJECT
  }
  // A typed index signature would have to cover the named fields too: any value, then.
  if (open || isRecord(extra) || isRecord(s.patternProperties))
    lines.push(`${inner}[key: string]: unknown`)
  return `{\n${lines.join('\n')}\n${indent}}`
}
