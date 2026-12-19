/** Deferred strings keep their source value in data modules. Only a read may depend on a request. */
import { asNode, asNodes, isNode, type AnyNode as Node, unwrapTs } from './ast.ts'
import { scopeNames } from './routes.ts'

type Bindings = Map<string, string>

export interface DataSource {
  /** A marked string literal, keyed as in the catalog. */
  key(node: Node): string | undefined
  imported?(from: string, name: string): string | undefined
  /** Suppress the eager string lookup for this declaration. */
  scalar(node: Node, name?: string): void
  field(node: Node, property: Node): void
  read(node: Node, key: string, shorthand: boolean): void
  fail(node: Node): never
}

function identifier(value: unknown): string | undefined {
  const n = asNode(value)
  return n?.type === 'Identifier' && typeof n.name === 'string' ? n.name : undefined
}

function declarations(body: Node[], data: DataSource, names: Bindings): void {
  for (const stmt of body) {
    if (stmt.type === 'ImportDeclaration' && data.imported && stmt.importKind !== 'type') {
      const path = asNode(stmt.source)?.value
      if (typeof path !== 'string') continue
      for (const s of asNodes(stmt.specifiers)) {
        const local = identifier(s.local)
        const imported = s.type === 'ImportDefaultSpecifier' ? 'default' : identifier(s.imported)
        if (!local || !imported || s.importKind === 'type') continue
        const key = data.imported(path, imported)
        if (key) names.set(local, key)
      }
      continue
    }
    const exported = stmt.type === 'ExportNamedDeclaration'
    const decl = exported ? asNode(stmt.declaration) : stmt
    if (decl?.type !== 'VariableDeclaration' || decl.kind !== 'const') continue
    for (const d of asNodes(decl.declarations)) {
      const name = identifier(d.id)
      const init = asNode(d.init)
      if (!name || !init) continue
      const value = unwrapTs(init)
      const key = data.key(value)
      if (key) {
        names.set(name, key)
        data.scalar(value, exported ? name : undefined)
      }
    }
  }
}

function reference(parent: Node, key: string): boolean {
  if (key === 'id' || key === 'params' || key === 'param' || key === 'label') return false
  if ((key === 'key' || key === 'property') && !parent.computed) return false
  if (
    parent.type === 'ExportSpecifier' ||
    parent.type === 'ImportSpecifier' ||
    parent.type === 'MetaProperty'
  )
    return false
  return true
}

const FUNCTION = new Set(['FunctionExpression', 'FunctionDeclaration', 'ArrowFunctionExpression'])

/** Prepare identifier edits before JSX captures nested expressions as slots. Shadowing is lexical. */
export function deferredData(body: Node[], data: DataSource): void {
  const top: Bindings = new Map()
  declarations(body, data, top)
  function visit(node: Node, names: Bindings, render: boolean, parent?: Node, field = ''): void {
    if (
      node.type === 'ImportDeclaration' ||
      node.type === 'ExportAllDeclaration' ||
      node.type === 'ObjectPattern' ||
      node.type === 'ArrayPattern'
    )
      return
    if (node.type.startsWith('TS')) {
      const inside = unwrapTs(node)
      if (inside !== node) visit(inside, names, render, parent, field)
      return
    }
    if (node.type === 'Identifier' && parent && reference(parent, field)) {
      const key = typeof node.name === 'string' && names.get(node.name)
      if (!key) return
      if (!render) data.fail(node)
      data.read(node, key, parent.type === 'Property' && parent.shorthand === true)
      return
    }
    // Literal object properties are safe accessors. No other initializer is moved or evaluated twice.
    if (node.type === 'Property' && node.kind === 'init' && !node.computed && !node.method) {
      const value = asNode(node.value)
      if (value && data.key(unwrapTs(value))) data.field(unwrapTs(value), node)
    }
    const shadowed = names.size ? scopeNames(node) : []
    const inner = shadowed.length || node.type === 'BlockStatement' ? new Map(names) : names
    for (const n of shadowed) inner.delete(n)
    if (node.type === 'BlockStatement') declarations(asNodes(node.body), data, inner)
    const fn = render || FUNCTION.has(node.type)
    for (const [k, v] of Object.entries(node)) {
      if (k === 'parent') continue
      if (isNode(v)) visit(v, inner, fn, node, k)
      else if (Array.isArray(v)) for (const c of v) if (isNode(c)) visit(c, inner, fn, node, k)
    }
  }
  for (const n of body) visit(n, top, false)
}
