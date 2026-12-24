/**
 * `fyrqo api diff` (RFC 0019 §4): what changed between two OpenAPI 3.x documents, each change breaking or not for a
 * client written against the old one. Direction decides: what a client sends may grow (the server takes more) and
 * what it receives may shrink (it gets less of what it can read), never the other way. A webhook and a callback are
 * received: there the two directions change places.
 */
import { record, records } from '#config/guards'
import { type Direction, SchemaDiff } from './diff-schemas.ts'
import { takes } from './fields.ts'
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

/**
 * The operations of path items by method and path: a document's `paths`, its `webhooks` or those of a callback.
 * `/users/{id}` and `/users/{userId}` are the same endpoint.
 */
function operations(doc: Json, items: unknown, prefix = ''): Map<string, Operation> {
  const out = new Map<string, Operation>()
  for (const [path, raw] of Object.entries(record(items) ?? {})) {
    const item = deref(doc, raw)
    for (const m of METHODS) {
      const op = record(item?.[m])
      const key = `${m} ${path.replace(/\{[^{}]*\}/g, '{}')}`
      const at = `${prefix}${m.toUpperCase()} ${path}`
      if (op) out.set(out.has(key) ? at : key, { at, op, shared: records(item?.parameters) })
    }
  }
  return out
}

/** The operations of an operation's callbacks. */
const callbacks = (doc: Json, op: Json, at: string): Map<string, Operation> =>
  new Map(
    Object.entries(record(op.callbacks) ?? {}).flatMap(([name, raw]) =>
      Array.from(operations(doc, deref(doc, raw), `${at} callback ${name} `), ([key, o]) => [
        `${name} ${key}`,
        o,
      ]),
    ),
  )

/** The changes from `before` to `after`: in the order of `before`, then what is new. */
export function diffDocuments(before: Json, after: Json): ApiChange[] {
  const d = new Differ(before, after)
  d.operations(operations(before, before.paths), operations(after, after.paths), 'request')
  const hooks = (doc: Json) => operations(doc, doc.webhooks, 'webhook ')
  d.operations(hooks(before), hooks(after), 'response')
  return d.changes
}

const other = (dir: Direction): Direction => (dir === 'request' ? 'response' : 'request')

/** How a parameter or a header is written: its media type, or for a list and an object the style. */
function written(doc: Json, p: Json): { how: string; one: boolean } {
  const media = Object.keys(record(p.content) ?? {})[0]
  if (media) return { how: media, one: false }
  const style = p.style ?? (p.in === 'query' || p.in === 'cookie' ? 'form' : 'simple')
  return {
    how: `${style}, explode: ${p.explode ?? style === 'form'}`,
    // One value looks the same in each style of a query.
    one:
      style !== 'matrix' &&
      style !== 'label' &&
      ['array', 'object'].every((type) => takes(p.schema, type, doc) === false),
  }
}

/** The two documents being compared, and the changes found so far. */
class Differ {
  readonly changes: ApiChange[] = []
  private readonly schemas: SchemaDiff
  /** The operations around the one being compared, by the way their requests go: a callback can lead back to them. */
  private readonly open = { request: new Set<Json>(), response: new Set<Json>() }

  constructor(
    private readonly a: Json,
    private readonly b: Json,
  ) {
    this.schemas = new SchemaDiff(a, b, (breaking, at, change) => this.add(breaking, at, change))
  }

  add(breaking: boolean, at: string, change: string): void {
    this.changes.push({ breaking, at, change })
  }

  /** `dir`: which way their requests go. */
  operations(a: Map<string, Operation>, b: Map<string, Operation>, dir: Direction): void {
    for (const [key, old] of a) {
      const now = b.get(key)
      if (now) this.operation(old, now, dir)
      else this.add(true, old.at, 'removed')
    }
    for (const [key, now] of b) if (!a.has(key)) this.add(false, now.at, 'added')
  }

  private operation(
    { op: a, shared }: Operation,
    { at, op: b, shared: sharedB }: Operation,
    dir: Direction,
  ): void {
    const open = this.open[dir]
    if (open.has(a)) return
    open.add(a)
    // The document's own requirement is that of its paths.
    const all = dir === 'request'
    if (authorization(this.a, a, all) !== authorization(this.b, b, all))
      this.add(true, at, 'credential requirements changed')
    if (a.deprecated !== true && b.deprecated === true) this.add(false, at, 'deprecated')
    this.fields(this.params(this.a, a, shared), this.params(this.b, b, sharedB), dir, at)
    this.requestBody(at, deref(this.a, a.requestBody), deref(this.b, b.requestBody), dir)
    this.responses(at, record(a.responses) ?? {}, record(b.responses) ?? {}, other(dir))
    this.operations(callbacks(this.a, a, at), callbacks(this.b, b, at), other(dir))
    open.delete(a)
  }

