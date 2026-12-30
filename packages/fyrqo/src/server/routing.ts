/**
 * What answers a request: a realtime channel, a built-in page, the endpoint of the version the request names
 * (`api.version`, RFC 0019 §5), or the route of its path, when this deployment serves it. The Rust runtime finds the
 * same (crates/fyrqo/src/app/routing.rs).
 */

import { versionedPath } from '#config/api'
import { CHANNEL_PREFIX } from '#config/defaults'
import { createMatcher, type Params, type RouteDef, type RouteInfo } from '#router'
import type { App, HookContext } from './app-types.ts'
import { NO_ROUTE } from './context.ts'
import { platformOf } from './context-parts.ts'
import type { I18nRuntime } from './i18n.ts'
import { channelInfo, decodedOr, routeInfo } from './route-handler.ts'

type Resolution = ReturnType<I18nRuntime['resolveLocale']>

export interface Found {
  route: RouteDef
  params: Params
  /**
   * The path of the version that answers (`/v2/users`), when the request asked for `/users` and its version header (or
   * `api.version.default`) picked it. What the config says by path holds for a request when it names either path.
   */
  versioned?: string
}

/** `isServed`: whether this deployment serves a path (`backend.routes`). */
export function routeFinder(app: App, isServed: (path: string, platform: unknown) => boolean) {
  const match = createMatcher(app.routes)
  const rule = app.options?.api?.version
  const builtins = new Map((app.options?.builtins ?? []).map((b) => [b.path, b]))

  /**
   * The realtime channel at `path`, when this deployment serves it. A malformed escape names none (as in Rust): `find`
   * throws for it.
   */
  const channel = (path: string, platform: unknown) => {
    if (!app.channels || !path.startsWith(CHANNEL_PREFIX)) return undefined
    const name = decodedOr(path.slice(CHANNEL_PREFIX.length))
    const mod = Object.hasOwn(app.channels, name) ? app.channels[name] : undefined
    return mod && isServed(CHANNEL_PREFIX + name, platform) ? { name, mod } : undefined
  }
  /** The built-in page a GET at `path` gets. */
  const builtin = (request: Request, path: string) => {
    const page = builtins.size > 0 ? builtins.get(path) : undefined
    return page && (request.method === 'GET' || request.method === 'HEAD') ? page : undefined
  }
  const versionOf = (request: Request, path: string, platform: unknown): Found | null => {
    const versioned = rule && versionedPath(rule, path, request.headers.get(rule.header))
    if (versioned === undefined) return null
    const found = match(versioned)
    return found?.route.endpoint && isServed(versioned, platform) ? { ...found, versioned } : null
  }
  /** The route of a request for `path`, served or not. A malformed escape in a param throws a `URIError`. */
  const at = (request: Request, path: string, platform: unknown): Found | null =>
    versionOf(request, path, platform) ?? match(path)
  /** What is at `path`, served or not: a page, or an endpoint alone. `undefined`: no route has it. */
  const kind = (path: string): 'page' | 'endpoint' | undefined => {
    try {
      const found = match(path)
      return found ? (found.route.page ? 'page' : 'endpoint') : undefined
    } catch {
      return 'page'
    }
  }
  /** The pattern of what is at `path`, served or not. */
  const pattern = (path: string): string | undefined => {
    try {
      return match(path)?.route.pattern
    } catch {
      return undefined
    }
  }
  /** The route that answers a request; `null` for none, a 404. Throws as `at` does. */
  const find = (
    request: Request,
    pathname: string,
    platform: unknown,
    loc: Resolution | undefined,
  ): Found | null => {
    const picked = versionOf(request, pathname, platform)
    if (picked) return picked
    const path = loc?.path ?? pathname
    const found = match(path)
    if (!found || !isServed(path, platform)) return null
    // `/es-xx/…`, a locale the app doesn't have: not the source's page under another URL.
    const elsewhere = loc?.notFound && found.route.pattern.split('/')[1] !== pathname.split('/')[1]
    return elsewhere ? null : found
  }
  const infoOf = (ctx: HookContext, loc: Resolution | undefined): RouteInfo => {
    const { request, url } = ctx
    const platform = platformOf(ctx)
    const live = channel(url.pathname, platform)
    if (live) return channelInfo(live.name)
    if (builtin(request, url.pathname)) return NO_ROUTE
    try {
      const found = find(request, url.pathname, platform, loc)
      return found ? routeInfo(found.route) : NO_ROUTE
    } catch {
      // A malformed address: a 400.
      return NO_ROUTE
    }
  }
  /**
   * `ctx.route` for `handle`, which runs before the request is routed: the route that will answer, found when the hook
   * reads it, for the URL as it is then. Routing sets the route itself.
   */
  const ahead = (ctx: HookContext, loc: Resolution | undefined): void => {
    let path: string | undefined
    let info = NO_ROUTE
    Object.defineProperty(ctx, 'route', {
      configurable: true,
      enumerable: true,
      get() {
        if (path !== ctx.url.pathname) {
          path = ctx.url.pathname
          info = infoOf(ctx, loc)
        }
        return info
      },
      set(value: RouteInfo) {
        Object.defineProperty(ctx, 'route', { value, writable: true })
      },
    })
  }
  return { channel, builtin, at, kind, pattern, find, ahead }
}
