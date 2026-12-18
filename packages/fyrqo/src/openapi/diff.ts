/**
 * `fyrqo api diff` (RFC 0019 §4): what changed between two OpenAPI 3.x documents, each change breaking or not for a
 * client written against the old one. Direction decides: what a client sends may grow (the server takes more) and
 * what it receives may shrink (it gets less of what it can read), never the other way.
 */
import { isRecord, record, records } from '#config/guards'
import { deref, pointer } from './types.ts'

type Json = Record<string, unknown>

/** One change: where, what, and whether a client of the old document can break on it. */
export interface ApiChange {
  breaking: boolean
  /** The operation (`GET /users/{id}`), then the part (`query page`, `request body`, `response 200`) and the field. */
  at: string
  change: string
}

/** Which way a schema's values go: sent by the client, or received by it. */
type Direction = 'request' | 'response'

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace', 'query']
/** `/users/{id}` and `/users/{userId}` are the same endpoint. */
const shape = (path: string): string => path.replace(/\{[^{}]*\}/g, '{}')

/** The changes from `before` to `after`, in document order. */
export function diffDocuments(before: Json, after: Json): ApiChange[] {
  const d = new Differ(before, after)
  const pathsA = record(before.paths) ?? {}
  const pathsB = record(after.paths) ?? {}
  const byShape = new Map(Object.keys(pathsB).map((p) => [shape(p), p]))
  const matched = new Set<string>()
  for (const [path, itemA] of Object.entries(pathsA)) {
    const pathB = byShape.get(shape(path))
    if (pathB !== undefined) matched.add(pathB)
    const a = deref(before, itemA) ?? {}
    const b = pathB === undefined ? {} : (deref(after, pathsB[pathB]) ?? {})
    for (const m of METHODS) {
      const at = `${m.toUpperCase()} ${pathB ?? path}`
      const opA = record(a[m])
      const opB = record(b[m])
      if (opA && !opB) d.add(true, at, 'removed')
      else if (opA && opB) d.operation(at, opA, opB, records(a.parameters), records(b.parameters))
      else if (opB) d.add(false, at, 'added')
    }
  }
  for (const [path, item] of Object.entries(pathsB))
    if (!matched.has(path))
      for (const m of METHODS)
        if (record(deref(after, item)?.[m])) d.add(false, `${m.toUpperCase()} ${path}`, 'added')
  return d.changes
}

/** The two documents being compared, and the changes found so far. */
class Differ {
  readonly changes: ApiChange[] = []
  /** Pairs of `$ref`s being compared: a pair met again is a cycle, already being compared. */
  private readonly open = new Set<string>()

  constructor(
    private readonly a: Json,
    private readonly b: Json,
  ) {}

  add(breaking: boolean, at: string, change: string): void {
    this.changes.push({ breaking, at, change })
  }

  /** A change that narrows (`narrower`) or widens what `dir`'s values may be: breaking one way only. */
  private range(dir: Direction, narrower: boolean, at: string, change: string): void {
    this.add(narrower === (dir === 'request'), at, change)
  }

  operation(at: string, a: Json, b: Json, sharedA: Json[], sharedB: Json[]): void {
    if (authorization(this.a, a) !== authorization(this.b, b))
      this.add(true, at, 'credential requirements changed')
    if (a.deprecated !== true && b.deprecated === true) this.add(false, at, 'deprecated')
    this.parameters(at, this.params(this.a, a, sharedA), this.params(this.b, b, sharedB))
    this.requestBody(at, deref(this.a, a.requestBody), deref(this.b, b.requestBody))
    this.responses(at, record(a.responses) ?? {}, record(b.responses) ?? {})
  }

  /** An operation's parameters with its path's, by place and name (path parameters by position: names may change). */
  private params(doc: Json, op: Json, shared: Json[]): Map<string, Json> {
    const out = new Map<string, Json>()
    let position = 0
    for (const raw of [...shared, ...records(op.parameters)]) {
      const p = deref(doc, raw)
      if (!p) continue
      out.set(p.in === 'path' ? `path #${position++}` : `${p.in} ${p.name}`, p)
    }
    return out
  }

