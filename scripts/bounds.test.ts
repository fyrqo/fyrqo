/**
 * Every collection the framework keeps for the life of a page or a server has a bound (RFC 0017): a module-level
 * `Map`, `Set`, array or object that code adds to is listed in `scripts/bounds.ts` with what bounds it.
 */
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSync } from 'oxc-parser'
import * as defaults from '../packages/fyrqo/src/config/all-defaults.ts'
import { BOUNDS } from './bounds.ts'

const ROOT = join(import.meta.dir, '..')
const SRC = join(ROOT, 'packages', 'fyrqo', 'src')
/** Build-time code: the CLI and the compiler run once per build, not for the life of a page or a server. */
const BUILD_TIME = ['cli/', 'compiler/']
/** Made with these, a collection lets go of what it holds by itself. */
const WEAK = new Set(['WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry'])
const GROWABLE = new Set(['Map', 'Set', 'Array'])

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.d.ts'))
  .map((f) => f.split('\\').join('/'))
  .filter((f) => !BUILD_TIME.some((b) => f.startsWith(b)))

type Found = { id: string; file: string; name: string; source: string }

/** The kind of collection a declaration makes, or null for anything else. */
function made(init: unknown): string | null {
  if (typeof init !== 'object' || init === null || !('type' in init)) return null
  if (init.type === 'ArrayExpression') return 'Array'
  if (init.type === 'ObjectExpression') return 'Object'
  if (init.type !== 'NewExpression' || !('callee' in init)) return null
  const callee = init.callee
  if (typeof callee !== 'object' || callee === null || !('name' in callee)) return null
  return typeof callee.name === 'string' ? callee.name : null
}

/**
 * Whether code in `source` adds to `name`: `.set`, `.add`, `.push`, `.unshift`, `.splice`, or `name[k] = …`. Not
 * `name.field = …`: that is how code sets a field on a local of the same name, far more often than on a module's
 * object.
 */
function grows(source: string, name: string): boolean {
  // Every regex metacharacter escaped, not only `$`: the name goes into a pattern as text.
  const n = name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  return new RegExp(
    `\\b${n}\\.(set|add|push|unshift|splice)\\(|\\b${n}\\[[^\\]]+\\]\\s*=(?!=)`,
  ).test(source)
}

const found: Found[] = []
for (const file of files) {
  const source = readFileSync(join(SRC, file), 'utf8')
  const { program } = parseSync(file, source)
  for (const statement of program.body) {
    const decl = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (decl?.type !== 'VariableDeclaration') continue
    for (const d of decl.declarations) {
      if (d.id.type !== 'Identifier') continue
      const kind = made(d.init)
      if (kind === null || WEAK.has(kind)) continue
      if (!GROWABLE.has(kind) && kind !== 'Object') continue
      if (!grows(source, d.id.name)) continue
      found.push({ id: `${file}:${d.id.name}`, file, name: d.id.name, source })
    }
  }
  // The collections a module-level object holds as fields: `const state = { queue: [] }`, or one kept on
  // `globalThis` (`g[KEY] ??= { layers: [] }`) so two bundles share it. Code reaches them as `<anything>.<field>`.
  for (const statement of program.body) {
    const decl = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    const objects: { owner: string; init: unknown }[] = []
    if (decl?.type === 'VariableDeclaration')
      for (const d of decl.declarations)
        if (d.id.type === 'Identifier') objects.push({ owner: d.id.name, init: d.init })
    if (decl?.type === 'ExpressionStatement' && decl.expression.type === 'AssignmentExpression') {
      const { left, right } = decl.expression
      objects.push({ owner: source.slice(left.start, left.end), init: right })
    }
    for (const { owner, init } of objects) {
      if (typeof init !== 'object' || init === null || !('type' in init)) continue
      if (
        init.type !== 'ObjectExpression' ||
        !('properties' in init) ||
        !Array.isArray(init.properties)
      )
        continue
      for (const p of init.properties) {
        if (typeof p !== 'object' || p === null || !('key' in p) || !('value' in p)) continue
        const key = p.key
        if (
          typeof key !== 'object' ||
          key === null ||
          !('name' in key) ||
          typeof key.name !== 'string'
        )
          continue
        const kind = made(p.value)
        if (kind === null || WEAK.has(kind) || !GROWABLE.has(kind)) continue
        if (!new RegExp(`\\.${key.name}\\.(set|add|push|unshift|splice)\\(`).test(source)) continue
        found.push({ id: `${file}:${owner}.${key.name}`, file, name: key.name, source })
      }
    }
  }
}

// The crates: a `static` that holds a collection behind a lock or a cell is one code can add to (one without is
// built once, like a table of rules).
const COLLECTION = /\b(HashMap|HashSet|BTreeMap|BTreeSet|Vec|VecDeque|IndexMap|IndexSet|DashMap)\b/
const MUTABLE = /\b(Mutex|RwLock|RefCell|DashMap)\b/
for (const crate of readdirSync(join(ROOT, 'crates'))) {
  const src = join(ROOT, 'crates', crate, 'src')
  let rs: string[]
  try {
    rs = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.rs'))
  } catch {
    continue
  }
  for (const f of rs) {
    const file = `crates/${crate}/src/${f.split('\\').join('/')}`
    const source = readFileSync(join(ROOT, file), 'utf8')
    // Tests' own statics are not the runtime's.
    const code = source.split(/#\[cfg\(test\)\]/)[0] ?? source
    for (const m of code.matchAll(/\bstatic\s+([A-Z][A-Z0-9_]*)\s*:\s*([^=]+)=/g)) {
      const [, name = '', type = ''] = m
      if (COLLECTION.test(type) && MUTABLE.test(type))
        found.push({ id: `${file}:${name}`, file, name, source })
    }
  }
}

test('every collection kept for the life of a page or a server says what bounds it (scripts/bounds.ts)', () => {
  expect(found.length).toBeGreaterThan(5)
  expect(found.filter((f) => !(f.id in BOUNDS)).map((f) => f.id)).toEqual([])
  // And nothing is listed that is no longer there.
  expect(Object.keys(BOUNDS).filter((id) => !found.some((f) => f.id === id))).toEqual([])
})

test('a limit is a default an app can change, and it is used where the collection is', () => {
  const exported = new Set(Object.keys(defaults))
  const wrong: string[] = []
  for (const f of found) {
    const bound = BOUNDS[f.id]
    if (!bound || !('limit' in bound)) continue
    expect(bound.limit.length, f.id).toBeGreaterThan(0)
    for (const name of bound.limit) {
      if (!exported.has(name)) wrong.push(`${f.id}: ${name} is not in defaults.ts`)
      else if (!new RegExp(`\\b${name}\\b`).test(f.source))
        wrong.push(`${f.id}: ${f.file} doesn't use ${name}`)
    }
  }
  expect(wrong).toEqual([])
})

test('the check finds what it looks for', () => {
  expect(grows('const m = new Map()\nm.set(1, 2)', 'm')).toBe(true)
  expect(grows('const a = []\na.push(1)', 'a')).toBe(true)
  expect(grows('const o = {}\no[k] = 1', 'o')).toBe(true)
  expect(grows('const s = new Set([1])\ns.has(1)', 's')).toBe(false)
  expect(grows('const o = {}\nif (o[k] === 1) {}', 'o')).toBe(false)
})
