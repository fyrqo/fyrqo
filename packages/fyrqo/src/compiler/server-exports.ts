import type { Program } from 'oxc-parser'
import { SourceEdits } from './edits.ts'

interface Node {
  type: string
  start: number
  end: number
  [key: string]: unknown
}

/**
 * Route-module exports that only ever run on the server. `search` is one: the server parses the query string with
 * the schema and hands the page `props.search`, so the schema builder (`fyrqo/openapi`) never ships.
 */
export const SERVER_EXPORTS = new Set([
  'loader',
  'action',
  'head',
  'entries',
  'prerender',
  'revalidate',
  'cache',
  'ssr',
  'search',
  'guard',
  'rateLimit',
  'idempotent',
])

const isNode = (v: unknown): v is Node =>
  typeof v === 'object' && v !== null && typeof (v as Node).type === 'string'

/** Every identifier name used inside `node` (over-approximates: shadowing just keeps more code). */
function names(node: unknown, out: Set<string>): Set<string> {
  if (Array.isArray(node)) {
    for (const item of node) names(item, out)
  } else if (isNode(node)) {
    if (node.type === 'Identifier' || node.type === 'JSXIdentifier') out.add(node.name as string)
    for (const key in node) if (key !== 'type') names(node[key], out)
  }
  return out
}

/** Names a top-level declaration binds. */
function bound(decl: Node): string[] {
  if (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration')
    return decl.id ? [(decl.id as Node).name as string] : []
  if (decl.type === 'VariableDeclaration')
    return [
      ...names(
        (decl.declarations as Node[]).map((d) => d.id),
        new Set(),
      ),
    ]
  return []
}

/**
 * For the client build of a route module (`+page.tsx`, `+layout.tsx`...): removes the
 * server-only exports (`loader`, `action`, `head`...) and then everything only they used:
 * top-level helpers, and imports such as a database client. Islands defined in the same file
 * keep working, and no server code (or secret) reaches the browser bundle.
 */
export function stripServerExports(source: string, program: Program): string {
  const body = (program as unknown as { body: Node[] }).body
  const s = new SourceEdits(source)
  let changed = false
  const remove = (n: Node): void => {
    s.remove(n.start, n.end)
    changed = true
  }

  // Statements that stay no matter what (their references are the roots), and removable
  // declarations: name → statement and the names it uses.
  const roots: Node[] = []
  const decls = new Map<string, { node: Node; uses: Set<string> }>()
  const imports: { node: Node; locals: string[] }[] = []

  for (const stmt of body) {
    if (stmt.type === 'ImportDeclaration') {
      const specs = stmt.specifiers as Node[]
      if (specs.length === 0)
        roots.push(stmt) // `import './x.css'`: a side effect, kept
      else imports.push({ node: stmt, locals: specs.map((x) => (x.local as Node).name as string) })
      continue
    }
    if (stmt.type === 'ExportNamedDeclaration') {
      const decl = stmt.declaration as Node | null
      if (decl) {
        const declared = bound(decl)
        if (declared.length > 0 && declared.every((n) => SERVER_EXPORTS.has(n))) remove(stmt)
        else roots.push(stmt)
        continue
      }
      // `export { loader, Page }` or `export { x } from './y'`
      const specs = stmt.specifiers as Node[]
      const kept = specs.filter((x) => !SERVER_EXPORTS.has((x.exported as Node).name as string))
      if (kept.length === specs.length) roots.push(stmt)
      else if (kept.length === 0) remove(stmt)
      else {
        for (const x of specs)
          if (!kept.includes(x)) {
            // Remove the specifier and its trailing comma.
            const next = source.indexOf(',', x.end)
            s.remove(x.start, next !== -1 && next < stmt.end ? next + 1 : x.end)
          }
        changed = true
        roots.push({ ...stmt, specifiers: kept } as Node)
      }
      continue
    }
    const declared = bound(stmt)
    if (declared.length === 0) {
      roots.push(stmt) // expressions, `export default`, `export *`...
      continue
    }
    const uses = names(stmt, new Set())
    for (const n of declared) decls.set(n, { node: stmt, uses })
  }
  if (!changed) return source

  // Everything reachable from what stays.
  const reached = new Set<string>()
  const queue = [...names(roots, new Set())]
  while (queue.length > 0) {
    const name = queue.pop() as string
    if (reached.has(name)) continue
    reached.add(name)
    const decl = decls.get(name)
    if (decl) for (const n of decl.uses) if (!reached.has(n)) queue.push(n)
  }

  const removed = new Set<Node>()
  for (const [, { node }] of decls) {
    if (removed.has(node) || bound(node).some((n) => reached.has(n))) continue
    removed.add(node)
    remove(node)
  }
  for (const imp of imports) if (!imp.locals.some((n) => reached.has(n))) remove(imp.node)
  return s.toString()
}