  private parameters(at: string, a: Map<string, Json>, b: Map<string, Json>): void {
    for (const [id, p] of a) {
      const q = b.get(id)
      const where = `${at} ${p.in} ${String(q?.name ?? p.name)}`
      // The client still sends it; the server ignores it.
      if (!q) this.add(false, where, 'removed')
      else {
        if (p.required !== true && q.required === true) this.add(true, where, 'made required')
        if (p.required === true && q.required !== true) this.add(false, where, 'made optional')
        this.schema(p.schema, q.schema, 'request', where)
      }
    }
    for (const [id, q] of b)
      if (!a.has(id)) this.add(q.required === true, `${at} ${q.in} ${String(q.name)}`, 'added')
  }

  private requestBody(at: string, a: Json | undefined, b: Json | undefined): void {
    const where = `${at} request body`
    if (!a || !b) {
      if (a) this.add(false, where, 'removed (the server ignores it)')
      if (b) this.add(b.required === true, where, b.required === true ? 'added, required' : 'added')
      return
    }
    if (a.required !== true && b.required === true) this.add(true, where, 'made required')
    if (a.required === true && b.required !== true) this.add(false, where, 'made optional')
    this.content(record(a.content) ?? {}, record(b.content) ?? {}, 'request', where)
  }

  private responses(at: string, a: Json, b: Json): void {
    for (const [status, raw] of Object.entries(a)) {
      const where = `${at} response ${status}`
      if (!(status in b)) {
        this.add(true, where, 'removed')
        continue
      }
      const ra = deref(this.a, raw) ?? {}
      const rb = deref(this.b, b[status]) ?? {}
      const ca = record(ra.content) ?? {}
      const cb = record(rb.content) ?? {}
      if (Object.keys(ca).length > 0 && Object.keys(cb).length === 0)
        this.add(true, where, 'removed the body')
      else this.content(ca, cb, 'response', where)
      for (const h of Object.keys(record(ra.headers) ?? {}))
        if (!(h in (record(rb.headers) ?? {}))) this.add(true, `${where} header ${h}`, 'removed')
    }
    for (const status of Object.keys(b))
      if (!(status in a)) this.add(false, `${at} response ${status}`, 'added')
  }

  /** Bodies by media type: one the other side no longer handles breaks, a new one doesn't. */
  private content(a: Json, b: Json, dir: Direction, at: string): void {
    for (const [type, media] of Object.entries(a)) {
      if (type in b) {
        const old = record(media),
          next = record(b[type])
        this.schema(old?.schema, next?.schema, dir, `${at} (${type})`)
        if (old?.itemSchema || next?.itemSchema)
          this.schema(old?.itemSchema, next?.itemSchema, dir, `${at} (${type} item)`)
      } else this.add(true, `${at} (${type})`, 'removed')
    }
    for (const type of Object.keys(b))
      if (!(type in a) && Object.keys(a).length > 0) this.add(false, `${at} (${type})`, 'added')
  }

  /** Two schemas of the same place, compared for values going `dir`. */
  schema(rawA: unknown, rawB: unknown, dir: Direction, at: string): void {
    const pair = `${refOf(rawA)}|${refOf(rawB)}`
    if (pair !== '|' && this.open.has(pair)) return
    this.open.add(pair)
    try {
      const a = flatten(this.a, rawA)
      const b = flatten(this.b, rawB)
      this.types(a, b, dir, at)
      this.values(a, b, dir, at)
      this.bounds(a, b, dir, at)
      const fa = record(a['x-fyrqo-file']),
        fb = record(b['x-fyrqo-file'])
      if (fa || fb) {
        this.bounds(
          { maxLength: fa?.maxBytes },
          { maxLength: fb?.maxBytes },
          dir,
          `${at} file bytes`,
        )
        this.values({ enum: fa?.types }, { enum: fb?.types }, dir, `${at} file types`)
      }
      if (a.contentSchema || b.contentSchema)
        this.schema(a.contentSchema, b.contentSchema, dir, `${at} data`)
      this.object(a, b, dir, at)
      if ('items' in a || 'items' in b) this.schema(a.items, b.items, dir, `${at}[]`)
      for (const k of ['oneOf', 'anyOf'] as const) this.branches(a[k], b[k], dir, at, k)
    } finally {
      this.open.delete(pair)
    }
  }

