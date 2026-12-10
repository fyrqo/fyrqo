import type { Program } from 'oxc-parser'

interface Spanned {
  type: string
  start: number
  end: number
}
type AnyNode = Spanned & Record<string, unknown>

export type IslandSite =
  | { kind: 'declaration'; name: string; end: number }
  | { kind: 'initializer'; name: string; initStart: number; initEnd: number }

const REACTIVE_IMPORTS = new Set([
  'signal',
  'computed',
  'effect',
  'onCleanup',
  'onMount',
  'useStore',
  'useNavigation',
  'beforeNavigate',
  'afterNavigate',
])
const REACTIVE_SOURCES = new Set([
  'fyrqo',
  '@fyrqo/core',
  'fyrqo/store',
  '@fyrqo/store',
  'fyrqo/navigation',
  '@fyrqo/dom/navigation',
])

const isNode = (v: unknown): v is AnyNode =>
  typeof v === 'object' && v !== null && typeof (v as AnyNode).type === 'string'

function some(node: AnyNode, test: (n: AnyNode) => boolean): boolean {
  if (test(node)) return true
  for (const key in node) {
    const value = node[key]
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item) && some(item, test)) return true
    } else if (isNode(value) && some(value, test)) {
      return true
    }
  }
  return false
}

const isComponentIdent = (name: string): boolean => /^[A-Z]/.test(name)

function hasDirective(body: AnyNode | undefined, directive: string): boolean {
  if (
    !body ||
    (body.type !== 'FunctionBody' && body.type !== 'BlockStatement' && body.type !== 'Program')
  )
    return false
  for (const stmt of (body.body as AnyNode[]) ?? []) {
    if (stmt.type !== 'ExpressionStatement') return false
    if ((stmt as { directive?: string }).directive === directive) return true
  }
  return false
}

/**
 * Finds top-level components that need client JavaScript: those that bind DOM events or refs,
 * create reactive state (`signal`, `computed`, `effect`, `onCleanup` from fyrqo), or opt in with a
 * `'use island'` directive (per function or for the whole file).
 */
export function findIslands(program: Program, _source: string, clientPage = false): IslandSite[] {
  const root = program as unknown as AnyNode
  const fileWide = hasDirective(root, 'use island')
  const reactiveLocals = new Set<string>()
  for (const stmt of program.body) {
    if (stmt.type !== 'ImportDeclaration' || !REACTIVE_SOURCES.has(stmt.source.value)) continue
    for (const spec of stmt.specifiers) {
      if (spec.type === 'ImportSpecifier') {
        const imported =
          spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value
        if (REACTIVE_IMPORTS.has(imported)) reactiveLocals.add(spec.local.name)
      }
    }
  }

  const needsClient = (fn: AnyNode): boolean => {
    if (fileWide || hasDirective(fn.body as AnyNode, 'use island')) return true
    return some(fn, (n) => {
      if (n.type === 'JSXAttribute') {
        const name = n.name as AnyNode
        if (name.type !== 'JSXIdentifier') return false
        const attr = name.name as string
        return attr === 'ref' || /^on[A-Z]/.test(attr)
      }
      if (n.type === 'CallExpression') {
        const callee = n.callee as AnyNode
        return callee.type === 'Identifier' && reactiveLocals.has(callee.name as string)
      }
      return false
    })
  }

  const sites: IslandSite[] = []
  const consider = (stmt: AnyNode): void => {
    if (stmt.type === 'FunctionDeclaration') {
      const id = stmt.id as AnyNode | null
      const name = id?.name as string | undefined
      if (name && isComponentIdent(name) && needsClient(stmt))
        sites.push({ kind: 'declaration', name, end: stmt.end })
      return
    }
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations as AnyNode[]) {
        const id = decl.id as AnyNode
        const init = decl.init as AnyNode | null
        if (id.type !== 'Identifier' || !init || !isComponentIdent(id.name as string)) continue
        if (init.type !== 'ArrowFunctionExpression' && init.type !== 'FunctionExpression') continue
        if (needsClient(init)) {
          sites.push({
            kind: 'initializer',
            name: id.name as string,
            initStart: init.start,
            initEnd: init.end,
          })
        }
      }
    }
  }

  for (const stmt of program.body as unknown as AnyNode[]) {
    if (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportDefaultDeclaration') {
      const decl = stmt.declaration as AnyNode | null
      // `export const ssr = false`: the whole page renders in the browser, as one island.
      if (clientPage && stmt.type === 'ExportDefaultDeclaration') {
        const name = (decl?.id as AnyNode | null | undefined)?.name as string | undefined
        if (decl?.type !== 'FunctionDeclaration' || !name || !isComponentIdent(name))
          throw new Error(
            'A page with `export const ssr = false` needs a named default export: `export default function Page() {...}`',
          )
        sites.push({ kind: 'declaration', name, end: decl.end })
        continue
      }
      if (decl) consider(decl)
    } else {
      consider(stmt)
    }
  }
  return sites
}
