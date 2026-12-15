/**
 * An OpenAPI document read into what the reference page shows: operations with their group, lifecycle and version,
 * the group tree, versions, servers, security schemes, webhooks and schemas. Any OpenAPI 3.x document works;
 * Fyrqo's own facts come as `x-fyrqo-*` fields (RFC 0031 §7), which other documents may carry too.
 */
import { record, records } from '#config/guards'
import { serverUrlOf } from '#openapi/client-types'
import { deref } from '#openapi/types'
import { type ApiStatus, isApiStatus } from '#router/docs'

export type Json = Record<string, unknown>

/** The methods of a Path Item, in the order the page lists them. */
export const METHODS = [
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'query',
  'options',
  'head',
  'trace',
]

/** Where something is in its life, with its dates (ISO 8601) and what replaces it. */
export interface Lifecycle {
  status: ApiStatus
  since?: string
  sunset?: string
  successor?: string
  /** Its own dates are in the document (`x-fyrqo-deprecated`, `x-fyrqo-sunset`): its answers carry them as headers. */
  headers?: true
}

export interface Operation {
  /** The anchor: the operation id, made safe and unique. */
  id: string
  method: string
  path: string
  op: Json
  /** The Path Item's parameters and the operation's, each followed through `$ref`. */
  params: Json[]
  /** Group names, outermost first; empty at the top. */
  group: string[]
  order: number | undefined
  /** The path version (`v2`), when the path has one. */
  version: string | undefined
  /** The same operation picked by the version header: the header's value and the path without the version. */
  byHeader: { value: string; path: string } | undefined
  life: Lifecycle
  hidden: boolean
  /** Security requirements: the operation's, else the document's. Any one of them is enough. */
  security: Json[]
}

export interface Group {
  /** The names joined with `/`; empty for the top. */
  key: string
  name: string
  depth: number
  order: number | undefined
  description: string | undefined
  life: Lifecycle | undefined
  ops: Operation[]
  children: Group[]
  hidden: boolean
}

export interface Version {
  /** The path segment (`v2`, `2026-12-01`). */
  segment: string
  /** What a version header carries (`2`). */
  value: string
}

export interface Model {
  doc: Json
  info: Json
  ops: Operation[]
  root: Group
  versions: Version[]
  /** `x-fyrqo-version`: the header that picks a version, and the version a request without it gets. */
  versionHeader: string | undefined
  defaultVersion: string | undefined
  servers: { url: string; description: string }[]
  schemes: Record<string, Json>
  webhooks: Operation[]
  schemas: [string, Json][]
}

/** How the page groups operations that name no group: by folder or by tag. */
export type GroupBy = 'folders' | 'tags' | 'paths'

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined

/** An ISO 8601 date or date-time, as written; `undefined` for anything else. */
export function isoDate(v: unknown): string | undefined {
  if (v instanceof Date && Number.isFinite(v.getTime())) return v.toISOString()
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) && Number.isFinite(Date.parse(v))
    ? v
    : undefined
}

/** The lifecycle an object states: its own status, `deprecated: true`, or the one it inherits. */
export function lifeOf(o: Json, inherited?: Lifecycle): Lifecycle {
  const own = o['x-fyrqo-status']
  const status: ApiStatus = isApiStatus(own)
    ? own
    : o.deprecated === true
      ? 'deprecated'
      : (inherited?.status ?? 'live')
  const life: Lifecycle = { status }
  const since = isoDate(o['x-fyrqo-deprecated']) ?? inherited?.since
  const sunset = isoDate(o['x-fyrqo-sunset']) ?? inherited?.sunset
  const successor = str(o['x-fyrqo-successor']) ?? inherited?.successor
  if (since) life.since = since
  if (sunset) life.sunset = sunset
  if (successor) life.successor = successor
  if (isoDate(o['x-fyrqo-deprecated']) || isoDate(o['x-fyrqo-sunset'])) life.headers = true
  return life
}

/** An anchor id from any text: letters, digits, `-` and `_`. */
export const slug = (text: string): string =>
  text.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'x'

/** Gives each id once: a second `getUser` becomes `getUser-2`. */
export function uniqueIds(): (id: string) => string {
  const used = new Map<string, number>()
  return (id) => {
    const n = (used.get(id) ?? 0) + 1
    used.set(id, n)
    return n === 1 ? id : `${id}-${n}`
  }
}

/** Splits a group name into its levels: `Billing / Invoices` → `['Billing', 'Invoices']`. */
export const groupPath = (name: string): string[] =>
  name
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean)