  private types(a: Json, b: Json, dir: Direction, at: string): void {
    const ta = typesOf(a)
    const tb = typesOf(b)
    const narrower = [...ta].some((t) => !covers(tb, t))
    const wider = [...tb].some((t) => !covers(ta, t))
    const was = [...ta].join(' | ')
    const now = [...tb].join(' | ')
    if (narrower && wider) this.add(true, at, `changed the type from ${was} to ${now}`)
    else if (narrower) this.range(dir, true, at, `narrowed the type from ${was} to ${now}`)
    else if (wider) this.range(dir, false, at, `widened the type from ${was} to ${now}`)
  }

  /** `enum` and `const`: a value taken away narrows, a value added widens. */
  private values(a: Json, b: Json, dir: Direction, at: string): void {
    const va = valuesOf(a)
    const vb = valuesOf(b)
    if (!va || !vb) {
      if (va) this.range(dir, false, at, 'no longer limited to a list of values')
      if (vb) this.range(dir, true, at, `limited to ${[...vb].join(', ')}`)
      return
    }
    for (const v of va) if (!vb.has(v)) this.range(dir, true, at, `removed the value ${v}`)
    for (const v of vb) if (!va.has(v)) this.range(dir, false, at, `added the value ${v}`)
  }

  /** Lengths, sizes, `pattern` and `format`: a stricter one narrows. */
  private bounds(a: Json, b: Json, dir: Direction, at: string): void {
    for (const [k, max] of BOUNDS) {
      const x = a[k]
      const y = b[k]
      if (x === y || (typeof x !== 'number' && typeof y !== 'number')) continue
      const narrower = typeof x !== 'number' || (typeof y === 'number' && (max ? y < x : y > x))
      this.range(dir, narrower, at, `${k} ${x ?? 'none'} → ${y ?? 'none'}`)
    }
    for (const k of ['pattern', 'format']) {
      const x = a[k]
      const y = b[k]
      if (x === y) continue
      if (x === undefined || y === undefined)
        this.range(
          dir,
          x === undefined,
          at,
          `${y === undefined ? 'removed' : 'added'} the ${k} ${String(x ?? y)}`,
        )
      else this.add(true, at, `changed the ${k} from ${String(x)} to ${String(y)}`)
    }
  }

  private object(a: Json, b: Json, dir: Direction, at: string): void {
    const pa = record(a.properties) ?? {}
    const pb = record(b.properties) ?? {}
    const ra = new Set(strings(a.required))
    const rb = new Set(strings(b.required))
    const closed = b.additionalProperties === false
    for (const [k, s] of Object.entries(pa)) {
      const where = `${at}.${k}`
      if (!(k in pb)) {
        // A client still sending it is turned away only by an object that takes no other fields.
        if (dir === 'response') this.add(true, where, 'removed')
        else this.add(closed, where, closed ? 'removed, and no other field is taken' : 'removed')
        continue
      }
      if (!ra.has(k) && rb.has(k)) this.add(dir === 'request', where, 'made required')
      if (ra.has(k) && !rb.has(k)) this.add(dir === 'response', where, 'made optional')
      this.schema(s, pb[k], dir, where)
    }
    for (const k of Object.keys(pb))
      if (!(k in pa))
        this.add(
          dir === 'request' && rb.has(k),
          `${at}.${k}`,
          rb.has(k) ? 'added, required' : 'added',
        )
    const xa = a.additionalProperties
    const xb = b.additionalProperties
    if (dir === 'request' && xa !== false && closed && 'properties' in b)
      this.add(true, at, 'no longer takes other fields')
    if (isRecord(xa) && isRecord(xb)) this.schema(xa, xb, dir, `${at}[*]`)
  }

  /** `oneOf`/`anyOf` branches by position: one taken away narrows, one added widens. */
  private branches(x: unknown, y: unknown, dir: Direction, at: string, k: string): void {
    const a = Array.isArray(x) ? x : []
    const b = Array.isArray(y) ? y : []
    for (let i = 0; i < Math.min(a.length, b.length); i++)
      this.schema(a[i], b[i], dir, `${at} (${k} ${i + 1})`)
    if (a.length > b.length)
      this.range(dir, true, at, `${k}: removed ${a.length - b.length} branch(es)`)
    if (b.length > a.length)
      this.range(dir, false, at, `${k}: added ${b.length - a.length} branch(es)`)
  }
}

