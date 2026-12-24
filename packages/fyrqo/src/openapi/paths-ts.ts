/**
 * TS declarations of a document's operations for the typed client: what a call sends, as the client writes it, and what
 * comes back, as it reads it. The app's own document fills `ApiPaths`, another service's its place in `Clients`.
 */
import { isRecord, record, records } from '#config/guards'
import { described, fields, takes } from './fields.ts'
import { CLIENT_METHODS, comment, deref, key, type TsContext, toTs, union } from './types.ts'

type Json = Record<string, unknown>

const JSON_TYPE = /^(?:application\/(?:[\w.-]+\+)?json|\*\/\*)\s*(?:;|$)/i
const FORM_TYPE = /^multipart\/form-data\s*(?:;|$)/i

/** The media type the client uses for a body: its JSON one, else its first. */
function mediaOf(body: Json | undefined): [type: string, media: Json] | undefined {
  const all = Object.entries(record(body?.content) ?? {})
  const found = all.find(([type]) => JSON_TYPE.test(type)) ?? all[0]
  return found && [found[0], record(found[1]) ?? {}]
}

/** What the client gives for the body of an answer: parsed JSON, a stream's events, text, else a `Blob`. */
function answerTs(answer: Json | undefined, none: string, indent: string, ctx: TsContext): string {
  const found = mediaOf(answer)
  if (!found) return none
  const [type, media] = found
  if (type === 'text/event-stream' && isRecord(media.itemSchema)) {
    const data = record(record(media.itemSchema.properties)?.data)
    return `AsyncIterable<${toTs(data?.contentSchema, indent, ctx)}>`
  }
  if (JSON_TYPE.test(type) || /^text\/|ndjson/i.test(type)) return toTs(media.schema, indent, ctx)
  // A problem that is no JSON is `null`.
  return none === 'null' ? none : 'Blob'
}

/** The media type of a body that the client can't write; `undefined` for JSON and for a form. */
export function unsendable(doc: Json, op: Json): string | undefined {
  const [type] = mediaOf(deref(doc, op.requestBody)) ?? []
  return type === undefined || JSON_TYPE.test(type) || FORM_TYPE.test(type) ? undefined : type
}

/** A form by its fields, when a file is among them for sure: only then the data client writes one. Else a `FormData`. */
function formTs(schema: unknown, indent: string, ctx: TsContext): string {
  const plan = fields(record(schema), ctx.doc)
  const { required } = plan
  const all = Array.from(plan.props.keys(), (name): [string, Json] => {
    const s = described(plan, name)
    return [name, deref(ctx.doc, s) ?? s]
  })
  if (all.some(([, s]) => s['x-fyrqo-file'])) return toTs(schema, indent, ctx)
  const file = (s: Json): boolean =>
    s.format === 'binary' || (s.contentMediaType !== undefined && s.contentEncoding === undefined)
  const many = (s: Json): boolean =>
    ['array', 'object'].some((type) => takes(s, type, ctx.doc) === true)
  if (!all.some(([name, s]) => file(s) && required.has(name)) || all.some(([, s]) => many(s)))
    return 'FormData'
  const inner = `${indent}  `
  const lines = all.map(
    ([name, s]) =>
      `${inner}${key(name)}${required.has(name) ? '' : '?'}: ${file(s) ? 'Blob' : toTs(s, inner, ctx)}`,
  )
  return `{\n${lines.join('\n')}\n${indent}}`
}

/** The `body` of a call, with a word on one that needs a header of its own or can't be sent. */
function bodyTs(op: Json, body: Json, indent: string, ctx: TsContext): string {
  const name = body.required === true ? 'body' : 'body?'
  const refused = unsendable(ctx.doc, op)
  if (refused)
    return `/** ${comment(refused)}: the client does not send it. */\n${indent}${name}: never`
  const [type = '', media] = mediaOf(body) ?? []
  if (FORM_TYPE.test(type)) return `${name}: ${formTs(media?.schema, indent, ctx)}`
  const own = /^(?:application\/json|\*|$)/i.test(type)
  const note = own
    ? ''
    : `/** Send the header \`content-type: ${comment(type)}\` with it. */\n${indent}`
  return `${note}${name}: ${toTs(media?.schema, indent, ctx)}`
}

