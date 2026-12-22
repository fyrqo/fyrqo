import type { Program } from 'oxc-parser'
import { type AnyNode, anyNode, asNode, asNodes, isNode, jsxName, unwrapTs } from './ast.ts'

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
  'resource',
  'mutation',
  'persisted',
  'searchParam',
  'reactive',
  'linked',
  'select',
  'history',
  'peer',
  'connect',
  'useNavigation',
  'beforeNavigate',
  'afterNavigate',
])
const REACTIVE_SOURCES = new Set([
  'fyrqo',
  '@fyrqo/core',
  'fyrqo/store',
  '@fyrqo/store',
  'fyrqo/realtime',
  '@fyrqo/realtime',
  'fyrqo/navigation',
  '@fyrqo/dom/navigation',
])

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

/** Give a JSX default the same stable binding in the browser and both server compilers. */
export function nameDefault(program: Program, source: string): string {
  for (const stmt of program.body) {
    if (stmt.type !== 'ExportDefaultDeclaration') continue
    const decl = unwrapTs(stmt.declaration)
    if (
      decl.type !== 'ArrowFunctionExpression' &&
      decl.type !== 'FunctionExpression' &&
      !(decl.type === 'FunctionDeclaration' && !decl.id)
    )
      continue
    if (!some(anyNode(decl), (n) => n.type === 'JSXElement' || n.type === 'JSXFragment')) continue
    let name = 'DefaultIsland'
    while (source.includes(name)) name += '_'
    return (
      source.slice(0, stmt.start) +
      `const ${name} = ${source.slice(stmt.declaration.start, stmt.declaration.end)}; export default ${name};` +
      source.slice(stmt.end)
    )
  }
  return source
}

/**
 * Finds top-level components that need client JavaScript: those that bind DOM events or refs,
 * create reactive state (`signal`, `computed`, `effect`, `onCleanup` from fyrqo), or opt in with a
 * `'use island'` directive (per function or for the whole file).
 */
export function findIslands(
  program: Program,
  source: string,
  clientPage = false,
  file = 'module',
): IslandSite[] {
  const fileWide = hasDirective(asNode(program), 'use island')
  const reactiveLocals = new Set<string>()
  for (const stmt of program.body) {
    if (stmt.type !== 'ImportDeclaration') continue
    for (const spec of stmt.specifiers) {
      if (spec.type === 'ImportSpecifier') {
        const imported =
          spec.imported.type === 'Identifier' ? spec.imported.name : spec.imported.value
        if (
          REACTIVE_SOURCES.has(stmt.source.value)
            ? REACTIVE_IMPORTS.has(imported)
            : /^use[A-Z]/.test(imported)
        )
          reactiveLocals.add(spec.local.name)
      } else if (spec.type === 'ImportDefaultSpecifier' && /^use[A-Z]/.test(spec.local.name)) {
        reactiveLocals.add(spec.local.name)
      }
    }
  }

  const needsClient = (fn: AnyNode): boolean => {
    if (fileWide || hasDirective(fn.body as AnyNode, 'use island')) return true
    return some(fn, (n) => {
      if (n.type === 'JSXAttribute') {
        const attr = jsxName(n.name)
        return attr === 'ref' || /^on[A-Z:]/.test(attr)
      }
      if (n.type === 'CallExpression') {
        const callee = n.callee as AnyNode
        return callee.type === 'Identifier' && reactiveLocals.has(callee.name as string)
      }
      return false
    })
  }

  const unsupported = (n: AnyNode): void => {
    if (some(n, (a) => a.type === 'JSXElement') && needsClient(n))
      throw new Error(
        `${file}:${source.slice(0, n.start).split('\n').length}: Declare interactive components as named top-level functions or arrows so they can load as islands.`,
      )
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
        const init = isNode(decl.init) ? unwrapTs(decl.init) : null
        if (id.type !== 'Identifier' || !init || !isComponentIdent(id.name as string)) continue
        if (init.type !== 'ArrowFunctionExpression' && init.type !== 'FunctionExpression') {
          unsupported(init)
          continue
        }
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

  for (const stmt of asNodes(program.body)) {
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
      if (stmt.type === 'ExportDefaultDeclaration' && decl?.type === 'CallExpression')
        unsupported(decl)
      if (decl) consider(decl)
    } else {
      consider(stmt)
    }
  }
  return sites
}
