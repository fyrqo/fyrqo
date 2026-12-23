import type { HookRequestContext, RouteDef } from '#router'

/** What was said already, so that a route says each field once. */
const told = new WeakMap<RouteDef, Set<string>>()

/**
 * Development: says when a guard or hook reads a field of `ctx.locals` that a hook after it adds. The types cannot
 * tell, they have what all hooks of the route add. A check like `if (ctx.locals.user?.banned) throw error(403)` lets
 * everybody in when it runs before the hook that adds `user`.
 *
 * Call `next` before each guard or hook with what names it, and `end` after the last.
 */
export function watchLocals(
  route: RouteDef,
  ctx: HookRequestContext,
): { next(name: string): void; end(): void } {
  const locals = ctx.locals
  // By field, who read it while it was not there.
  const early = new Map<string, string>()
  let current = ''
  const watched = new Proxy(locals, {
    get(target, key) {
      if (typeof key === 'string' && !(key in target) && !early.has(key)) early.set(key, current)
      return Reflect.get(target, key)
    },
    set(target, key, value) {
      const reader = typeof key === 'string' && !(key in target) ? early.get(key) : undefined
      if (reader !== undefined && reader !== current) tell(route, String(key), reader, current)
      return Reflect.set(target, key, value)
    },
  })
  ctx.locals = watched
  return {
    next: (name) => {
      current = name
    },
    end: () => {
      // A hook may have put another object in its place.
      if (ctx.locals === watched) ctx.locals = locals
    },
  }
}

function tell(route: RouteDef, key: string, reader: string, adder: string): void {
  const said = told.get(route) ?? new Set()
  if (said.has(key)) return
  told.set(route, said.add(key))
  console.warn(
    `[fyrqo] ${route.id}: ${reader} read \`ctx.locals.${key}\`, and ${adder}, which adds it, runs later. So it was not there yet. A check sees what the hooks outside its folder and those before it in its list add: move the hook that adds \`${key}\` there, or the check after it.`,
  )
}
