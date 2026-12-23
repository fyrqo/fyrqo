/**
 * JSON Schemas on the page: a type label that links named schemas, a tree of properties with their rules, and an
 * example value (the schema's own examples first, else one made from its types).
 */
import { isRecord, record, records } from '#config/guards'
import { deref, pointerName } from '#openapi/types'
import type { Json } from './model.ts'
import { slug } from './model.ts'
import { esc, prose } from './text.ts'

const SCHEMAS = '#/components/schemas/'
/** How deep a tree goes: a schema that contains itself stops there. */
const MAX_DEPTH = 8
/** How many values an example has at most: models that name others twice, layer after layer, would fill the page. */
const MAX_VALUES = 200

/** The named schema a `$ref` points at (`#/components/schemas/User` → `User`). */
export function refName(s: unknown): string | undefined {
  const ref = record(s)?.$ref
  if (typeof ref !== 'string' || !ref.startsWith(SCHEMAS)) return undefined
  return pointerName(ref.slice(SCHEMAS.length))
}

/** The anchor of a named schema. */
export const schemaId = (name: string): string => `schema-${slug(name)}`

const types = (s: Json): string[] =>
  Array.isArray(s.type)
    ? s.type.filter((t): t is string => typeof t === 'string')
    : typeof s.type === 'string'
      ? [s.type]
      : []

/** A schema's type as HTML: `User` (linked), `string (email)`, `Item[]`, `"a" | "b"`. */
export function typeLabel(doc: Json, schema: unknown, depth = 0): string {
  const name = refName(schema)
  if (name) return `<a href="#${esc(schemaId(name))}">${esc(name)}</a>`
  const s = deref(doc, schema)
  if (!s || depth > MAX_DEPTH) return 'any'
  if ('const' in s) return esc(JSON.stringify(s.const))
  if (Array.isArray(s.enum)) {
    const shown = s.enum.slice(0, 8).map((v) => esc(JSON.stringify(v)))
    return shown.join(' | ') + (s.enum.length > 8 ? ' | …' : '')
  }
  for (const [key, sep] of [
    ['oneOf', ' | '],
    ['anyOf', ' | '],
    ['allOf', ' &amp; '],
  ] as const)
    if (Array.isArray(s[key]))
      return records(s[key])
        .map((x) => typeLabel(doc, x, depth + 1))
        .join(sep)
  const list = types(s)
  const label = (t: string): string => {
    if (t === 'array') {
      const item = typeLabel(doc, s.items, depth + 1)
      return /[|&]/.test(item) ? `(${item})[]` : `${item}[]`
    }
    if (t === 'object' && !record(s.properties) && record(s.additionalProperties))
      return `Record&lt;string, ${typeLabel(doc, s.additionalProperties, depth + 1)}&gt;`
    return esc(t)
  }
  let out = list.length ? list.map(label).join(' | ') : s.properties ? 'object' : 'any'
  if (typeof s.format === 'string') out += ` <small>(${esc(s.format)})</small>`
  if (s.nullable === true) out += ' | null'
  return out
}

