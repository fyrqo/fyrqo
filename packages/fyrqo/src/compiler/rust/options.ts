/**
 * What the Rust build reads from a module's exported options (`rateLimit`, `idempotent`, `before`, `after`, a
 * `route()` or `implement()` handler) without compiling them: literals and names only, or a `PortableError`.
 */

import { cacheControlOf, cacheHeaderOf, type RevalidateOptions, revalidateOf } from '#router'
import { type Node, type Scope, unwrapTs } from './emit.ts'
import { PortableError } from './errors.ts'

/** A hook named in `before` or `after`: a function of the module, run in the background or not. */
export interface HookRef {
  name: string
  background: boolean
}

export function describesApi(init: Node | null | undefined, scope: Scope): boolean {
  let n = init ? unwrapTs(init) : undefined
  while (n) {
    if (n.type === 'Identifier') {
      const b = scope.get(n.name)
      return b?.kind === 'builtin' && b.name.startsWith('openapi.')
    }
    n =
      n.type === 'CallExpression'
        ? unwrapTs(n.callee)
        : n.type === 'MemberExpression'
          ? unwrapTs(n.object)
          : undefined
  }
  return false
}

/**
 * `route(spec, handler)` and `implement(contract, handler)` → the handler (the spec becomes `operations.json` at
 * build time).
 */
export function routeHandler(init: Node | null): Node | undefined {
  if (init?.type !== 'CallExpression') return undefined
  const callee = unwrapTs(init.callee)
  if (callee.type !== 'Identifier' || (callee.name !== 'route' && callee.name !== 'implement'))
    return undefined
  const fn = init.arguments[1] ? unwrapTs(init.arguments[1]) : undefined
  return fn && isFnNode(fn) ? fn : undefined
}

/** `[auth, background(audit)]` → the hooks it names; anything else is not portable. */
export function hookRefs(init: Node | null, name: string, file: string, source: string): HookRef[] {
  const fail = (at: Node | null): never => {
    throw new PortableError(
      `Name each hook in \`${name}\`: \`export const ${name} = [auth, background(audit)]\`, each a function of this module.`,
      file,
      source,
      at?.start ?? 0,
    )
  }
  if (init?.type !== 'ArrayExpression') return fail(init)
  const elements: (Node | null)[] = init.elements
  return elements.map((el) => {
    const e = el ? unwrapTs(el) : null
    const name: unknown = e?.name
    if (e?.type === 'Identifier' && typeof name === 'string') return { name, background: false }
    const callee = e?.type === 'CallExpression' ? unwrapTs(e.callee) : undefined
    const arg = e?.arguments?.[0] ? unwrapTs(e.arguments[0]) : undefined
    const hook: unknown = arg?.name
    if (
      callee?.type === 'Identifier' &&
      callee.name === 'background' &&
      arg?.type === 'Identifier' &&
      typeof hook === 'string'
    )
      return { name: hook, background: true }
    return fail(e)
  })
}

/** Whether `name` is a hook of the module, and which. */
export function hookRole(
  options: {
    before?: HookRef[]
    after?: HookRef[]
    methods?: Record<string, { before?: HookRef[]; after?: HookRef[] }>
  },
  name: string,
): 'before' | 'after' | undefined {
  const lists = [options, ...Object.values(options.methods ?? {})]
  if (lists.some((l) => l.before?.some((h) => h.name === name))) return 'before'
  if (lists.some((l) => l.after?.some((h) => h.name === name))) return 'after'
  return undefined
}

export const isFnNode = (n: Node | null | undefined): n is Node =>
  !!n && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression')

export const literalOf = (n: Node | null | undefined): unknown => {
  if (!n) return undefined
  const e = unwrapTs(n)
  if (e.type === 'Literal') return e.value
  if (e.type === 'UnaryExpression' && e.operator === '-' && e.argument.type === 'Literal')
    return -e.argument.value
  return undefined
}

/** A literal written out: a number, string or boolean, or an array or object of them; `undefined` otherwise. */
export function literalValue(n: Node | null | undefined): unknown {
  if (!n) return undefined
  const e = unwrapTs(n)
  if (e.type === 'ArrayExpression') {
    const out: unknown[] = []
    const items: (Node | null)[] = e.elements
    for (const item of items) {
      const v = literalValue(item)
      if (v === undefined) return undefined
      out.push(v)
    }
    return out
  }
  if (e.type === 'ObjectExpression') {
    const out: Record<string, unknown> = {}
    const props: Node[] = e.properties
    for (const p of props) {
      if (p.type !== 'Property' || p.computed || p.key.type !== 'Identifier') return undefined
      const v = literalValue(p.value)
      if (v === undefined) return undefined
      out[p.key.name] = v
    }
    return out
  }
  return literalOf(e)
}

