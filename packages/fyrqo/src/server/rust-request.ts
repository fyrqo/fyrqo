import type { LoadedSession } from './session.ts'

/** What a Rust endpoint needs of a request besides its context: a read of `ctx.session` would count as a use of it. */
export interface Inner {
  /** Those set for the answer so far. */
  headers: Headers
  session: LoadedSession | undefined
}
let kept: WeakMap<object, Inner> | undefined

/** From here on it is kept for each request: the app has a Rust endpoint that asks for it (`rust-endpoint.ts`). */
export function useInner(): void {
  kept ??= new WeakMap()
}

export function keepInner(
  ctx: object,
  of: { headers: { all: Headers }; loaded: LoadedSession | undefined },
): void {
  kept?.set(ctx, { headers: of.headers.all, session: of.loaded })
}

export const innerOf = (ctx: object): Inner | undefined => kept?.get(ctx)
