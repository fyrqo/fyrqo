import type { IslandState } from '#dom'

export type { IslandState } from '#dom'

declare global {
  interface GlobalEventHandlersEventMap {
    'fyrqo:island-state': CustomEvent<{ state: IslandState }>
  }
}

export * from '#core'
export type {
  ActionData,
  AuditEvent,
  CookieOptions,
  Cookies,
  EndpointHandler,
  EndpointId,
  ErrorProps,
  Guard,
  HeadData,
  HookLocals,
  HrefArgs,
  HrefOptions,
  LayoutId,
  LayoutProps,
  LoaderData,
  Locals,
  PageId,
  PageProps,
  Params,
  Platform,
  RequestContext,
  RouteId,
  RouteInfo,
  RouteLocals,
  RouteParams,
  SearchInput,
  SearchParams,
  Session,
  SessionData,
} from '#router'
export { href } from '#router'