/** The render options of a page or endpoint (`prerender`, `revalidate`, `cache`), from their literals. */
export function renderOptionOf(
  name: 'prerender' | 'revalidate' | 'cache',
  n: Node | null | undefined,
  file: string,
  source: string,
): { prerender?: boolean; revalidate?: RevalidateOptions; cache?: string } {
  const e = n ? unwrapTs(n) : undefined
  const fail = (example: string): never => {
    throw new PortableError(
      `Write \`${name}\` as a literal: ${example}.`,
      file,
      source,
      e?.start ?? 0,
    )
  }
  if (name === 'prerender') {
    // `{ entries }` runs at build time, in TypeScript: the Rust runtime only needs to know it's prerendered.
    if (e?.type === 'ObjectExpression') return { prerender: true }
    const v = literalOf(e)
    return typeof v === 'boolean' ? { prerender: v } : fail('`true` or `{ entries }`')
  }
  const v = literalValue(e)
  if (name === 'revalidate') {
    const revalidate = revalidateOf(v)
    return revalidate ? { revalidate } : fail('`60` or `{ after: 60, stale: 600, tags: ["news"] }`')
  }
  const cache = cacheControlOf(cacheHeaderOf(v))
  return cache === undefined
    ? fail("`'public, max-age=60'`, `false` or `{ public: true, maxAge: 60 }`")
    : { cache }
}

/** `export const rateLimit`'s object literal: numbers for `limit` and `window`, a string for `key`. */
export function rateLimitOf(n: Node | null | undefined, file: string, source: string) {
  const e = n ? unwrapTs(n) : undefined
  const fail = (): never => {
    throw new PortableError(
      'Write `rateLimit` as a literal: `{ limit: 5, window: 60, key: "ip" }`.',
      file,
      source,
      e?.start ?? 0,
    )
  }
  if (e?.type !== 'ObjectExpression') return fail()
  const out: Record<string, unknown> = {}
  const props: Node[] = e.properties
  for (const p of props) {
    if (p.type !== 'Property' || p.computed || p.key.type !== 'Identifier') return fail()
    out[p.key.name] = literalOf(p.value)
  }
  const { limit, window, key } = out
  if (typeof limit !== 'number' || typeof window !== 'number') return fail()
  if (key !== undefined && key !== 'ip' && key !== 'session' && key !== 'global') return fail()
  return { limit, window, ...(typeof key === 'string' ? { key } : {}) }
}

/** `export const idempotent`'s object literal: `{}` or `{ ttl: <seconds> }`. */
export function idempotentOf(
  n: Node | null | undefined,
  file: string,
  source: string,
): number | null {
  const e = n ? unwrapTs(n) : undefined
  const fail = (): never => {
    throw new PortableError(
      'Write `idempotent` as a literal: `{}` or `{ ttl: 3600 }`.',
      file,
      source,
      e?.start ?? 0,
    )
  }
  if (e?.type !== 'ObjectExpression') return fail()
  let ttl: number | null = null
  const props: Node[] = e.properties
  for (const p of props) {
    if (p.type !== 'Property' || p.computed || p.key.type !== 'Identifier' || p.key.name !== 'ttl')
      return fail()
    const v = literalOf(p.value)
    if (typeof v !== 'number') return fail()
    ttl = v
  }
  return ttl
}

/**
 * `route({ before, after, … }, handler)`: the method's own hooks, named like the module's. A spec that is not an
 * object literal (`implement(contract, …)`) has none: a contract holds schemas only.
 */
export function routeHooks(
  init: Node | null,
  file: string,
  source: string,
  pageAction = false,
): { before?: HookRef[]; after?: HookRef[] } {
  const spec =
    init?.type === 'CallExpression' && init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
  if (spec?.type !== 'ObjectExpression') return {}
  const out: { before?: HookRef[]; after?: HookRef[] } = {}
  const props: Node[] = spec.properties
  for (const p of props) {
    const key: unknown = p.type === 'Property' && !p.computed ? p.key?.name : undefined
    if ((key === 'before' || key === 'after') && pageAction)
      throw new PortableError(
        "A page action's own `before` and `after` are not portable: export them from the page instead.",
        file,
        source,
        p.start,
      )
    if (key === 'before' || key === 'after') out[key] = hookRefs(p.value, key, file, source)
  }
  return out
}