/** How versions show in paths: `x-fyrqo-version.path` (`/api/v{version}`), else a `v1`-style segment. */
function versionMatcher(rule: Json | undefined): (path: string) => Version | undefined {
  const template = str(rule?.path)
  if (template) {
    const parts = template.split('/').filter(Boolean)
    const at = parts.findIndex((p) => p.includes('{version}'))
    const part = parts[at] ?? '{version}'
    const [head = '', tail = ''] = part.split('{version}')
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`^${esc(head)}([A-Za-z\\d][\\w.-]*)${esc(tail)}$`)
    return (path) => {
      const segs = path.split('/').filter(Boolean)
      if (!parts.slice(0, Math.max(at, 0)).every((p, i) => segs[i] === p)) return undefined
      const seg = segs[at]
      const m = seg === undefined ? null : re.exec(seg)
      return seg && m?.[1] ? { segment: seg, value: m[1] } : undefined
    }
  }
  return (path) => {
    const seg = path.split('/').find((s) => /^v\d+(?:\.\d+)?$/.test(s))
    return seg ? { segment: seg, value: seg.slice(1) } : undefined
  }
}

/** The static segments of a path, without its version: what folder groups are made of. */
const folders = (path: string, version: string | undefined): string[] =>
  path.split('/').filter((s) => s !== '' && !s.startsWith('{') && s !== version)

/** The leading folders every path shares: they say nothing, so groups start below them. */
function sharedPrefix(lists: string[][]): string[] {
  const first = lists[0]
  if (!first) return []
  let n = lists.length === 1 ? Math.max(first.length - 1, 0) : first.length
  for (const l of lists) {
    let i = 0
    while (i < n && l[i] === first[i]) i++
    n = i
  }
  return first.slice(0, n)
}

/** Tag groups: a tag's place among its parents (OpenAPI 3.2 `parent`), outermost first. */
function tagPath(tags: Map<string, Json>, name: string): string[] {
  const out = [name]
  for (let t = tags.get(name), hops = 0; t && hops < 16; hops++) {
    const parent = str(t.parent)
    if (!parent || out.includes(parent)) break
    out.unshift(parent)
    t = tags.get(parent)
  }
  return out
}

/** Reads every operation of a Path Item map (`paths` or `webhooks`). */
function readOperations(doc: Json, items: Json, ids: (id: string) => string): Operation[] {
  const out: Operation[] = []
  for (const [path, raw] of Object.entries(items)) {
    const item = deref(doc, raw)
    if (!item) continue
    const shared = records(item.parameters)
    for (const method of METHODS) {
      const op = record(item[method])
      if (!op) continue
      const own = records(op.parameters)
      const byKey = new Map<string, Json>()
      for (const p of [...shared, ...own].map((p) => deref(doc, p))) {
        if (p) byKey.set(`${String(p.in)} ${String(p.name)}`, p)
      }
      out.push({
        id: ids(slug(str(op.operationId) ?? `${method}-${path}`)),
        method,
        path,
        op,
        params: [...byKey.values()],
        group: [],
        order: num(op['x-fyrqo-order']),
        version: undefined,
        byHeader: undefined,
        life: lifeOf(op),
        hidden: op['x-fyrqo-hidden'] === true,
        security: records(op.security ?? doc.security),
      })
    }
  }
  return out
}

/** The document read for the page. */
export function readModel(doc: Json, groupBy: GroupBy): Model {
  const ids = uniqueIds()
  const all = readOperations(doc, record(doc.paths) ?? {}, ids)
  const rule = record(doc['x-fyrqo-version'])
  const versionOf = versionMatcher(rule)
  const header = str(rule?.header)
  for (const o of all) {
    const v = versionOf(o.path)
    o.version = v?.segment
    // `x-fyrqo-version` routes `/api/greeting` with the header to `/api/v1/greeting`.
    if (v && header)
      o.byHeader = { value: v.value, path: o.path.replace(`/${v.segment}`, '') || '/' }
  }
  const root = buildGroups(
    doc,
    all.filter((o) => !o.hidden),
    groupBy,
    (path) => versionOf(path)?.segment,
  )
  // Read after the groups: a hidden group hides its operations.
  const ops = all.filter((o) => !o.hidden)
  // The versions of what the page shows: one with only hidden operations isn't offered.
  const versions = new Map<string, Version>()
  for (const o of ops) {
    const v = versionOf(o.path)
    if (v) versions.set(v.segment, v)
  }
  const sorted = [...versions.values()].sort((a, b) =>
    a.value.localeCompare(b.value, 'en', { numeric: true }),
  )
  const wanted = str(rule?.default)
  const components = record(doc.components) ?? {}
  return {
    doc,
    info: record(doc.info) ?? {},
    ops,
    root,
    versions: sorted,
    versionHeader: header,
    defaultVersion: sorted.find((v) => v.value === wanted || v.segment === wanted)?.segment,
    servers: records(doc.servers).flatMap((s) => {
      const url = serverUrlOf(s)
      return url === undefined ? [] : [{ url, description: str(s.description) ?? url }]
    }),
    schemes: Object.fromEntries(
      Object.entries(record(components.securitySchemes) ?? {}).flatMap(([k, v]) => {
        const s = deref(doc, v)
        return s ? [[k, s]] : []
      }),
    ),
    webhooks: readOperations(doc, record(doc.webhooks) ?? {}, (id) => ids(`webhook-${id}`)).filter(
      (w) => !w.hidden,
    ),
    schemas: Object.entries(record(components.schemas) ?? {}).flatMap(([k, v]) => {
      const s = record(v)
      return s ? [[k, s]] : []
    }),
  }
}

