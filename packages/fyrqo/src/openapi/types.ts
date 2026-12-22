/**
 * TS declarations for the typed client, from an OpenAPI 3.0, 3.1 or 3.2 document: the app's own (`ApiPaths`) and
 * other services' (`Clients`, RFC 0019 §4). Every JSON Schema becomes the type of a value that matches it; what has
 * no TS form (`not`, `if`, a `pattern`) is left out, so a type is never wrong, only sometimes wider.
 */
import { isRecord, record, records } from '#config/guards'

type Json = Record<string, unknown>

/** How one document's schemas become types. */
export interface TsContext {
  /** The whole document: what a `$ref` that isn't a named schema points into. */
  doc: Json
  /** The type of a named schema (`#/components/schemas/<name>`), as the declarations call it. */
  named: (name: string) => string
  /** A field with a `default` is present: the validated shape, as the app's own endpoints get it. */
  defaults: boolean
  /** The pointers being expanded: one that comes back is a cycle, and stays `unknown`. */
  open: Set<string>
}

const SCHEMAS = '#/components/schemas/'
const ANY_OBJECT = 'Record<string, unknown>'
/** The methods the typed client calls. */
export const CLIENT_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

const key = (k: string): string => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k))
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
const union = (types: string[]): string => {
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
  if (name !== undefined && !name.includes('/')) return ctx.named(pointerName(name))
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
  const lines = Object.entries(props).map(([k, v]) => {
    const present = required.has(k) || (ctx.defaults && isRecord(v) && 'default' in v)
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

/** The body of a request or response: its JSON media type's schema (else its first), `none` without content. */
function contentTs(body: Json | undefined, none: string, indent: string, ctx: TsContext): string {
  const content = record(body?.content)
  if (!content || Object.keys(content).length === 0) return none
  const types = Object.keys(content)
  const json = types.find((t) => /^application\/(?:[\w.-]+\+)?json\b/.test(t)) ?? types[0]
  const media = record(json === undefined ? undefined : content[json])
  if (json === 'text/event-stream' && isRecord(media?.itemSchema)) {
    const fields = record(media.itemSchema.properties)
    return `AsyncIterable<${toTs(record(fields?.data)?.contentSchema, indent, ctx)}>`
  }
  return toTs(media?.schema, indent, ctx)
}

/** A parameter list as an object type: `{ id: string; page?: number }`. */
function paramsTs(list: Json[], indent: string, ctx: TsContext): string {
  const fields = list.map(
    (p) =>
      `${key(String(p.name))}${p.required === true || p.in === 'path' ? '' : '?'}: ${toTs(p.schema, indent, ctx)}`,
  )
  return `{ ${fields.join('; ')} }`
}

/** One operation's types as the client reads them: `params`, `query`, `body`, `response`, `responses`. */
function operationTs(op: Json, shared: Json[], ctx: TsContext, indent: string): string {
  const inner = `${indent}  `
  const own = records(op.parameters).map((p) => deref(ctx.doc, p) ?? p)
  const ids = new Set(own.map((p) => `${p.in}:${p.name}`))
  // The path's parameters, unless the operation declares one with the same name and place.
  const all = [...shared.filter((p) => !ids.has(`${p.in}:${p.name}`)), ...own]
  const fields: string[] = []
  const params = all.filter((p) => p.in === 'path')
  const query = all.filter((p) => p.in === 'query')
  if (params.length > 0) fields.push(`params: ${paramsTs(params, inner, ctx)}`)
  if (query.length > 0) fields.push(`query: ${paramsTs(query, inner, ctx)}`)
  const body = deref(ctx.doc, op.requestBody)
  if (body) fields.push(`body: ${contentTs(body, 'unknown', inner, ctx)}`)
  const responses = record(op.responses) ?? {}
  const ok = Object.keys(responses).find((c) => /^2\d\d$/.test(c))
  const okBody = ok === undefined ? undefined : deref(ctx.doc, responses[ok])
  fields.push(`response: ${okBody ? contentTs(okBody, 'undefined', inner, ctx) : 'unknown'}`)
  // An answer with no body: `undefined` when it succeeds, `null` as the problem of one that fails (`ApiError`).
  const byStatus = Object.entries(responses)
    .filter(([code]) => /^\d{3}$/.test(code))
    .map(([code, r]) => {
      const none = code.startsWith('2') ? 'undefined' : 'null'
      return `${code}: ${contentTs(deref(ctx.doc, r), none, `${inner}  `, ctx)}`
    })
  fields.push(`responses: { ${byStatus.join('; ')} }`)
  return `{\n${fields.map((f) => `${inner}${f}`).join('\n')}\n${indent}}`
}

/** The document's paths as an object type: path, then client method, then the operation's types. */
export function pathsTs(ctx: TsContext, indent = '  '): string {
  let out = '{\n'
  for (const [path, value] of Object.entries(record(ctx.doc.paths) ?? {})) {
    const item = deref(ctx.doc, value)
    if (!item) continue
    const shared = records(item.parameters).map((p) => deref(ctx.doc, p) ?? p)
    const ops = CLIENT_METHODS.flatMap((m) => {
      const op = record(item[m])
      if (!op) return []
      // Editors strike a deprecated operation through where it's used.
      const mark = op.deprecated === true ? `${indent}    /** @deprecated */\n` : ''
      return [`${mark}${indent}    ${m}: ${operationTs(op, shared, ctx, `${indent}    `)}`]
    })
    if (ops.length > 0)
      out += `${indent}  ${JSON.stringify(path)}: {\n${ops.join('\n')}\n${indent}  }\n`
  }
  return `${out}${indent}}`
}

/** The named schemas (`components.schemas`) as interface members. */
export function schemasTs(ctx: TsContext, indent: string): string {
  const schemas = record(record(ctx.doc.components)?.schemas) ?? {}
  return Object.entries(schemas)
    .map(([name, s]) => `${indent}${key(name)}: ${toTs(s, indent, ctx)}\n`)
    .join('')
}

/** `.fyrqo/types/api.d.ts`: fills `ApiPaths` for `createClient()`. */
export function apiDts(doc: Json, module = 'fyrqo/client'): string {
  const ctx: TsContext = {
    doc,
    named: (n) => `ApiSchemas[${JSON.stringify(n)}]`,
    defaults: true,
    open: new Set(),
  }
  let out = `// Generated by fyrqo from the OpenAPI document. Do not edit.\nexport {}\n\ndeclare module '${module}' {\n`
  out += `  interface ApiSchemas {\n${schemasTs(ctx, '    ')}  }\n`
  // The members of `pathsTs`'s object, as the interface's.
  out += `  interface ApiPaths ${pathsTs(ctx)}\n`
  const webhooks = Object.entries(record(doc.webhooks) ?? {})
  if (webhooks.length > 0) {
    out += '  interface ApiWebhooks {\n'
    for (const [name, item] of webhooks) {
      const post = record(record(item)?.post)
      // A request body reads as a response does: its JSON media type's schema.
      out += `    ${key(name)}: ${contentTs(deref(doc, post?.requestBody), 'unknown', '    ', ctx)}\n`
    }
    out += '  }\n'
  }
  out += '}\n'
  return out
}
