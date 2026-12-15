/**
 * Every public export has a type test (RFC 0020): each export of each entry point of `fyrqo` (its `exports` in
 * package.json, from `publicEntries`) is imported from that entry point by a file of `packages/fyrqo/test/types/`
 * and named in the subject of an `expectTypeOf(…)` there: its argument or its type argument. Type-only exports and
 * values count alike. The files are type-checked by `bun run typecheck` (never run), so an export whose type
 * changes fails CI there, and one with no test fails here.
 *
 * Read from the syntax tree, not the text: a name in a comment, a string or an object key does not count, nor
 * does one only in a matcher (`.toEqualTypeOf<Name>()`).
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import { publicEntries } from './registry-usage.ts'

const ROOT = join(import.meta.dir, '..')
const DIR = 'packages/fyrqo/test/types'
const TYPES = join(import.meta.dir, '..', 'packages', 'fyrqo', 'test', 'types')
/** The package: its manifest says what the entry points are, and its sources what they export. */
const PACKAGE = join(import.meta.dir, '..', 'packages', 'fyrqo')

interface SyntaxNode {
  type: string
  [key: string]: unknown
}

const isNode = (value: unknown): value is SyntaxNode =>
  typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'

const nameOf = (value: unknown): string | undefined =>
  isNode(value) && typeof value.name === 'string' ? value.name : undefined

/** The keys of a node that name a property, not a binding: `a` of `{ a: 1 }`, `x.a`, `{ a: T }`, `ns.A`. */
function propertyKey(node: SyntaxNode, key: string): boolean {
  if (node.computed === true) return false
  if (key === 'key')
    return ['Property', 'TSPropertySignature', 'TSMethodSignature', 'PropertyDefinition'].includes(
      node.type,
    )
  if (key === 'right') return node.type === 'TSQualifiedName'
  return key === 'property' && node.type === 'MemberExpression'
}

/** Every identifier a subtree refers to (in values and in types), apart from property keys. */
function referenced(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) referenced(item, out)
    return out
  }
  if (!isNode(value)) return out
  const name = nameOf(value)
  if (value.type === 'Identifier' && name) out.add(name)
  for (const [key, child] of Object.entries(value))
    if (!propertyKey(value, key)) referenced(child, out)
  return out
}

/** What one type-test file covers: `<entry> <export>` for each import named in an `expectTypeOf` subject. */
export function covered(file: string, source: string, entries: Set<string>): Set<string> {
  const { program } = parseSync(file, source)
  // Local name → `<entry> <export>`, for named imports from an entry point.
  const imported = new Map<string, string>()
  const subjects = new Set<string>()
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (!isNode(value)) return
    if (value.type === 'ImportDeclaration' && isNode(value.source)) {
      const from = value.source.value
      if (typeof from === 'string' && entries.has(from) && Array.isArray(value.specifiers))
        for (const s of value.specifiers) {
          const local = isNode(s) && s.type === 'ImportSpecifier' ? nameOf(s.local) : undefined
          const name = isNode(s) ? (nameOf(s.imported) ?? undefined) : undefined
          if (local && name) imported.set(local, `${from} ${name}`)
        }
    }
    if (value.type === 'CallExpression' && nameOf(value.callee) === 'expectTypeOf')
      for (const [key, child] of Object.entries(value))
        if (key !== 'callee') for (const n of referenced(child)) subjects.add(n)
    for (const child of Object.values(value)) visit(child)
  }
  visit(program)
  const out = new Set<string>()
  for (const n of subjects) {
    const id = imported.get(n)
    if (id) out.add(id)
  }
  return out
}

const { entries } = publicEntries(ROOT)
const files = readdirSync(TYPES)
  .filter((f) => /\.test-d\.tsx?$/.test(f))
  .sort()

test('every public export of fyrqo has a type test', () => {
  const names = new Set(entries.keys())
  const done = new Set<string>()
  for (const f of files)
    for (const id of covered(f, readFileSync(join(TYPES, f), 'utf8'), names)) done.add(id)
  const missing: string[] = []
  let total = 0
  for (const [spec, entry] of entries) {
    // Read here, so the test runs again when one changes (the registry follows the paths a test names).
    expect(join(ROOT, entry.file).startsWith(PACKAGE), `${spec}: ${entry.file}`).toBe(true)
    for (const e of entry.exports) {
      total++
      if (!done.has(`${spec} ${e.name}`))
        missing.push(`${spec} ${e.name}${e.type ? ' (type)' : ''}`)
    }
  }
  expect(total).toBeGreaterThan(0)
  expect(
    missing,
    `${missing.length} of ${total} public exports have no type test. Import each from its entry point in a file of ${DIR}/ and name it in an expectTypeOf(…) subject:\n  ${missing.join('\n  ')}`,
  ).toEqual([])
})

test('the type tests are type-checked by `bun run typecheck`', () => {
  const tsconfig: unknown = JSON.parse(readFileSync(join(ROOT, 'tsconfig.json'), 'utf8'))
  const list = (key: string): string[] => {
    const v = typeof tsconfig === 'object' && tsconfig !== null ? Reflect.get(tsconfig, key) : []
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  }
  const unchecked = files
    .map((f) => `${DIR}/${f}`)
    .filter(
      (f) =>
        !list('include').some((g) => new Bun.Glob(g).match(f)) ||
        list('exclude').some((g) => new Bun.Glob(g).match(f)),
    )
  expect(files.length).toBeGreaterThan(0)
  expect(unchecked, 'tsconfig.json does not include these').toEqual([])
})

test('a name counts only in the subject of expectTypeOf, imported from an entry point', () => {
  const source = `
    import { expectTypeOf } from 'bun:test'
    import { a, b as local, c, d, e } from 'fyrqo/x'
    import { f } from './elsewhere'
    import type * as ns from 'fyrqo/y'
    // expectTypeOf(e)
    expectTypeOf(a).toBeFunction()
    expectTypeOf<ReturnType<typeof local>>().toBeString()
    expectTypeOf({ c: 1 }).toEqualTypeOf<d>()
    expectTypeOf<ns.e>().toBeObject()
    expectTypeOf(f).toBeFunction()
  `
  expect([...covered('x.ts', source, new Set(['fyrqo/x']))].sort()).toEqual([
    'fyrqo/x a',
    'fyrqo/x b',
  ])
})