/** `1 character`, `2 characters`: a count with its noun, singular for one. */
export const count = (n: unknown, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`

const RULES: [string, (v: unknown) => string][] = [
  ['minLength', (v) => `at least ${count(v, 'character')}`],
  ['maxLength', (v) => `at most ${count(v, 'character')}`],
  ['minimum', (v) => `≥ ${v}`],
  ['maximum', (v) => `≤ ${v}`],
  ['exclusiveMinimum', (v) => (typeof v === 'number' ? `> ${v}` : '')],
  ['exclusiveMaximum', (v) => (typeof v === 'number' ? `< ${v}` : '')],
  ['multipleOf', (v) => `multiple of ${v}`],
  ['minItems', (v) => `at least ${count(v, 'item')}`],
  ['maxItems', (v) => `at most ${count(v, 'item')}`],
  ['uniqueItems', (v) => (v === true ? 'unique items' : '')],
  ['minProperties', (v) => `at least ${count(v, 'property', 'properties')}`],
  ['maxProperties', (v) => `at most ${count(v, 'property', 'properties')}`],
  ['pattern', (v) => `matches ${v}`],
  ['default', (v) => `default ${JSON.stringify(v)}`],
  ['readOnly', (v) => (v === true ? 'read-only' : '')],
  ['writeOnly', (v) => (v === true ? 'write-only' : '')],
]

/** A schema's rules as text (`at least 1 character, default "x"`); empty when it has none. */
export function rules(s: Json | undefined): string[] {
  if (!s) return []
  const out = RULES.filter(([k]) => k in s)
    .map(([k, f]) => f(s[k]))
    .filter(Boolean)
  if (Array.isArray(s.examples) && s.examples.length > 0)
    out.push(`e.g. ${JSON.stringify(s.examples[0])}`)
  else if ('example' in s) out.push(`e.g. ${JSON.stringify(s.example)}`)
  return out
}

/** The object a schema describes, `allOf` parts merged, through arrays to their items. */
function objectOf(doc: Json, schema: unknown, depth: number): Json | undefined {
  if (depth > 1 && refName(schema)) return
  const s = deref(doc, schema)
  if (!s || depth > MAX_DEPTH) return undefined
  if (types(s).includes('array')) return objectOf(doc, s.items, depth + 1)
  if (!Array.isArray(s.allOf)) return s
  const properties: Json = { ...record(s.properties) }
  const required = new Set<string>()
  for (const r of Array.isArray(s.required) ? s.required : []) required.add(String(r))
  for (const part of s.allOf) {
    const o = objectOf(doc, part, depth + 1)
    Object.assign(properties, record(o?.properties))
    for (const r of Array.isArray(o?.required) ? o.required : []) required.add(String(r))
  }
  return { ...s, properties, required: [...required] }
}

/** A schema as a tree of its fields, each with its type, rules and description; `''` when it has none. */
export function tree(doc: Json, schema: unknown, depth = 0, open = true): string {
  const target = objectOf(doc, schema, depth)
  if (!target || depth > MAX_DEPTH) return ''
  const variants = records(target.oneOf ?? target.anyOf)
  const props = record(target.properties) ?? {}
  const required = new Set(Array.isArray(target.required) ? target.required.map(String) : [])
  const rows = Object.entries(props).map(([name, p]) => {
    const inner = deref(doc, p)
    const child = refName(p) ? '' : tree(doc, p, depth + 1, false)
    const r = rules(inner)
    const head = `<code class="fq-name">${esc(name)}</code> <span class="fq-type">${typeLabel(doc, p)}</span>${required.has(name) ? ' <span class="fq-req">required</span>' : ''}${inner?.deprecated === true ? ' <span class="fq-badge fq-s-deprecated">deprecated</span>' : ''}${r.length ? ` <span class="fq-rules">${esc(r.join(' · '))}</span>` : ''}${prose(inner?.description, 'fq-desc')}`
    return child
      ? `<li><details${open && depth === 0 ? ' open' : ''}><summary>${head}</summary>${child}</details></li>`
      : `<li>${head}</li>`
  })
  const extra = record(target.additionalProperties)
  if (extra)
    rows.push(
      `<li><code class="fq-name">[key: string]</code> <span class="fq-type">${typeLabel(doc, extra)}</span></li>`,
    )
  const oneOf = variants.length
    ? `<p class="fq-of">${target.oneOf ? 'One of' : 'Any of'}:</p><ol class="fq-variants">${variants
        .map(
          (v) =>
            `<li><span class="fq-type">${typeLabel(doc, v)}</span>${refName(v) ? '' : tree(doc, v, depth + 1, false)}</li>`,
        )
        .join('')}</ol>`
    : ''
  return rows.length || oneOf
    ? `${rows.length ? `<ul class="fq-tree">${rows.join('')}</ul>` : ''}${oneOf}`
    : ''
}

/** A placeholder for a string of a format. */
const FORMATS: Record<string, string> = {
  email: 'user@example.com',
  uuid: '123e4567-e89b-12d3-a456-426614174000',
  'date-time': '2026-01-01T00:00:00Z',
  date: '2026-01-01',
  time: '12:00:00Z',
  uri: 'https://example.com',
  url: 'https://example.com',
  hostname: 'example.com',
  ipv4: '192.0.2.1',
  ipv6: '2001:db8::1',
  byte: 'aGVsbG8=',
}

/** An example of a schema: its examples, default, const or first enum value, else one made from its type. */
export const sample = (doc: Json, schema: unknown): unknown =>
  made(doc, schema, { left: MAX_VALUES }, []) ?? null

/**
 * `undefined` where an example stops: at a schema inside itself (`open`: those around this one), or once it is long
 * enough. There a list stays empty and an optional field is left out, so that the example still fits its schema.
 */
function made(doc: Json, schema: unknown, room: { left: number }, open: readonly Json[]): unknown {
  const s = deref(doc, schema)
  if (!s) return null
  if (open.includes(s) || room.left-- <= 0) return undefined
  const inner = (part: unknown): unknown => made(doc, part, room, [...open, s])
  if (Array.isArray(s.examples) && s.examples.length > 0) return s.examples[0]
  if ('example' in s) return s.example
  if ('default' in s) return s.default
  if ('const' in s) return s.const
  if (Array.isArray(s.enum)) return s.enum[0] ?? null
  const variants = records(s.oneOf ?? s.anyOf)
  if (variants.length) {
    for (const variant of variants) {
      const value = inner(variant)
      if (value !== undefined) return value
    }
    return undefined
  }
  if (Array.isArray(s.allOf)) {
    const { allOf: _, ...own } = s
    const parts = [...s.allOf, own].map(inner).filter((x) => x !== undefined && x !== null)
    return parts.every(isRecord) ? Object.assign({}, ...parts) : parts[0]
  }
  const t = types(s).find((x) => x !== 'null') ?? (s.properties ? 'object' : undefined)
  switch (t) {
    case 'string':
      return FORMATS[String(s.format)] ?? 'string'
    case 'integer':
    case 'number':
      return typeof s.minimum === 'number' ? s.minimum : 0
    case 'boolean':
      return true
    case 'array': {
      const item = inner(s.items)
      return item === undefined ? [] : [item]
    }
    case 'object': {
      const out: Json = {}
      const required = Array.isArray(s.required) ? s.required : []
      for (const [k, v] of Object.entries(record(s.properties) ?? {})) {
        const value = inner(v)
        if (value !== undefined) out[k] = value
        else if (required.includes(k)) out[k] = null
      }
      return out
    }
  }
  return null
}

/** A Media Type Object's example: its `example`, its first `examples` value, else one made from its schema. */
export function mediaExample(doc: Json, media: Json): unknown {
  if ('example' in media) return media.example
  const first = Object.values(record(media.examples) ?? {})[0]
  const ex = deref(doc, first)
  if (ex && 'value' in ex) return ex.value
  return sample(doc, media.schema)
}

/** The page's Schemas section: each named schema with its anchor, fields and an example. */
export function schemasSection(doc: Json, schemas: [string, Json][]): string {
  if (schemas.length === 0) return ''
  const items = schemas
    .map(([name, s]) => {
      const id = schemaId(name)
      return `<section class="fq-schema" id="${esc(id)}" data-search="${esc(`schema ${name} ${typeof s.description === 'string' ? s.description : ''}`.toLowerCase())}">
<h3><a class="fq-perma" href="#${esc(id)}" aria-label="Link to ${esc(name)}">#</a> ${esc(name)} <span class="fq-type">${typeLabel(doc, s)}</span></h3>
${prose(s.description)}${tree(doc, s, 0, true)}<details class="fq-ex"><summary>Example</summary><pre><code>${esc(JSON.stringify(sample(doc, s), null, 2))}</code></pre></details>
</section>`
    })
    .join('')
  return `<section class="fq-part" id="schemas" aria-labelledby="schemas-h"><h2 id="schemas-h">Schemas</h2>${items}</section>`
}
