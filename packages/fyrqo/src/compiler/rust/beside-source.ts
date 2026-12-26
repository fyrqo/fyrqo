/**
 * The modules of the JavaScript beside a Rust program (RFC 0046 §4): each module of the app with only the declarations
 * that the JavaScript uses. The rest is compiled, and must not run a second time there. Lines stay where they are.
 */
import { type AnyNode, asNode, asNodes } from '../ast.ts'
import { nameOf, patternNames } from '../routes.ts'
import type { EmitOptions, ModuleScan } from './module.ts'
import { exported, importOf } from './reexports.ts'
import { isStyle } from './top-level.ts'

/** The export of a module that holds its units, by their ids. */
export const UNITS = '__fyrqo_beside'
/** The export that holds its routes. */
export const ROUTES = '__fyrqo_beside_routes'

export interface Kept {
  /** The declarations that the JavaScript uses, by module. */
  names: ReadonlyMap<ModuleScan, ReadonlySet<string>>
  /** The statements at the top level that run there. */
  statements: ReadonlyMap<ModuleScan, readonly AnyNode[]>
  units: ReadonlyMap<ModuleScan, readonly { id: string; code: string; route?: true }[]>
}

const blank = (text: string): string => text.replace(/[^\n]/g, ' ')

export function besideSource(
  scan: ModuleScan,
  kept: Kept,
  resolve: EmitOptions['resolve'],
): string {
  const names = kept.names.get(scan) ?? new Set<string>()
  const statements = new Set(kept.statements.get(scan))
  const edits: { start: number; end: number; text: string }[] = []
  const slice = (n: AnyNode): string => scan.source.slice(n.start, n.end)
  const replace = (n: AnyNode, text: string): void => {
    // As many lines as before, so an error names the line in the app's file.
    const lines = slice(n).split('\n').length - text.split('\n').length
    edits.push({ start: n.start, end: n.end, text: text + '\n'.repeat(Math.max(0, lines)) })
  }
  /** Whether another module can still import `name` of `from` (this module, when there is no `from`). */
  const stays = (name: string, from: string | undefined): boolean => {
    const target = from === undefined ? scan : resolve(scan, from)
    if (!target) return true
    if (from === undefined) {
      if (scan.locals.has(name)) return names.has(name)
      const passed = importOf(scan, name)
      return passed !== undefined && stays(passed.imported, passed.source)
    }
    const found = exported(target, name, resolve)
    if (!found) return false
    return !found.module || kept.names.get(found.module)?.has(found.local) === true
  }

  for (const statement of asNodes(scan.program.body)) {
    if (statement.type === 'ImportDeclaration') {
      const from = String(asNode(statement.source)?.value)
      if (isStyle(from)) replace(statement, '')
      continue
    }
    if (statement.type === 'ExportAllDeclaration') continue
    const node = asNode(statement.declaration)
    if (statement.type === 'ExportNamedDeclaration' && !node) {
      const from = asNode(statement.source)
      const specifiers = asNodes(statement.specifiers)
      const left = specifiers.filter((s) => {
        const local = asNode(s.local)
        const name = nameOf(local) ?? String(local?.value)
        return stays(name, from && String(from.value))
      })
      if (left.length < specifiers.length)
        replace(
          statement,
          left.length
            ? `export { ${left.map(slice).join(', ')} }${from ? ` from ${slice(from)}` : ''}`
            : '',
        )
      continue
    }
    const declared = node ?? statement
    if (declared.type === 'VariableDeclaration') {
      const all = asNodes(declared.declarations)
      const left = all.filter((d) => patternNames(d.id, []).some((name) => names.has(name)))
      if (left.length === 0) replace(statement, '')
      else if (left.length < all.length)
        replace(
          statement,
          `${node ? 'export ' : ''}${String(declared.kind)} ${left.map(slice).join(', ')}`,
        )
      continue
    }
    // `export default page` names what is declared elsewhere.
    const name = nameOf(declared.id) ?? nameOf(declared)
    // Types and enums do nothing when they are loaded.
    if (declared.type.startsWith('TS') || statements.has(statement)) continue
    if (name === undefined || !names.has(name)) replace(statement, '')
  }

  let text = scan.source
  for (const { start, end, text: to } of edits.sort((a, b) => b.start - a.start))
    text = text.slice(0, start) + (to || blank(text.slice(start, end))) + text.slice(end)
  const units = kept.units.get(scan) ?? []
  const listed = (name: string, all: typeof units): string =>
    all.length === 0
      ? ''
      : `\nexport const ${name} = { ${all.map(({ id, code }) => `${JSON.stringify(id)}: ${code}`).join(', ')} }`
  const added =
    listed(
      UNITS,
      units.filter((u) => !u.route),
    ) +
    listed(
      ROUTES,
      units.filter((u) => u.route),
    )
  return added ? `${text}${added}\n` : text
}
