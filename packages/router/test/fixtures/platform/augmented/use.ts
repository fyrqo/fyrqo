import type { Conn } from '@fyrqo/realtime/server'
import type { RequestContext } from '@fyrqo/router'
import type { HookContext } from '@fyrqo/server'
import type { Platform } from 'fyrqo'

// Loaders, actions and endpoints: typed without a cast.
export const loader = (ctx: RequestContext): Promise<string | null> => ctx.platform.env.KV.get('k')
// Hooks.
export const hook = (ctx: HookContext): void => ctx.platform.ctx.waitUntil(Promise.resolve())
// Channel handlers.
export const join = (conn: Conn): Promise<string | null> => conn.platform.env.KV.get('k')
// The same interface from the public entry point.
export const env = (platform: Platform): Platform['env'] => platform.env

// @ts-expect-error: not a binding of this app
export const missing = (ctx: RequestContext): unknown => ctx.platform.env.NOPE
// @ts-expect-error: a binding's value type is checked
export const wrong = (ctx: RequestContext): Promise<number> => ctx.platform.env.KV.get('k')