  /** An operation's parameters with its path's, by place and name (path parameters by position: names may change). */
  private params(doc: Json, op: Json, shared: Json[]): Map<string, Json> {
    const out = new Map<string, Json>()
    let position = 0
    for (const raw of [...shared, ...records(op.parameters)]) {
      const p = deref(doc, raw)
      if (!p) continue
      const name = p.in === 'header' ? String(p.name).toLowerCase() : p.name
      out.set(p.in === 'path' ? `path #${position++}` : `${p.in} ${name}`, p)
    }
    return out
  }

  /** The headers of an answer, by name and named as parameters are. */
  private headers(doc: Json, response: Json): Map<string, Json> {
    const all = Object.entries(record(response.headers) ?? {})
    return new Map(
      all.map(([name, h]) => [name.toLowerCase(), { ...deref(doc, h), in: 'header', name }]),
    )
  }

  /** Parameters, or the headers of an answer. */
  private fields(a: Map<string, Json>, b: Map<string, Json>, dir: Direction, at: string): void {
    const sent = dir === 'request'
    for (const [id, p] of a) {
      const q = b.get(id)
      const where = `${at} ${p.in} ${String(q?.name ?? p.name)}`
      // The client still sends it, and the server ignores it. Or the client still reads it.
      if (!q) this.add(!sent, where, 'removed')
      else {
        this.required(p, q, dir, where)
        this.value(p, q, dir, where)
      }
    }
    for (const [id, q] of b)
      if (!a.has(id))
        this.add(sent && q.required === true, `${at} ${q.in} ${String(q.name)}`, 'added')
  }

  private required(a: Json, b: Json, dir: Direction, at: string): void {
    const now = b.required === true
    if ((a.required === true) !== now)
      this.add(now === (dir === 'request'), at, now ? 'made required' : 'made optional')
  }

  /** What a parameter or a header holds, and how it is written. */
  private value(a: Json, b: Json, dir: Direction, at: string): void {
    if (a.content && b.content) this.content(a.content, b.content, dir, at)
    else {
      const [x, y] = [written(this.a, a), written(this.b, b)]
      const styled = !a.content && !b.content
      // One value looks the same in each style, but not as a media type: `a` is `"a"` in JSON.
      if (x.how !== y.how && !(styled && (x.one || y.one)))
        this.add(true, at, `changed the style from ${x.how} to ${y.how}`)
      if (styled) this.schemas.compare(a.schema, b.schema, dir, at)
    }
  }

  private requestBody(at: string, a: Json | undefined, b: Json | undefined, dir: Direction): void {
    const sent = dir === 'request'
    const where = `${at} request body`
    if (a && b) {
      this.required(a, b, dir, where)
      this.content(a.content, b.content, dir, where)
    } else if (a) this.add(!sent, where, sent ? 'removed (the server ignores it)' : 'removed')
    else if (b)
      this.add(sent && b.required === true, where, b.required ? 'added, required' : 'added')
  }

  private responses(at: string, a: Json, b: Json, dir: Direction): void {
    for (const [status, raw] of Object.entries(a)) {
      const where = `${at} response ${status}`
      if (!(status in b)) {
        this.add(true, where, 'removed')
        continue
      }
      const ra = deref(this.a, raw) ?? {}
      const rb = deref(this.b, b[status]) ?? {}
      const [ca, cb] = [record(ra.content) ?? {}, record(rb.content) ?? {}]
      if (Object.keys(ca).length > 0 && Object.keys(cb).length === 0)
        this.add(dir === 'response', where, 'removed the body')
      else this.content(ca, cb, dir, where)
      this.fields(this.headers(this.a, ra), this.headers(this.b, rb), dir, where)
    }
    for (const status of Object.keys(b))
      if (!(status in a)) this.add(false, `${at} response ${status}`, 'added')
  }

  /** Bodies by media type: one the other side no longer handles breaks, a new one doesn't. */
  private content(x: unknown, y: unknown, dir: Direction, at: string): void {
    const [a, b] = [record(x) ?? {}, record(y) ?? {}]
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

/**
 * Order of alternatives and scopes is immaterial. A new credential location changes the wire contract. `all`: the
 * document's own requirement counts where the operation has none.
 */
function authorization(doc: Json, op: Json, all: boolean): string {
  const schemes = record(record(doc.components)?.securitySchemes)
  const alternatives = records(op.security ?? (all ? doc.security : [])).map((group) =>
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
