import type { RequestContext } from '@fyrqo/router'

// Without generated declarations, casts written for `unknown` keep compiling.
export const cast = (ctx: RequestContext): string =>
  (ctx.platform as { env: { DB: string } }).env.DB

// @ts-expect-error: nothing to read without a cast or `fyrqo sync`
export const untyped = (ctx: RequestContext): unknown => ctx.platform.env
