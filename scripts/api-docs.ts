/**
 * Reads the public API from the built declarations (`packages/fyrqo/dist`, from `scripts/build-types.ts`): for an
 * entry point such as `fyrqo/store`, every export with its JSDoc and its declaration as TypeScript wrote it.
 * `scripts/gen-api-docs.ts` writes the reference at the end of the guide pages from this (RFC 0016, Docs).
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parseSync } from 'oxc-parser'

const PACKAGE = join(import.meta.dir, '..', 'packages', 'fyrqo')

/** One export of an entry point. */
export interface ApiExport {
  name: string
  /** What it is: a value an app calls or reads, or a type. */
  kind: 'function' | 'const' | 'class' | 'interface' | 'type' | 'enum' | 'namespace'
  /** Its JSDoc, without the comment marks. `''` when it has none. */
  doc: string
  /** Its declaration, as in the `.d.ts`, without `export declare`. */
  text: string
  /** The members of an interface or of an object type, in order. */
  members: ApiMember[]
  /** The declaration file it is in, relative to the package. */
  file: string
}

/** A property or method of an interface. */
export interface ApiMember {
  name: string
  optional: boolean
  /** Its type, or its signature for a method. */
  type: string
  doc: string
}

interface Node {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

const isNode = (v: unknown): v is Node =>
  typeof v === 'object' && v !== null && 'type' in v && typeof v.type === 'string'
const nodes = (v: unknown): Node[] => (Array.isArray(v) ? v.filter(isNode) : [])
const child = (n: Node, key: string): Node | undefined => {
  const v = n[key]
  return isNode(v) ? v : undefined
}
const named = (n: Node | undefined): string => {
  const name = n?.name ?? n?.value
  return typeof name === 'string' ? name : ''
}

interface PackageJson {
  exports: Record<string, string | { types?: string }>
  imports: Record<string, string | { types?: string }>
}
const pkg: PackageJson = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8'))

/** The declaration file of `fyrqo`, `fyrqo/store`, … or of an area (`#store`, `#core/jsx-runtime`). */
function entryFile(specifier: string): string {
  const area = specifier.startsWith('#')
  const map = area ? pkg.imports : pkg.exports
  const key = area
    ? specifier
    : specifier === 'fyrqo'
      ? '.'
      : `./${specifier.slice('fyrqo/'.length)}`
  const typesOf = (target: string | { types?: string } | undefined): string | undefined =>
    typeof target === 'string' ? undefined : target?.types
  let types = typesOf(map[key])
  if (!types) {
    // A file of an area: `#core/*` names where every one of them is.
    for (const [pattern, target] of Object.entries(map)) {
      const [before, after] = pattern.split('*')
      if (before === undefined || after === undefined || !key.startsWith(before)) continue
      if (!key.endsWith(after) || key.length < pattern.length) continue
      // The target has the same `*`: the part of the key it stands for goes in its place.
      types = typesOf(target)
        ?.split('*')
        .join(key.slice(before.length, key.length - after.length))
      if (types) break
    }
  }
  if (!types) throw new Error(`api-docs: ${specifier} is not an entry point with declarations`)
  return join(PACKAGE, types)
}

/** Every public entry point an app can import (`fyrqo`, `fyrqo/store`, …), without patterns and JSON files. */
export function entryPoints(): string[] {
  return Object.entries(pkg.exports)
    .filter(([key, target]) => typeof target !== 'string' && target.types && !key.includes('*'))
    .map(([key]) => (key === '.' ? 'fyrqo' : `fyrqo/${key.slice(2)}`))
}

/** Where `from` in an `export … from` of `file` leads: another area, or a file beside it. */
function resolve(file: string, from: string): string | undefined {
  if (from.startsWith('#')) return entryFile(from)
  if (!from.startsWith('.')) return undefined
  const base = join(dirname(file), from.replace(/\.(ts|tsx|js)$/, ''))
  return [`${base}.d.ts`, join(base, 'index.d.ts')].find(existsSync)
}

/** Builds the declarations of this checkout's sources: nothing read from them describes an older build then. */
export function buildDeclarations(): void {
  const built = Bun.spawnSync(['bun', join(import.meta.dir, 'build-types.ts')], {
    cwd: join(import.meta.dir, '..'),
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  if (built.exitCode !== 0) throw new Error('scripts/build-types.ts failed')
}

interface Parsed {
  text: string
  body: Node[]
  /** JSDoc comments by where they end. */
  docs: { end: number; text: string }[]
}
const parsed = new Map<string, Parsed>()

function parse(file: string): Parsed {
  const known = parsed.get(file)
  if (known) return known
  if (!existsSync(file))
    throw new Error(`api-docs: ${file} is missing: run bun scripts/build-types.ts first`)
  const text = readFileSync(file, 'utf8')
  const result = parseSync(file, text)
  const docs = result.comments
    .filter((c) => c.type === 'Block' && c.value.startsWith('*'))
    .map((c) => ({ end: c.end, text: clean(c.value) }))
  const out = { text, body: nodes(result.program.body), docs }
  parsed.set(file, out)
  return out
}

/** A JSDoc comment's text: no `*` gutter, lines joined as written. */
function clean(comment: string): string {
  return comment
    .replace(/^\*/, '')
    .split('\n')
    .map((line) => line.replace(/^\s*\* ?/, '').trimEnd())
    .join('\n')
    .trim()
}

/** The JSDoc right before `start` (only blank space between). */
function docBefore(p: Parsed, start: number): string {
  for (const d of p.docs)
    if (d.end <= start && p.text.slice(d.end, start).trim() === '') return d.text
  return ''
}

const KINDS: Record<string, ApiExport['kind']> = {
  TSDeclareFunction: 'function',
  FunctionDeclaration: 'function',
  VariableDeclaration: 'const',
  ClassDeclaration: 'class',
  TSInterfaceDeclaration: 'interface',
  TSTypeAliasDeclaration: 'type',
  TSEnumDeclaration: 'enum',
  TSModuleDeclaration: 'namespace',
}

/** The members of an interface body or an object type literal. */
function membersOf(p: Parsed, decl: Node): ApiMember[] {
  const holder =
    decl.type === 'TSInterfaceDeclaration' ? child(decl, 'body') : child(decl, 'typeAnnotation')
  const list = holder?.type === 'TSInterfaceBody' ? holder.body : holder?.members
  const out: ApiMember[] = []
  for (const m of nodes(list)) {
    const name = named(child(m, 'key'))
    if (!name) continue
    const annotation = child(child(m, 'typeAnnotation') ?? m, 'typeAnnotation')
    const type =
      m.type === 'TSPropertySignature' && annotation
        ? p.text.slice(annotation.start, annotation.end)
        : p.text
            .slice(child(m, 'key')?.end ?? m.start, m.end)
            .replace(/^\??/, '')
            .replace(/;$/, '')
    out.push({ name, optional: m.optional === true, type, doc: docBefore(p, m.start) })
  }
  return out
}

/** The exports of one declaration file, following `export … from`. Types and values share a name space here. */
function exportsOfFile(file: string, seen = new Set<string>()): Map<string, ApiExport> {
  const out = new Map<string, ApiExport>()
  if (seen.has(file)) return out
  seen.add(file)
  const p = parse(file)
  const local = new Map<string, { decl: Node; at: number }>()
  for (const stmt of p.body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? child(stmt, 'declaration') : stmt
    if (!decl || !(decl.type in KINDS)) continue
    const names =
      decl.type === 'VariableDeclaration'
        ? nodes(decl.declarations).map((d) => named(child(d, 'id')))
        : [named(child(decl, 'id'))]
    for (const name of names)
      if (name && !local.has(name)) local.set(name, { decl, at: stmt.start })
  }
  const add = (name: string, as: string): void => {
    const found = local.get(name)
    if (!found || out.has(as)) return
    const { decl, at } = found
    out.set(as, {
      name: as,
      kind: KINDS[decl.type] ?? 'const',
      doc: docBefore(p, at),
      text: p.text
        .slice(decl.start, decl.end)
        .replace(/^declare\s+/, '')
        .replace(/;$/, ''),
      members: membersOf(p, decl),
      file: file.slice(PACKAGE.length + 1),
    })
  }
  for (const stmt of p.body) {
    if (stmt.type === 'ExportAllDeclaration') {
      const from = resolve(file, named(child(stmt, 'source')))
      if (from) for (const [k, v] of exportsOfFile(from, seen)) if (!out.has(k)) out.set(k, v)
    } else if (stmt.type === 'ExportNamedDeclaration') {
      const source = child(stmt, 'source')
      const target = source ? resolve(file, named(source)) : undefined
      const there = target ? exportsOfFile(target, new Set()) : undefined
      for (const spec of nodes(stmt.specifiers)) {
        const name = named(child(spec, 'local'))
        const as = named(child(spec, 'exported'))
        if (!source) add(name, as)
        else {
          const from = there?.get(name)
          if (from && !out.has(as)) out.set(as, { ...from, name: as })
        }
      }
      const decl = child(stmt, 'declaration')
      if (decl?.type === 'VariableDeclaration')
        for (const d of nodes(decl.declarations)) add(named(child(d, 'id')), named(child(d, 'id')))
      else if (decl) add(named(child(decl, 'id')), named(child(decl, 'id')))
    }
  }
  return out
}

/** Every export of an entry point (`fyrqo/store`), by name. */
export function exportsOf(entry: string): Map<string, ApiExport> {
  return exportsOfFile(entryFile(entry))
}

if (import.meta.main) {
  let total = 0
  for (const entry of entryPoints()) {
    const all = [...exportsOf(entry).values()]
    const values = all.filter(
      (e) => e.kind === 'function' || e.kind === 'const' || e.kind === 'class',
    )
    total += values.length
    console.log(
      entry.padEnd(30),
      `${values.length} values (${values.filter((e) => e.doc).length} with JSDoc), ${all.length - values.length} types`,
    )
  }
  console.log('values in all:', total)
}