/** A parameter list as an object type: `{ id: string; page?: number }`. */
function paramsTs(list: Json[], fieldsOf: (p: Json) => string[]): string {
  return `{ ${list.flatMap(fieldsOf).join('; ')} }`
}

/**
 * A query parameter by the names and values that the client writes: a name for each value, and once more for each item
 * of a list. An object is a name for each of its fields (`'created[gte]'`), and a list in one value is its text.
 */
function queryTs(p: Json, indent: string, ctx: TsContext): string[] {
  const name = String(p.name)
  const field = (name: string, schema: unknown, must: boolean): string =>
    `${key(name)}${must ? '' : '?'}: ${toTs(schema, indent, ctx)}`
  const must = p.required === true
  const has = (schema: unknown, type: string): boolean => takes(schema, type, ctx.doc) === true
  const [list, object] = [has(p.schema, 'array'), has(p.schema, 'object')]
  if (!p.content && !list && !object) return [field(name, p.schema, must)]
  const style = p.style ?? 'form'
  const deep = style === 'deepObject'
  if (p.content || !(deep || (style === 'form' && p.explode !== false)))
    return [field(name, { type: 'string' }, must)]
  if (!object) return [field(deep ? `${name}[]` : name, p.schema, must)]
  const at = (part: string): string => (deep ? `${name}[${part}]` : part)
  const plan = fields(record(p.schema), ctx.doc)
  const s = deref(ctx.doc, p.schema)
  const ones = records(s?.anyOf ?? s?.oneOf).filter((branch) => !has(branch, 'object'))
  const parts = Array.from(plan.props.keys(), (part) => {
    const schema = described(plan, part)
    // No style writes an object inside an object: as the caller writes it.
    const type = has(schema, 'object') ? { type: 'string' } : schema
    return field(at(part), type, must && plan.required.has(part))
  })
  if (ones.length) parts.unshift(field(name, { anyOf: ones }, false))
  // A field of any name, such as `'filter[size]'`.
  if (plan.extra || !plan.props.size)
    parts.push(
      `[key: ${deep && /^[\w-]+$/.test(name) ? `\`${name}[\${string}]\`` : 'string'}]: unknown`,
    )
  return parts
}

/** One operation's types as the client reads them: `params`, `query`, `body`, `response`, `responses`. */
function operationTs(
  method: string,
  op: Json,
  shared: Json[],
  ctx: TsContext,
  indent: string,
): string {
  const inner = `${indent}  `
  const own = records(op.parameters).map((p) => deref(ctx.doc, p) ?? p)
  const ids = new Set(own.map((p) => `${p.in}:${p.name}`))
  // The path's parameters, unless the operation declares one with the same name and place.
  const all = [...shared.filter((p) => !ids.has(`${p.in}:${p.name}`)), ...own]
  const params = all.filter((p) => p.in === 'path')
  const query = all.filter((p) => p.in === 'query')
  // `fetch` sends no body with a GET.
  const body = method === 'get' ? undefined : deref(ctx.doc, op.requestBody)
  /** What a call sends beside the path; or, for the app's own document, what its handler gets. */
  const input = (ctx: TsContext, indent: string): string[] => [
    ...(query.length ? [`query: ${paramsTs(query, (p) => queryTs(p, indent, ctx))}`] : []),
    ...(body ? [bodyTs(op, body, indent, ctx)] : []),
  ]
  const out: string[] = []
  if (params.length > 0)
    out.push(
      `params: ${paramsTs(params, (p) => [`${key(String(p.name))}: ${toTs(p.schema, inner, ctx)}`])}`,
    )
  const sent = input({ ...ctx, sent: true }, inner)
  out.push(...sent)
  if (ctx.defaults && input(ctx, inner).join() !== sent.join())
    out.push(
      `validated: {\n${indent}    ${input(ctx, `${inner}  `).join(`\n${indent}    `)}\n${inner}}`,
    )
  // An answer with no body: `undefined` when it succeeds, `null` as the problem of one that fails (`ApiError`).
  const byStatus = Object.entries(record(op.responses) ?? {})
    .filter(([code]) => /^\d{3}$/.test(code))
    .map(([code, r]): [string, string] => {
      const none = code.startsWith('2') ? 'undefined' : 'null'
      return [code, answerTs(deref(ctx.doc, r), none, `${inner}  `, ctx)]
    })
  const ok = byStatus.flatMap(([code, type]) => (code.startsWith('2') ? [type] : []))
  out.push(`response: ${ok.length ? union(ok) : 'unknown'}`)
  out.push(`responses: { ${byStatus.map((r) => r.join(': ')).join('; ')} }`)
  return `{\n${out.map((f) => `${inner}${f}`).join('\n')}\n${indent}}`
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
      return [`${mark}${indent}    ${m}: ${operationTs(m, op, shared, ctx, `${indent}    `)}`]
    })
    if (ops.length > 0)
      out += `${indent}  ${JSON.stringify(path)}: {\n${ops.join('\n')}\n${indent}  }\n`
  }
  return `${out}${indent}}`
}

/**
 * The named schemas of a document (`components.schemas`), called `label['Name']`, and as `sent` those that a call has
 * otherwise than an answer: by a `readOnly` or `writeOnly` field, or in the app's own document by a default.
 */
export function namedTs(
  doc: Json,
  label: string,
  defaults: boolean,
): { ctx: TsContext; named(indent: string): string; sent: string } {
  const all = Object.entries(record(record(doc.components)?.schemas) ?? {})
  const other = new Set<string>()
  const uses = new Map<string, Set<string>>(all.map(([name]) => [name, new Set()]))
  const ctx: TsContext = {
    doc,
    named: (name, sent) =>
      uses.has(name)
        ? `${sent && other.has(name) ? 'Sent' : label}[${JSON.stringify(name)}]`
        : 'unknown',
    defaults,
    sent: false,
    open: new Set(),
  }
  for (const [name, schema] of all) {
    const used = new Set<string>()
    const plain: TsContext = {
      ...ctx,
      named: (n) => {
        used.add(n)
        return n
      },
    }
    if (toTs(schema, '', plain) !== toTs(schema, '', { ...plain, sent: true })) other.add(name)
    uses.set(name, used)
  }
  // What names one of them differs too.
  for (let size = -1; size !== other.size; ) {
    size = other.size
    for (const [name, used] of uses) if ([...used].some((n) => other.has(n))) other.add(name)
  }
  const members = (list: [string, unknown][], ctx: TsContext, indent: string): string =>
    list.map(([name, s]) => `${indent}${key(name)}: ${toTs(s, indent, ctx)}\n`).join('')
  const sent = all.filter(([name]) => other.has(name))
  return {
    ctx,
    named: (indent) => members(all, ctx, indent),
    sent: sent.length
      ? `/** Named schemas as a call sends them, where that differs. */\ninterface Sent {\n${members(sent, { ...ctx, sent: true }, '  ')}}\n\n`
      : '',
  }
}

/** `.fyrqo/types/api.d.ts`: fills `ApiPaths` for `createClient()`. */
export function apiDts(doc: Json, module = 'fyrqo/client'): string {
  const { ctx, named, sent } = namedTs(doc, 'ApiSchemas', true)
  const start = sent ? `import type { ApiSchemas } from '${module}'\n\n${sent}` : 'export {}\n\n'
  let out = `// Generated by fyrqo from the OpenAPI document. Do not edit.\n${start}declare module '${module}' {\n`
  out += `  interface ApiSchemas {\n${named('    ')}  }\n`
  // The members of `pathsTs`'s object, as the interface's.
  out += `  interface ApiPaths ${pathsTs(ctx)}\n`
  const webhooks = Object.entries(record(doc.webhooks) ?? {})
  if (webhooks.length > 0) {
    out += '  interface ApiWebhooks {\n'
    for (const [name, item] of webhooks) {
      const post = record(record(item)?.post)
      // A request body reads as a response does: its JSON media type's schema.
      out += `    ${key(name)}: ${answerTs(deref(doc, post?.requestBody), 'unknown', '    ', ctx)}\n`
    }
    out += '  }\n'
  }
  out += '}\n'
  return out
}
