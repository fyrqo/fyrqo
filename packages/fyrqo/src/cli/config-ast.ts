export interface Node {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

export const isNode = (v: unknown): v is Node =>
  typeof v === 'object' && v !== null && typeof Reflect.get(v, 'type') === 'string'
export const nameOf = (v: unknown): string | undefined =>
  isNode(v) && v.type === 'Identifier' && typeof v.name === 'string' ? v.name : undefined
export const child = (n: Node, key: string): Node | undefined => {
  const v = n[key]
  return isNode(v) ? v : undefined
}
export const children = (n: Node, key: string): Node[] => {
  const v = n[key]
  return Array.isArray(v) ? v.filter(isNode) : []
}

/** `x as T`, `x satisfies T`, `(x)`: the expression inside. */
export function unwrap(n: Node | undefined): Node | undefined {
  let e = n
  while (
    e &&
    [
      'TSAsExpression',
      'TSSatisfiesExpression',
      'TSNonNullExpression',
      'ParenthesizedExpression',
    ].includes(e.type)
  )
    e = child(e, 'expression')
  return e
}

/** The config object of the default export: `defineConfig({ … })`, `{ … }`, or a constant holding one. */
export function configObject(body: Node[], editing = false): Node | undefined {
  const top = new Map<string, Node>()
  for (const stmt of body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? child(stmt, 'declaration') : stmt
    if (decl?.type === 'VariableDeclaration')
      for (const d of children(decl, 'declarations')) {
        const name = nameOf(d.id)
        const init = child(d, 'init')
        if (name && init) top.set(name, init)
      }
  }
  const def = body.find((s) => s.type === 'ExportDefaultDeclaration')
  let e = unwrap(def ? child(def, 'declaration') : undefined)
  for (let i = 0; i < 4 && e; i++) {
    if (e.type === 'ObjectExpression') return e
    if (e.type === 'CallExpression') {
      if (editing) {
        const name = nameOf(e.callee)
        const source = body.find(
          (s) =>
            s.type === 'ImportDeclaration' &&
            children(s, 'specifiers').some((v) => nameOf(v.local) === name),
        )
        const from = source && child(source, 'source')?.value
        const original =
          source && children(source, 'specifiers').find((v) => nameOf(v.local) === name)
        const helper = original ? nameOf(original.imported) : name
        if (
          (source && from !== 'fyrqo/config' && from !== 'fyrqo/server') ||
          (helper !== 'defineConfig' && helper !== 'defineService') ||
          children(e, 'arguments').length !== 1
        )
          return undefined
      }
      e = unwrap(children(e, 'arguments')[0])
    } else if (e.type === 'Identifier') e = unwrap(top.get(nameOf(e) ?? ''))
    else return undefined
  }
  return undefined
}

/** What a top-level statement declares: imports by local name, declarations by name. */
export function topLevel(body: Node[]): Map<string, { stmt: Node; kind: 'import' | 'decl' }> {
  const out = new Map<string, { stmt: Node; kind: 'import' | 'decl' }>()
  for (const stmt of body) {
    if (stmt.type === 'ImportDeclaration') {
      if (stmt.importKind === 'type') continue
      for (const s of children(stmt, 'specifiers')) {
        if (s.importKind === 'type') continue
        const local = nameOf(s.local)
        if (local) out.set(local, { stmt: s, kind: 'import' })
      }
      continue
    }
    const decl = stmt.type === 'ExportNamedDeclaration' ? child(stmt, 'declaration') : stmt
    if (!decl) continue
    if (decl.type === 'FunctionDeclaration') {
      const name = nameOf(decl.id)
      if (name) out.set(name, { stmt: decl, kind: 'decl' })
    }
    if (decl.type === 'VariableDeclaration')
      for (const d of children(decl, 'declarations')) {
        const name = nameOf(d.id)
        if (name) out.set(name, { stmt: decl, kind: 'decl' })
      }
  }
  return out
}