/** Numeric keywords, and whether each is a maximum (a lower one narrows) or a minimum (a higher one does). */
const BOUNDS: [string, boolean][] = [
  ['maxLength', true],
  ['maximum', true],
  ['exclusiveMaximum', true],
  ['maxItems', true],
  ['maxProperties', true],
  ['minLength', false],
  ['minimum', false],
  ['exclusiveMinimum', false],
  ['minItems', false],
  ['minProperties', false],
]

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
const refOf = (s: unknown): string => {
  const r = record(s)?.$ref
  return typeof r === 'string' ? r : ''
}

/** A schema with its `$ref`s followed and its `allOf` merged into one object. */
function flatten(doc: Json, raw: unknown, depth = 0): Json {
  let s = record(raw) ?? {}
  for (let hops = 0; typeof s.$ref === 'string' && hops < 32; hops++)
    s = record(pointer(doc, s.$ref)) ?? {}
  if (!Array.isArray(s.allOf) || depth > 8) return s
  const { allOf, ...own } = s
  const merged: Json = { ...own }
  const properties: Json = { ...record(own.properties) }
  const required = new Set(strings(own.required))
  for (const part of allOf) {
    const p = flatten(doc, part, depth + 1)
    Object.assign(properties, record(p.properties))
    for (const r of strings(p.required)) required.add(r)
    for (const [k, v] of Object.entries(p)) if (!(k in merged)) merged[k] = v
  }
  if (Object.keys(properties).length > 0) merged.properties = properties
  if (required.size > 0) merged.required = [...required]
  return merged
}

/** The JSON types a schema allows; `any` when it says none. */
function typesOf(s: Json): Set<string> {
  const types = new Set(typeof s.type === 'string' ? [s.type] : strings(s.type))
  if (types.size === 0) {
    if ('properties' in s || 'additionalProperties' in s) types.add('object')
    else if ('items' in s) types.add('array')
    else if (Array.isArray(s.enum)) for (const v of s.enum) types.add(jsonType(v))
    else if ('const' in s) types.add(jsonType(s.const))
    else types.add('any')
  }
  if (s.nullable === true) types.add('null')
  return types
}

const jsonType = (v: unknown): string =>
  v === null
    ? 'null'
    : Array.isArray(v)
      ? 'array'
      : Number.isInteger(v)
        ? 'integer'
        : typeof v === 'object'
          ? 'object'
          : typeof v

/** Whether a value of type `t` is allowed by `types` (an integer is a number). */
const covers = (types: Set<string>, t: string): boolean =>
  types.has('any') || types.has(t) || (t === 'integer' && types.has('number'))

/** The values `enum` or `const` allows, as JSON text; `undefined` when it doesn't limit them. */
function valuesOf(s: Json): Set<string> | undefined {
  if ('const' in s) return new Set([JSON.stringify(s.const)])
  return Array.isArray(s.enum) ? new Set(s.enum.map((v) => JSON.stringify(v))) : undefined
}

/** The text `fyrqo api diff` prints: one line per change, then the counts. */
export function formatChanges(changes: ApiChange[]): string {
  const lines = changes.map(
    (c) => `${c.breaking ? 'breaking    ' : 'non-breaking'}  ${c.at}: ${c.change}`,
  )
  const breaking = changes.filter((c) => c.breaking).length
  lines.push(
    changes.length === 0
      ? 'No changes.'
      : `${breaking} breaking, ${changes.length - breaking} non-breaking`,
  )
  return lines.join('\n')
}

/** Order of alternatives and scopes is immaterial. A new credential location changes the wire contract. */
function authorization(doc: Json, op: Json): string {
  const schemes = record(record(doc.components)?.securitySchemes)
  const alternatives = records(op.security ?? doc.security).map((group) =>
    JSON.stringify(
      Object.keys(group)
        .sort()
        .map((name) => {
          const s = deref(doc, schemes?.[name])
          const scopes = group[name]
          return [
            name,
            Array.isArray(scopes) ? scopes.filter((v) => typeof v === 'string').sort() : [],
            s?.type,
            s?.scheme,
            s?.in,
            s?.name,
            s?.openIdConnectUrl,
          ]
        }),
    ),
  )
  return JSON.stringify([...new Set(alternatives)].sort())
}
