/**
 * What a route file says to the API reference page (RFC 0031 §7): `export const docs` in a `+server.ts` or a
 * `+layout.tsx`. The OpenAPI document carries it as `x-fyrqo-*` fields, so the page reads it from any document.
 */

/** Where an operation or a group is in its life, from first release to removal. */
export const API_STATUSES = ['live', 'beta', 'experimental', 'deprecated', 'retired'] as const

/** `live` (the default), `beta`, `experimental`, `deprecated` or `retired`. */
export type ApiStatus = (typeof API_STATUSES)[number]

/** Whether `v` is one of the statuses. */
export const isApiStatus = (v: unknown): v is ApiStatus =>
  typeof v === 'string' && API_STATUSES.some((s) => s === v)

/**
 * `export const docs` in a route file (it covers that file's operations) or a layout (it covers every endpoint below
 * it, and describes its group).
 */
export interface RouteDocs {
  /**
   * The group, nested with `/` (`'Billing/Invoices'`). A deeper file's wins. Without one, the page groups by folder
   * (or by tag, as `api.docs.groups` says).
   */
  group?: string
  /**
   * Where it comes among its siblings, lowest first; without one, after those with one, in path order. In a layout,
   * the group's place; in a route file, its operations' place in their group.
   */
  order?: number
  /** In a layout, the group's description; in a route file, the description of its operations that have none. */
  description?: string
  /** Leave it off the reference page. It stays in the OpenAPI document: `api.openapi.exclude` takes it out. */
  hidden?: boolean
  /**
   * Where it is in its life, on the page. Default `live`. `route({ deprecated, sunset })` makes an operation
   * `deprecated` and sends the `Deprecation` and `Sunset` headers; this status alone sends none.
   */
  status?: ApiStatus
  /** What replaces it: an operation id (`listInvoicesV2`), `METHOD /path`, or a URL. */
  successor?: string
}
