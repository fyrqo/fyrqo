/**
 * `fyrqo api diff` (RFC 0019 §4): what changed between two OpenAPI 3.x documents, each change breaking or not for a
 * client written against the old one. Direction decides: what a client sends may grow (the server takes more) and
 * what it receives may shrink (it gets less of what it can read), never the other way.
 */
import { record, records } from '#config/guards'
import { type Direction, SchemaDiff } from './diff-schemas.ts'
import { deref } from './types.ts'

type Json = Record<string, unknown>

/** One change: where, what, and whether a client of the old document can break on it. */
export interface ApiChange {
  breaking: boolean
  /** The operation (`GET /users/{id}`), then the part (`query page`, `request body`, `response 200`) and the field. */
  at: string
  change: string
}

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace', 'query']

interface Operation {
  at: string
  op: Json
  /** The parameters of its path. */
  shared: Json[]
}

/** A document's operations by method and path. `/users/{id}` and `/users/{userId}` are the same endpoint. */
function operations(doc: Json): Map<string, Operation> {
  const out = new Map<string, Operation>()
  for (const [path, raw] of Object.entries(record(doc.paths) ?? {})) {
    const item = deref(doc, raw)
    for (const m of METHODS) {
      const op = record(item?.[m])
      const key = `${m} ${path.replace(/\{[^{}]*\}/g, '{}')}`
      const at = `${m.toUpperCase()} ${path}`
      if (op) out.set(out.has(key) ? at : key, { at, op, shared: records(item?.parameters) })
    }
  }
  return out
}

/** The changes from `before` to `after`: in the order of `before`, then what is new. */
export function diffDocuments(before: Json, after: Json): ApiChange[] {
  const d = new Differ(before, after)
  const [a, b] = [operations(before), operations(after)]
  for (const [key, old] of a) {
    const now = b.get(key)
    if (now) d.operation(old, now)
    else d.add(true, old.at, 'removed')
  }
  for (const [key, now] of b) if (!a.has(key)) d.add(false, now.at, 'added')
  return d.changes
}

/** The two documents being compared, and the changes found so far. */
class Differ {
  readonly changes: ApiChange[] = []
  private readonly schemas: SchemaDiff

  constructor(
    private readonly a: Json,
    private readonly b: Json,
  ) {
    this.schemas = new SchemaDiff(a, b, (breaking, at, change) => this.add(breaking, at, change))
  }

  add(breaking: boolean, at: string, change: string): void {
    this.changes.push({ breaking, at, change })
  }

  operation({ op: a, shared }: Operation, { at, op: b, shared: sharedB }: Operation): void {
    if (authorization(this.a, a) !== authorization(this.b, b))
      this.add(true, at, 'credential requirements changed')
    if (a.deprecated !== true && b.deprecated === true) this.add(false, at, 'deprecated')
    this.parameters(at, this.params(this.a, a, shared), this.params(this.b, b, sharedB))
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
        this.schemas.compare(p.schema, q.schema, 'request', where)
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
        this.schemas.compare(old?.schema, next?.schema, dir, `${at} (${type})`)
        if (old?.itemSchema || next?.itemSchema)
          this.schemas.compare(old?.itemSchema, next?.itemSchema, dir, `${at} (${type} item)`)
      } else this.add(true, `${at} (${type})`, 'removed')
    }
    for (const type of Object.keys(b))
      if (!(type in a) && Object.keys(a).length > 0) this.add(false, `${at} (${type})`, 'added')
  }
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
