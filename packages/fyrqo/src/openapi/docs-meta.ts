/**
 * What the API reference page reads of the routes (RFC 0031 §7), as `x-fyrqo-*` fields of the OpenAPI document: each
 * operation's group, order, status, successor and whether it is hidden, from `route()` and the `docs` exports of its
 * file and layouts; and `x-fyrqo-groups`, each described group's order, description and status. Any document can
 * carry them, so the page renders other services' documents the same way.
 */
import { instant } from '#config/api'
import { isRecord } from '#config/guards'
import type { RouteDef } from '#router'
import { API_STATUSES, type ApiStatus, isApiStatus, type RouteDocs } from '#router/docs'
import { urlPattern } from '#router/match'

/** A contracts-only document has no local route id in the app's generated route table. */
export type DocumentRoute = Omit<RouteDef, 'pattern'> & { pattern: string }

/** A described group of `x-fyrqo-groups`: by its name (`Billing/Invoices`), or by its folder (`/api/billing`). */
export interface GroupDocs {
  name?: string
  path?: string
  order?: number
  description?: string
  status?: ApiStatus
  successor?: string
}

/** The fields of `route()` that say something to the page. */
interface SpecDocs {
  group?: string | undefined
  status?: ApiStatus | undefined
  successor?: string | undefined
  description?: string | undefined
  /** `true`, or since when (`route()` has checked it is a date). */
  deprecated?: boolean | Date | string | undefined
  sunset?: Date | string | undefined
}

/** A `deprecated` or `sunset` date as ISO 8601, for the page (`Deprecation` and `Sunset` are its headers). */
const iso = (value: Date | string, key: string): string =>
  new Date(instant(value, key)).toISOString()

/** `docs` as written, kept to the fields with the right types; a status that isn't one is said and left out. */
export function readDocs(
  value: unknown,
  where: string,
  warn: (message: string) => void,
): RouteDocs | undefined {
  if (!isRecord(value)) return undefined
  const out: RouteDocs = {}
  if (typeof value.group === 'string' && value.group.trim() !== '') out.group = value.group.trim()
  if (typeof value.order === 'number' && Number.isFinite(value.order)) out.order = value.order
  if (typeof value.description === 'string') out.description = value.description
  if (typeof value.hidden === 'boolean') out.hidden = value.hidden
  if (typeof value.successor === 'string') out.successor = value.successor
  if (isApiStatus(value.status)) out.status = value.status
  else if (value.status !== undefined)
    warn(
      `[fyrqo] ${where}: docs.status ${JSON.stringify(value.status)} is none of ${API_STATUSES.join(', ')}; it is left out.`,
    )
  return out
}

/** The layouts whose `docs` cover a route, outermost first, each with its file under `src/routes`. */
function layoutsOf(r: DocumentRoute): { module: unknown; id: string | undefined }[] {
  // Routes built by hand (tests, another copy of this package) may have no `layouts`.
  const modules: unknown[] = r.ruleLayouts ?? (Array.isArray(r.layouts) ? r.layouts : [])
  return modules.map((module, i) => ({ module, id: r.layoutIds?.[i] }))
}

/**
 * A layout's folder as an OpenAPI path (`api/(billing)/+layout` → `/api`), under the prefix its route is mounted
 * at (`api.base`).
 */
function layoutPath(r: DocumentRoute, id: string): string {
  const dir = id.replace(/(^|\/)\+layout$/, '')
  const own = r.id === '/' ? '/' : urlPattern(r.id)
  const mount = r.pattern.endsWith(own) ? r.pattern.slice(0, r.pattern.length - own.length) : ''
  const path = `${mount}${urlPattern(dir)}`.replace(/(.)\/$/, '$1')
  return path.replace(/\[\[?(?:\.\.\.)?([^[\]]+)\]\]?/g, '{$1}')
}

/** The last value of a field across the layers, deepest last. */
function last<K extends keyof RouteDocs>(
  layers: (RouteDocs | undefined)[],
  key: K,
): RouteDocs[K] | undefined {
  let found: RouteDocs[K] | undefined
  for (const l of layers) if (l?.[key] !== undefined) found = l[key]
  return found
}

/** Collects the documented groups of every route, and gives each operation its fields. */
export class DocsCollector {
  private readonly groups = new Map<string, GroupDocs>()
  private readonly seen = new Set<unknown>()

  constructor(private readonly warn: (message: string) => void = console.warn) {}

  /** The `x-fyrqo-*` fields of one operation, and its description from the file's `docs` when it has none. */
  operation(r: DocumentRoute, spec: SpecDocs): Record<string, unknown> {
    const deprecated = spec.deprecated !== undefined && spec.deprecated !== false
    const layers: (RouteDocs | undefined)[] = []
    for (const { module, id } of layoutsOf(r)) {
      const docs = readDocs(isRecord(module) ? module.docs : undefined, `${id ?? r.id}`, this.warn)
      // A layout's `order` and `description` are its group's, not its operations'.
      layers.push(docs)
      if (docs && id !== undefined) this.layout(r, id, module, docs)
    }
    const file = readDocs(r.endpoint?.docs, r.id, this.warn)
    layers.push(file)
    const own: RouteDocs = {}
    if (spec.group) own.group = spec.group
    if (spec.successor) own.successor = spec.successor
    if (spec.status !== undefined) {
      if (isApiStatus(spec.status)) own.status = spec.status
      else this.warn(`[fyrqo] ${r.id}: route({ status }) is none of ${API_STATUSES.join(', ')}.`)
    }
    layers.push(own)
    const out: Record<string, unknown> = {}
    if (!spec.description && file?.description) out.description = file.description
    // `deprecated` alone is the OpenAPI flag, which the page reads as the status: no `x-fyrqo-status` for it.
    const status = last(layers, 'status')
    if (status === 'deprecated' || status === 'retired' || deprecated) out.deprecated = true
    const group = last(layers, 'group')
    if (group) out['x-fyrqo-group'] = group
    if (file?.order !== undefined) out['x-fyrqo-order'] = file.order
    if (status) out['x-fyrqo-status'] = status
    if (spec.deprecated instanceof Date || typeof spec.deprecated === 'string')
      out['x-fyrqo-deprecated'] = iso(spec.deprecated, 'deprecated')
    if (spec.sunset !== undefined) out['x-fyrqo-sunset'] = iso(spec.sunset, 'sunset')
    const successor = last(layers, 'successor')
    if (successor) out['x-fyrqo-successor'] = successor
    if (last(layers, 'hidden')) out['x-fyrqo-hidden'] = true
    return out
  }

  /** A layout's `docs` describe its group: the one it names, else its folder's. */
  private layout(r: DocumentRoute, id: string, module: unknown, docs: RouteDocs): void {
    if (this.seen.has(module)) return
    this.seen.add(module)
    const { order, description, status, successor } = docs
    if (order === undefined && !description && !status && !successor) return
    const at: GroupDocs = docs.group ? { name: docs.group } : { path: layoutPath(r, id) }
    const key = at.name === undefined ? `path:${at.path}` : `name:${at.name}`
    const entry: GroupDocs = { ...this.groups.get(key), ...at }
    if (order !== undefined) entry.order = order
    if (description) entry.description = description
    if (status) entry.status = status
    if (successor) entry.successor = successor
    this.groups.set(key, entry)
  }

  /** `x-fyrqo-groups`, in the order the routes met them; none when no layout describes a group. */
  described(): GroupDocs[] {
    return [...this.groups.values()]
  }
}
