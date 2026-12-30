/**
 * What a module exports of others: `export { a } from './a.ts'`, `export * from './a.ts'`, and an imported name that it
 * exports again. Such a module (`src/lib/index.ts`) holds no code of its own for them: who imports `a` from it gets
 * the declaration in `./a.ts`.
 */

import type { Program } from 'oxc-parser'
import { asNode, asNodes } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { PortableError } from '../targets/errors.ts'
import type { Refusal } from '../targets/rule.ts'
import type { Node } from './emit.ts'
import type { EmitOptions, ModuleScan } from './module.ts'
import { MODULES } from './rules/modules.ts'

/** Files whose import gives what the build knows of them. */
export const BUILD_FILE = /\.(jpe?g|png|webp|avif|gif|svg|json)$/i

export interface Reexport {
  /** The name it is exported by, or none for `export * from`. */
  name?: string
  /** Its name in the module it comes from. */
  imported: string
  source: string
  /** Where the code says so. */
  start: number
}

/** What an exported name stands for: a declaration, or what a package or Fyrqo exports. */
export type Exported =
  { module: ModuleScan; local: string } | { module?: undefined; source: string; imported: string }

const same = (a: Exported, b: Exported): boolean =>
  a.module || b.module
    ? a.module === b.module && !!a.module && !!b.module && a.local === b.local
    : a.source === b.source && a.imported === b.imported

/** What `name` of `scan` stands for. `undefined`: it exports no such name, or two different ones by `export *`. */
export function exported(
  scan: ModuleScan,
  name: string,
  resolve: EmitOptions['resolve'],
  seen: ReadonlySet<ModuleScan> = new Set(),
): Exported | undefined {
  const local = scan.exports.get(name)
  if (local !== undefined) return { module: scan, local }
  // Two modules that export all of each other.
  if (seen.has(scan)) return undefined
  const inside = new Set([...seen, scan])
  const follow = ({ source, imported }: Reexport, key: string): Exported | undefined => {
    const from = resolve(scan, source)
    if (from) return exported(from, key, resolve, inside)
    return /^[./]/.test(source) || imported === '*' ? undefined : { source, imported }
  }
  const named = scan.reexports.find((r) => r.name === name)
  if (named) return follow(named, named.imported)
  if (name === 'default') return undefined
  const found = scan.reexports
    .filter((r) => r.name === undefined)
    .map((r) => follow(r, name))
    .filter((e) => e !== undefined)
  const [first] = found
  return first && found.every((e) => same(first, e)) ? first : undefined
}

/** `export { a } from './a.ts'` and `export * from './a.ts'`, read. The module it names is loaded as an import is. */
export function passedOn(scan: ModuleScan, stmt: Node): Reexport[] {
  const fail = (why: Refusal): never => {
    throw new PortableError(why, scan.file, scan.source, stmt.start)
  }
  const source: string = stmt.source.value
  const all = stmt.type === 'ExportAllDeclaration'
  // The build reads the exports of these by their names, in the file itself.
  if (scan.kind !== 'module') fail(all ? MODULES.exportAll() : MODULES.exportFrom())
  if (BUILD_FILE.test(source)) fail(MODULES.exportFile())
  if (all && stmt.exported) fail(MODULES.exportWhole(source))
  const specifiers: Node[] = all ? [] : stmt.specifiers.filter((s: Node) => s.exportKind !== 'type')
  if (!all && stmt.specifiers.length > 0 && specifiers.length === 0) return []
  scan.imports.push({ source, node: { ...stmt, specifiers: [] } })
  if (all) return [{ imported: '*', source, start: stmt.start }]
  return specifiers.map((s) => ({
    name: s.exported.name ?? s.exported.value,
    imported: s.local.name ?? s.local.value,
    source,
    start: s.start,
  }))
}

/** Where the imported name `local` comes from. */
export function importOf(
  scan: ModuleScan,
  local: string,
  /** Also one of a type alone. */
  types = false,
): { source: string; imported: string } | undefined {
  for (const { source, node } of scan.imports) {
    if ((!types && node.importKind === 'type') || BUILD_FILE.test(source)) continue
    const spec = (node.specifiers ?? []).find((s: Node) => s.local.name === local)
    if (!spec || (!types && spec.importKind === 'type') || spec.type === 'ImportNamespaceSpecifier')
      continue
    const imported =
      spec.type === 'ImportDefaultSpecifier'
        ? 'default'
        : (spec.imported.name ?? spec.imported.value)
    return { source, imported }
  }
  return undefined
}

/** The types a module declares or takes from another one: exporting one leaves nothing in the program. */
export const typesOf = (program: Program): ReadonlySet<string> =>
  new Set(
    asNodes(program.body).flatMap((s) => {
      const d = asNode(s.declaration) ?? s
      if (d.type === 'TSInterfaceDeclaration' || d.type === 'TSTypeAliasDeclaration')
        return nameOf(d.id) ?? []
      if (s.type !== 'ImportDeclaration') return []
      const types = asNodes(s.specifiers).filter(
        ({ importKind }) => s.importKind === 'type' || importKind === 'type',
      )
      return types.flatMap(({ local }) => nameOf(local) ?? [])
    }),
  )
