import { hasMethods } from '#config/guards'
import type { RouteDef } from '#router'
import { buildRules } from '#router/rules'
import type { RulesByPath } from '#spec'

/** Where the build's routes are going: a serverless host (no timers), a static host (no server). */
export interface RenderHost {
  /** `cloudflare`, `vercel`…: requests start the app, nothing keeps time between them. */
  serverless?: string
  /** adapter-static: files only. */
  static?: boolean
}

/**
 * Checks the routes' render options at build: `export const entries` moved into `prerender = { entries }` and
 * fails; what a host can't do is a warning naming the route, and the build goes on with the options as written.
 */
export function checkRenderOptions(
  routes: readonly RouteDef[],
  host: RenderHost,
  warn: (message: string) => void,
  paths?: readonly RulesByPath[],
): void {
  for (const route of routes) {
    for (const mod of [route.page, route.endpoint]) {
      if (mod && 'entries' in mod)
        throw new Error(
          `[fyrqo] ${route.pattern}: \`export const entries\` is gone. Write \`export const prerender = { entries: () => [...] }\`.`,
        )
    }
    const endpoint = route.endpoint
    if (endpoint && !endpoint.GET)
      for (const name of ['prerender', 'revalidate'] as const)
        if (endpoint[name] !== undefined)
          warn(
            `[fyrqo] ${route.pattern}: \`${name}\` applies to GET answers, and this endpoint has no GET.`,
          )
    for (const target of [route.page ? 'page' : '', endpoint?.GET ? 'GET' : ''].filter(Boolean)) {
      // The route's rules: `export const revalidate`, a layout's or the config's `rules`.
      const revalidate = buildRules(route, target, paths).revalidate
      if (revalidate === undefined) continue
      const every = revalidate.every
      if (every !== undefined && host.serverless)
        warn(
          `[fyrqo] ${route.pattern}: \`revalidate.every\` needs a server that keeps time, and ${host.serverless} has none. A copy is refreshed by the first request after ${every} s, and by revalidatePath() / revalidateTag().`,
        )
      if (host.static)
        warn(
          `[fyrqo] ${route.pattern}: \`revalidate\` needs a server; a static host serves the file this build writes until the next build.`,
        )
    }
  }
}

/** Whether `app.cache.store` in the config is a store object: it can't reach a built server (`options.json`). */
export function storeObjectNote(cache: unknown): string | undefined {
  const store: unknown =
    typeof cache === 'object' && cache !== null && 'store' in cache ? cache.store : undefined
  return hasMethods(store, 'get', 'set', 'delete')
    ? '[fyrqo] app.cache.store: a CacheStore object in fyrqo.config.ts is not part of the built server (its options are JSON). Pass it where the handler is made: createApp(manifest, { ...options, cache: { store } }).'
    : undefined
}
