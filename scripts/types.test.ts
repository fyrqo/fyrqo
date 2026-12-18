/**
 * Type escapes only go down (RFC 0020). Every `any`, cast or suppressed error is a place where the compiler stops
 * checking, and where a change (often an AI agent's) can be wrong without a type error. Prefer `unknown` with a
 * type guard, a generic, or a better type.
 *
 * The counts come from the syntax tree, so a `!` in a string or an `as` in a comment is not counted. Each budget
 * is the exact count: adding an escape fails, and so does removing one without lowering the number here, so a
 * gain is written down and can't be spent later. The target for every budget is 0 by 1.0.
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'

const ROOT = join(import.meta.dir, '..')

type Escape =
  | 'any'
  | 'as unknown as'
  | 'as never'
  | 'as any'
  | 'cast to a named type'
  | 'non-null assertion'
  | 'suppressed error'
  | 'trusted'

const KINDS: Escape[] = [
  'any',
  'as unknown as',
  'as never',
  'as any',
  'cast to a named type',
  'non-null assertion',
  'suppressed error',
  // A call of `trust` from `#config/guards`, or a type guard that answers `true` without looking: a cast by
  // another name, counted as one.
  'trusted',
]

/** How many of each escape a source tree has today. Only ever lower these. */
const BUDGETS: Record<string, Record<Escape, number>> = {
  // Named casts by area when this was measured (2026-12-11): compiler 280 (oxc's syntax tree types), cli 113,
  // dom 66, adapters 54, openapi 48, api-docs 44, server 40, realtime 36, serve 30, core 29, store 20.
  'packages/fyrqo/src': {
    any: 3,
    'as unknown as': 0,
    'as never': 12,
    'as any': 0,
    // 735 since `preference()` was read without casts (stores on the Rust runtime, RFC 0016). 718 since the
    // OpenAPI declarations read the document through `record`/`records` (clients from OpenAPI documents, RFC 0019);
    // 717 since `ssr` is read without one (route rules, RFC 0019); 715 since the hosts read `server.tls` and the
    // deploy options without casts (listening and TLS, RFC 0031); 671 since the API reference page reads the
    // document through type guards (RFC 0031 §7), 667 with the shared dev manifest and composed link paths.
    'cast to a named type': 662, // DOM bindings narrow signals, and preferences share one registry.
    'non-null assertion': 0,
    'suppressed error': 0,
    // Introduced 2026-12-14, replacing three always-true guards: reconcile's result, a shared resource entry,
    // and a draft standing for its value (twice). Then `setIn` and `merge` (a value rebuilt along a typed path or
    // from a partial), and `reactive` (a proxy and its object read as each other), +4. Then the store registries:
    // one lookup for all three replaced four named casts, and a provided instance, +2.
    trusted: 10,
  },
  'packages/create-fyrqo/src': {
    any: 0,
    'as unknown as': 0,
    'as never': 0,
    'as any': 0,
    'cast to a named type': 0,
    'non-null assertion': 0,
    'suppressed error': 0,
    trusted: 0,
  },
  scripts: {
    any: 0,
    'as unknown as': 0,
    'as never': 5,
    'as any': 0,
    'cast to a named type': 28,
    'non-null assertion': 0,
    'suppressed error': 0,
    trusted: 0,
  },
}

const SUPPRESSED = /@ts-(?:ignore|expect-error|nocheck)\b/

interface SyntaxNode {
  type: string
  start: number
  [key: string]: unknown
}

const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === 'object' &&
  value !== null &&
  'type' in value &&
  typeof value.type === 'string' &&
  'start' in value &&
  typeof value.start === 'number'

/** The keyword a cast names (`unknown`, `never`, `any`), `const` for `as const`, or `named` for any other type. */
function castTarget(annotation: unknown): 'unknown' | 'never' | 'any' | 'const' | 'named' {
  if (!isNode(annotation)) return 'named'
  if (annotation.type === 'TSUnknownKeyword') return 'unknown'
  if (annotation.type === 'TSNeverKeyword') return 'never'
  if (annotation.type === 'TSAnyKeyword') return 'any'
  if (annotation.type === 'TSTypeReference') {
    const name = annotation.typeName
    if (isNode(name) && name.type === 'Identifier' && name.name === 'const') return 'const'
  }
  return 'named'
}