const newGroup = (key: string, name: string, depth: number): Group => ({
  key,
  name,
  depth,
  order: undefined,
  description: undefined,
  life: undefined,
  ops: [],
  children: [],
  hidden: false,
})

/** The group tree: each operation in its group, groups described by `x-fyrqo-groups` and the document's tags. */
function buildGroups(
  doc: Json,
  ops: Operation[],
  groupBy: GroupBy,
  versionOf: (path: string) => string | undefined,
): Group {
  const tags = new Map(records(doc.tags).flatMap((t) => (str(t.name) ? [[String(t.name), t]] : [])))
  const prefix = sharedPrefix(ops.map((o) => folders(o.path, o.version)))
  const folderGroup = (path: string): string[] =>
    folders(path, versionOf(path)).slice(prefix.length)
  for (const o of ops) {
    const named = str(o.op['x-fyrqo-group'])
    const tag = Array.isArray(o.op.tags) ? str(o.op.tags[0]) : undefined
    o.group = named
      ? groupPath(named)
      : groupBy === 'tags'
        ? tag
          ? tagPath(tags, tag)
          : []
        : folderGroup(o.path)
  }
  const root = newGroup('', '', 0)
  const index = new Map<string, Group>([['', root]])
  const at = (path: string[]): Group => {
    let g = root
    for (let i = 0; i < path.length; i++) {
      const key = path.slice(0, i + 1).join('/')
      let child = index.get(key)
      if (!child) {
        child = newGroup(key, path[i] ?? '', i + 1)
        index.set(key, child)
        g.children.push(child)
      }
      g = child
    }
    return g
  }
  for (const o of ops) at(o.group).ops.push(o)
  // What the document says of its groups: tag descriptions and order, then `x-fyrqo-groups`.
  if (groupBy === 'tags')
    [...tags.values()].forEach((t, i) => {
      const g = index.get(tagPath(tags, String(t.name)).join('/'))
      if (!g) return
      g.order ??= i
      g.description ??= str(t.description) ?? str(t.summary)
    })
  for (const entry of records(doc['x-fyrqo-groups'])) {
    const name = str(entry.name)
    const path = str(entry.path)
    const key = name
      ? groupPath(name).join('/')
      : path !== undefined && groupBy !== 'tags'
        ? folderGroup(path).join('/')
        : undefined
    const g = key === undefined ? undefined : index.get(key)
    if (!g) continue
    g.order = num(entry.order) ?? g.order
    g.description = str(entry.description) ?? g.description
    if (entry['x-fyrqo-status'] !== undefined || entry.status !== undefined)
      g.life = lifeOf({ ...entry, 'x-fyrqo-status': entry['x-fyrqo-status'] ?? entry.status })
    g.hidden = entry.hidden === true
  }
  inherit(root, undefined, false)
  sortGroup(root, new Map(ops.map((o, i) => [o, i])))
  return root
}

/** Operations without a status of their own take their group's; a hidden group hides what is in it. */
function inherit(g: Group, life: Lifecycle | undefined, hidden: boolean): void {
  const here = g.life ?? life
  const gone = hidden || g.hidden
  for (const o of g.ops) {
    if (here && o.op['x-fyrqo-status'] === undefined && o.op.deprecated !== true)
      o.life = lifeOf(o.op, here)
    if (gone) o.hidden = true
  }
  for (const c of g.children) inherit(c, here, gone)
  g.children = g.children.filter((c) => !c.hidden)
}

/** Ordered: those with an `order` first, lowest first; then the rest as the document has them. */
function sortGroup(g: Group, place: Map<Operation, number>): number {
  const firstOf = new Map<Group, number>()
  for (const c of g.children) firstOf.set(c, sortGroup(c, place))
  const rank = (order: number | undefined) => order ?? Number.POSITIVE_INFINITY
  g.ops.sort((a, b) => rank(a.order) - rank(b.order) || (place.get(a) ?? 0) - (place.get(b) ?? 0))
  g.children.sort(
    (a, b) => rank(a.order) - rank(b.order) || (firstOf.get(a) ?? 0) - (firstOf.get(b) ?? 0),
  )
  const firsts = [...g.ops.map((o) => place.get(o) ?? 0), ...firstOf.values()]
  return firsts.length ? Math.min(...firsts) : Number.POSITIVE_INFINITY
}
