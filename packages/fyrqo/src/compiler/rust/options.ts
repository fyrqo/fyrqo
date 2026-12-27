/**
 * What the Rust build reads from a module's exported options (`rateLimit`, `idempotent`, `before`, `after`, a
 * `route()` or `implement()` handler) without compiling them: literals and names only, or a `PortableError`.
 */

import {
  cacheControlOf,
  cacheHeaderOf,
  type RevalidateOptions,
  type Rules,
  revalidateOf,
} from '#router'
import type { RateLimit } from '#router/rules'
import { parseRules } from '#router/rules'
import { PortableError } from '../targets/errors.ts'
import { channelLimit } from './channel-limits.ts'
import { type Node, type Scope, unwrapTs } from './emit.ts'
import type { ModuleKind } from './kind.ts'
import type { ModuleScan } from './module.ts'
import { MODULES } from './rules/modules.ts'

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
    throw new PortableError(MODULES.hookNames(name), file, source, at?.start ?? 0)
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

/** An exported `const` the build reads as an option of the module (`rateLimit`, `rules`, `before`…), into `options`. */
export function readOption(
  options: ModuleScan['options'],
  name: string,
  init: Node | null,
  kind: ModuleKind,
  file: string,
  source: string,
): void {
  if (name === 'prerender' || name === 'revalidate' || name === 'cache')
    Object.assign(options, renderOptionOf(name, init, file, source))
  const ssr = name === 'ssr' ? literalOf(init) : undefined
  if (typeof ssr === 'boolean') options.ssr = ssr
  // The schema itself reaches the Rust runtime through operations.json.
  if (name === 'search') options.search = true
  if (kind === 'channel') Object.assign(options, channelLimit(name, init, file, source))
  else if (name === 'rateLimit') options.rateLimit = rateLimitOf(init, file, source)
  const routed = kind !== 'job' && kind !== 'module'
  // The route's rules (RFC 0019 §7): a literal the build merges with its layouts' and methods'.
  if (name === 'rules' && routed) options.rules = rulesLiteral(init, file, source)
  // A channel's `before` runs when a connection opens; nothing answers a channel's connection to `after`.
  if ((name === 'before' || (name === 'after' && kind !== 'channel')) && routed)
    options[name] = hookRefs(init, name, file, source)
  if (name === 'idempotent') options.idempotent = idempotentOf(init, file, source)
}

/** The exports of a route file, a channel or `src/hooks.ts` that the build reads from their literals. */
const LISTS = ['before', 'after']
const OPTIONS = [
  ...LISTS,
  ...['rules', 'rateLimit', 'connections', 'idempotent', 'cache', 'revalidate', 'prerender', 'ssr'],
]

/** Stops at an option that is not a `const`: `readOption` never sees it, and the server would go without it. */
export function checkOptions(scan: ModuleScan, kind: ModuleKind): void {
  if (kind === 'module' || kind === 'job') return
  for (const name of OPTIONS) {
    const local = scan.locals.get(scan.exports.get(name) ?? '')
    // A channel's `rateLimit` or `connections` may also be a handler of that name.
    if (local?.kind === 'state' || (local?.kind === 'fn' && LISTS.includes(name)))
      throw new PortableError(MODULES.optionConst(name), scan.file, scan.source, local.node.start)
  }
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
    throw new PortableError(MODULES.optionLiteral(name, example), file, source, e?.start ?? 0)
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
    return revalidate
      ? { revalidate }
      : fail('`60` or `{ after: 60, stale: 600, tags: ["news"], query: ["page"] }`')
  }
  const cache = cacheControlOf(cacheHeaderOf(v))
  return cache === undefined
    ? fail("`'public, max-age=60'`, `false` or `{ public: true, maxAge: 60 }`")
    : { cache }
}

/** `export const rateLimit`'s object literal: numbers for `limit` and `window`, a string for `key`. */
export function rateLimitOf(n: Node | null | undefined, file: string, source: string): RateLimit {
  const e = n ? unwrapTs(n) : undefined
  const fail = (): never => {
    throw new PortableError(MODULES.rateLimit(), file, source, e?.start ?? 0)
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
  const known = key === 'ip' || key === 'session' || key === 'global' ? key : undefined
  if (key !== undefined && known === undefined) return fail()
  return { limit, window, ...(known ? { key: known } : {}) }
}

/** `export const rules` (or a method's `route({ rules })`) as a literal: the rules, checked (RFC 0019 §7). */
export function rulesLiteral(n: Node | null | undefined, file: string, source: string): Rules {
  const e = n ? unwrapTs(n) : undefined
  const fail = (why: string): never => {
    throw new PortableError(MODULES.rules(why), file, source, e?.start ?? 0)
  }
  const value = rulesValue(e)
  if (value === undefined)
    return fail('numbers, strings, booleans, `null`, arrays and objects of them')
  try {
    return parseRules(value, file)
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err))
  }
}

/** A literal as `literalValue` reads it, with `null` too (a rule turned off). */
export function rulesValue(n: Node | null | undefined): unknown {
  if (!n) return undefined
  const e = unwrapTs(n)
  if (e.type === 'Literal' && e.value === null) return null
  if (e.type !== 'ObjectExpression') return literalValue(e)
  const out: Record<string, unknown> = {}
  const props: Node[] = e.properties
  for (const p of props) {
    if (p.type !== 'Property' || p.computed) return undefined
    const key: unknown = p.key.type === 'Identifier' ? p.key.name : p.key.value
    if (typeof key !== 'string') return undefined
    const v = rulesValue(p.value)
    if (v === undefined) return undefined
    out[key] = v
  }
  return out
}

/** `export const idempotent`'s object literal: `{}` or `{ ttl: <seconds> }`. */
export function idempotentOf(
  n: Node | null | undefined,
  file: string,
  source: string,
): number | null {
  const e = n ? unwrapTs(n) : undefined
  const fail = (): never => {
    throw new PortableError(MODULES.idempotent(), file, source, e?.start ?? 0)
  }
  if (e?.type !== 'ObjectExpression') return fail()
  let ttl: number | null = null
  const props: Node[] = e.properties
  for (const p of props) {
    if (p.type !== 'Property' || p.computed || p.key.type !== 'Identifier' || p.key.name !== 'ttl')
      return fail()
    const v = literalOf(p.value)
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) return fail()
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
): { before?: HookRef[]; after?: HookRef[]; rules?: Rules } {
  const spec =
    init?.type === 'CallExpression' && init.arguments[0] ? unwrapTs(init.arguments[0]) : undefined
  if (spec?.type !== 'ObjectExpression') return {}
  const out: { before?: HookRef[]; after?: HookRef[]; rules?: Rules } = {}
  const props: Node[] = spec.properties
  for (const p of props) {
    const key: unknown =
      p.type === 'Property' && !p.computed ? (p.key.name ?? p.key.value) : undefined
    const read = Object.keys(out).find((name) => key === undefined || key === name)
    // In JavaScript the last one counts, and what this one brings is not known here.
    if (read) throw new PortableError(MODULES.optionLast(read), file, source, p.start)
    if ((key === 'before' || key === 'after') && pageAction)
      throw new PortableError(MODULES.actionHooks(), file, source, p.start)
    if (key === 'before' || key === 'after') out[key] = hookRefs(p.value, key, file, source)
    // The method's own route rules (RFC 0019 §7): read as a literal, like the module's.
    if (key === 'rules') out.rules = rulesLiteral(p.value, file, source)
  }
  return out
}