/** A function typed as a type guard whose body is `true`, or only `return true`: it checks nothing. */
function isAlwaysTrueGuard(value: SyntaxNode): boolean {
  if (value.type !== 'ArrowFunctionExpression' && value.type !== 'FunctionDeclaration') return false
  const returns = value.returnType
  const predicate = isNode(returns) ? returns.typeAnnotation : undefined
  if (!isNode(predicate) || predicate.type !== 'TSTypePredicate') return false
  const isTrue = (v: unknown): boolean => isNode(v) && v.type === 'Literal' && v.value === true
  const body = value.body
  if (isTrue(body)) return true
  if (!isNode(body) || body.type !== 'BlockStatement' || !Array.isArray(body.body)) return false
  const [only, ...rest] = body.body
  return (
    rest.length === 0 && isNode(only) && only.type === 'ReturnStatement' && isTrue(only.argument)
  )
}

/** Every escape in one file, as `[kind, offset]`. */
function escapes(file: string, source: string): [Escape, number][] {
  const found: [Escape, number][] = []
  const { program, comments } = parseSync(file, source)
  for (const comment of comments)
    if (SUPPRESSED.test(comment.value)) found.push(['suppressed error', comment.start])

  const visit = (value: unknown, parent: SyntaxNode | null): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, parent)
      return
    }
    if (!isNode(value)) return
    if (value.type === 'TSNonNullExpression') found.push(['non-null assertion', value.start])
    const callee = value.type === 'CallExpression' ? value.callee : undefined
    if (isNode(callee) && callee.type === 'Identifier' && callee.name === 'trust')
      found.push(['trusted', value.start])
    if (isAlwaysTrueGuard(value) && !file.endsWith(join('config', 'guards.ts')))
      found.push(['trusted', value.start])
    if (value.type === 'TSAsExpression' || value.type === 'TSTypeAssertion') {
      const target = castTarget(value.typeAnnotation)
      const inner = value.expression
      const viaUnknown =
        isNode(inner) &&
        inner.type === 'TSAsExpression' &&
        castTarget(inner.typeAnnotation) === 'unknown'
      if (viaUnknown) found.push(['as unknown as', value.start])
      else if (target === 'never') found.push(['as never', value.start])
      else if (target === 'any') found.push(['as any', value.start])
      // `x as unknown` on its own widens, which is safe; it is the first half of `as unknown as T` otherwise.
      else if (target === 'named') found.push(['cast to a named type', value.start])
    }
    // `any` as a type, apart from the `any` of an `as any` cast (counted above).
    if (value.type === 'TSAnyKeyword') {
      const isCast =
        parent !== null &&
        (parent.type === 'TSAsExpression' || parent.type === 'TSTypeAssertion') &&
        parent.typeAnnotation === value
      if (!isCast) found.push(['any', value.start])
    }
    for (const key of Object.keys(value)) visit(value[key], value)
  }
  visit(program, null)
  return found
}

const lineOf = (source: string, offset: number): number =>
  source.slice(0, offset).split('\n').length

for (const [dir, budget] of Object.entries(BUDGETS)) {
  const base = join(ROOT, dir)
  const files = readdirSync(base, { recursive: true })
    .map(String)
    .filter(
      (f) =>
        /\.tsx?$/.test(f) &&
        !f.endsWith('.d.ts') &&
        !f.endsWith('.test.ts') &&
        !f.includes('node_modules'),
    )
  const found = new Map<Escape, string[]>()
  for (const f of files) {
    const source = readFileSync(join(base, f), 'utf8')
    for (const [kind, offset] of escapes(join(base, f), source)) {
      const list = found.get(kind) ?? []
      list.push(`${dir}/${f}:${lineOf(source, offset)}`)
      found.set(kind, list)
    }
  }
  for (const kind of KINDS) {
    const max = budget[kind]
    test(`type escapes in ${dir}: ${kind} is exactly ${max}`, () => {
      const at = found.get(kind) ?? []
      const hint =
        at.length > max
          ? `${at.length - max} more than the budget. Narrow with a type guard instead:\n${at.join('\n')}`
          : `${max - at.length} fewer than the budget: lower it to ${at.length} in scripts/types.test.ts`
      expect(at.length, hint).toBe(max)
    })
  }
}
