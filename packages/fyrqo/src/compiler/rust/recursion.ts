/**
 * Which functions and components of the app can come to call themselves, directly or through others, in other modules
 * too: `childrenOf()` that awaits itself, `<Tree>` that renders `<Tree>`. A Rust future that holds itself has no size,
 * so an async call of one goes through a function that boxes it.
 */
import { type AnyNode, asNode } from '../ast.ts'
import { moduleParts, usedNames } from '../module-parts.ts'
import type { EmitOptions, ModuleScan } from './module.ts'
import { exported } from './reexports.ts'

/** The names a top-level name's code uses, without its own declaration (which names it). */
const used = new WeakMap<ModuleScan, ReadonlyMap<string, ReadonlySet<string>>>()

function usesIn(scan: ModuleScan): ReadonlyMap<string, ReadonlySet<string>> {
  let uses = used.get(scan)
  if (!uses) {
    uses = new Map(
      moduleParts(scan.program).flatMap(({ kind, node, names }) => {
        if (kind !== 'declaration') return []
        const code: AnyNode | undefined =
          node.type === 'VariableDeclarator' ? asNode(node.init) : { ...node, id: undefined }
        const own = code ? usedNames(code) : new Set<string>()
        return names.map((name) => [name, own] as const)
      }),
    )
    used.set(scan, uses)
  }
  return uses
}

/** What `name` stands for in `scan`: a declaration of it, or of the module it is imported from. */
function meant(
  scan: ModuleScan,
  name: string,
  resolve: EmitOptions['resolve'],
): [ModuleScan, string] | undefined {
  if (scan.locals.has(name)) return [scan, name]
  for (const { source, node } of scan.imports) {
    const spec = (node.specifiers ?? []).find((s: AnyNode) => asNode(s.local)?.name === name)
    if (!spec || spec.type === 'ImportNamespaceSpecifier' || !/^[./]/.test(source)) continue
    const from = resolve(scan, source)
    const imported =
      spec.type === 'ImportDefaultSpecifier'
        ? 'default'
        : String(asNode(spec.imported)?.name ?? asNode(spec.imported)?.value)
    const found = from && exported(from, imported, resolve)
    return found?.module && [found.module, found.local]
  }
  return undefined
}

/** Whether running `name` of `scan` may run it again before it is done. */
export function callsItself(
  scan: ModuleScan,
  name: string,
  resolve: EmitOptions['resolve'],
): boolean {
  const seen = new Set<string>()
  const waiting: [ModuleScan, string][] = [[scan, name]]
  for (const [of, at] of waiting)
    for (const other of usesIn(of).get(at) ?? []) {
      const next = meant(of, other, resolve)
      if (!next) continue
      if (next[0] === scan && next[1] === name) return true
      const key = `${next[0].file}\0${next[1]}`
      if (seen.has(key)) continue
      seen.add(key)
      waiting.push(next)
    }
  return false
}

/** The function that boxes a call of `path`: `super::m_tree::f_tree` is `super::m_tree::boxed_f_tree`. */
export const boxedName = (path: string): string => path.replace(/\w+$/, 'boxed_$&')
