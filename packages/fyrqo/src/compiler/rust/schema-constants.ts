import { type AnyNode, asNode, asNodes, unwrapTs, walk } from '../ast.ts'
import type { Decl, EmitOptions, ModuleScan } from './module.ts'
import { exported } from './reexports.ts'

/** Constants used exclusively by the build's operation schemas need no Rust value. */
export function schemaConstants(scans: Iterable<ModuleScan>, resolve: EmitOptions['resolve']) {
  const refs = new Map<Decl, Set<Decl>>()
  const schema = new Set<Decl>()
  for (const m of scans) {
    const names = new Map<string, Decl>()
    const contracts = new Set<string>()
    for (const [name, decl] of m.locals) if (decl.kind === 'const') names.set(name, decl)
    for (const { source, node } of m.imports) {
      if (node.importKind === 'type') continue
      const target = source.startsWith('.') ? resolve(m, source) : undefined
      for (const spec of asNodes(node.specifiers)) {
        const local = asNode(spec.local)?.name
        if (typeof local !== 'string' || spec.importKind === 'type') continue
        const key = spec.type === 'ImportDefaultSpecifier' ? 'default' : asNode(spec.imported)?.name
        if (typeof key !== 'string') continue
        if (key === 'contract' && source === 'fyrqo/openapi') contracts.add(local)
        const found = target && exported(target, key, resolve)
        const decl = found?.module?.locals.get(found.local)
        if (decl?.kind === 'const') names.set(local, decl)
      }
    }
    if (!names.size) continue
    for (const d of m.locals.values()) {
      const init = asNode(d.node.init)
      const call = init && unwrapTs(init)
      const callee = asNode(call?.callee)?.name
      if (
        d.kind === 'const' &&
        ((typeof callee === 'string' && contracts.has(callee)) ||
          (m.options.search && m.exports.get('search') === d.name))
      )
        schema.add(d)
      // A route's first argument is data. Its implementation and its hooks are runtime code.
      if (d.fn && call?.type === 'CallExpression' && (callee === 'route' || callee === 'implement'))
        collect(asNodes(call.arguments)[0], names, schema)
      const used = new Set<Decl>()
      collect(asNode(d.fn ?? d.init), names, used)
      if (used.size) refs.set(d, used)
    }
  }
  // Set iteration also visits new entries, including transitive dependencies in other modules.
  for (const d of schema) for (const ref of refs.get(d) ?? []) schema.add(ref)
  const keep = new Set<Decl>()
  for (const [d, used] of refs) if (!schema.has(d)) for (const ref of used) keep.add(ref)
  for (const d of keep) {
    schema.delete(d)
    for (const ref of refs.get(d) ?? []) keep.add(ref)
  }
  return schema
}

function collect(value: AnyNode | undefined, names: Map<string, Decl>, out: Set<Decl>) {
  if (!value) return
  function reference(node: AnyNode) {
    if (node.type === 'Identifier' && typeof node.name === 'string') {
      const decl = names.get(node.name)
      if (decl) out.add(decl)
    }
  }
  reference(value)
  walk(value, (node, parent) => {
    if (node.type.startsWith('TS') && !('expression' in node)) return false
    const p = asNode(parent)
    if (
      p &&
      !p.computed &&
      ((p.type === 'MemberExpression' && p.property === node) ||
        (p.type === 'Property' && !p.shorthand && p.key === node))
    )
      return false
    reference(node)
    return undefined
  })
}
