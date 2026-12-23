import type { Program } from 'oxc-parser'
import { type AnyNode, anyNode, asNode, asNodes, isNode, jsxName, unwrapTs } from './ast.ts'
import {
  type ImportedName,
  importedName,
  isFyrqo,
  isHookName,
  isReactiveImport,
  type ReactiveLookup,
} from './reactive-imports.ts'
import { isRouteModule, nameOf } from './routes.ts'

export type IslandSite =
  | { kind: 'declaration'; name: string; end: number }
  | { kind: 'initializer'; name: string; initStart: number; initEnd: number }

/** A component that calls an imported hook, where only that call says whether it needs the browser. */
export interface HookCall {
  component: string
  /** As it is written: `useCart`, or `cart.useCart` of `import * as cart`. */
  hook: string
  /** The hook uses reactive state. `false`: it could not be followed. */
  reactive: boolean
  /** The component is an island, because of this call alone. */
  island: boolean
}

export interface IslandOptions {
  /** `export const ssr = false`: the whole page renders in the browser, as one island. */
  clientPage?: boolean
  /** The module's path. */
  file?: string
  /** Follows imported hooks. Without it, none of them makes an island. */
  reactive?: ReactiveLookup | undefined
}

export interface Islands {
  sites: IslandSite[]
  hooks: HookCall[]
}

const UNREAD: ReactiveLookup = () => undefined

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

/** What `nameDefault` calls a component that has no name. */
const UNNAMED = /^DefaultIsland_*$/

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

/** What a module imports that can make a component an island, by local name. */
function reactiveNames(program: Program): {
  direct: Set<string>
  hooks: Map<string, ImportedName>
} {
  const direct = new Set<string>()
  const hooks = new Map<string, ImportedName>()
  for (const stmt of program.body) {
    if (stmt.type !== 'ImportDeclaration') continue
    const source = stmt.source.value
    for (const spec of stmt.specifiers) {
      const local = spec.local.name
      const name = importedName(spec)
      if (isReactiveImport(source, name)) direct.add(local)
      else if (!isFyrqo(source) && (name === '*' || isHookName(name) || isHookName(local)))
        hooks.set(local, { source, name })
    }
  }
  return { direct, hooks }
}

/** The imported hooks that `fn` calls, by how it writes them. */
function hookCalls(
  fn: AnyNode,
  hooks: ReadonlyMap<string, ImportedName>,
): Map<string, ImportedName> {
  const found = new Map<string, ImportedName>()
  if (hooks.size === 0) return found
  some(fn, (n) => {
    const callee = n.type === 'CallExpression' ? asNode(n.callee) : undefined
    const member = callee?.type === 'MemberExpression' && !callee.computed
    const local = nameOf(member ? callee.object : callee)
    const from = local === undefined ? undefined : hooks.get(local)
    if (local === undefined || !from) return false
    const name = member ? nameOf(callee.property) : undefined
    if (from.name !== '*' && !member) found.set(local, from)
    else if (from.name === '*' && name !== undefined && isHookName(name))
      found.set(`${local}.${name}`, { source: from.source, name })
    return false
  })
  return found
}

/**
 * Finds top-level components that need client JavaScript: those that bind DOM events or refs, call one of fyrqo's
 * reactive functions (`signal`, `computed`, `effect`, `useStore`…) or an imported hook that does, or opt in with a
 * `'use island'` directive (per function or for the whole file). An imported hook alone makes no route file an island:
 * its props hold what its loader returns, so its own source has to ask for the browser.
 */
export function findIslands(
  program: Program,
  source: string,
  options: IslandOptions = {},
): Islands {
  const { file = 'module', reactive = UNREAD } = options
  const route = isRouteModule(file)
  const fileWide = hasDirective(asNode(program), 'use island')
  const imported = reactiveNames(program)
  const hooks: HookCall[] = []

  const needsClient = (component: string, fn: AnyNode): boolean => {
    if (fileWide || hasDirective(asNode(fn.body), 'use island')) return true
    const own = some(fn, (n) => {
      if (n.type === 'JSXAttribute') {
        const attr = jsxName(n.name)
        return attr === 'ref' || /^on[A-Z:]/.test(attr)
      }
      const callee = n.type === 'CallExpression' ? nameOf(n.callee) : undefined
      return callee !== undefined && imported.direct.has(callee)
    })
    if (own) return true
    const calls = [...hookCalls(fn, imported.hooks)].map(([hook, from]) => ({
      hook,
      reactive: reactive(file, from.source, from.name),
    }))
    const call = calls.find((c) => c.reactive) ?? calls.find((c) => c.reactive === undefined)
    if (!call) return false
    const uses = call.reactive === true
    const island = uses && !route
    const shown = UNNAMED.test(component) ? 'the default export' : component
    hooks.push({ component: shown, hook: call.hook, reactive: uses, island })
    return island
  }

  const unsupported = (name: string, n: AnyNode): void => {
    if (some(n, (a) => a.type === 'JSXElement') && needsClient(name, n))
      throw new Error(
        `${file}:${source.slice(0, n.start).split('\n').length}: Declare interactive components as named top-level functions or arrows so they can load as islands.`,
      )
  }
  const sites: IslandSite[] = []
  const consider = (stmt: AnyNode): void => {
    if (stmt.type === 'FunctionDeclaration') {
      const name = nameOf(stmt.id)
      if (name && isComponentIdent(name) && needsClient(name, stmt))
        sites.push({ kind: 'declaration', name, end: stmt.end })
      return
    }
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of asNodes(stmt.declarations)) {
        const name = nameOf(decl.id)
        const init = isNode(decl.init) ? unwrapTs(decl.init) : null
        if (!name || !init || !isComponentIdent(name)) continue
        if (init.type !== 'ArrowFunctionExpression' && init.type !== 'FunctionExpression') {
          unsupported(name, init)
          continue
        }
        if (needsClient(name, init))
          sites.push({ kind: 'initializer', name, initStart: init.start, initEnd: init.end })
      }
    }
  }

  let main: string | undefined
  for (const stmt of asNodes(program.body)) {
    if (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportDefaultDeclaration') {
      const decl = asNode(stmt.declaration)
      if (stmt.type === 'ExportDefaultDeclaration') main = nameOf(decl) ?? nameOf(decl?.id)
      // `export const ssr = false`: the whole page renders in the browser, as one island.
      if (options.clientPage && stmt.type === 'ExportDefaultDeclaration') {
        if (decl?.type !== 'FunctionDeclaration' || !main || !isComponentIdent(main))
          throw new Error(
            'A page with `export const ssr = false` needs a named default export: `export default function Page() {...}`',
          )
        sites.push({ kind: 'declaration', name: main, end: decl.end })
        continue
      }
      if (stmt.type === 'ExportDefaultDeclaration' && decl?.type === 'CallExpression')
        unsupported('the default export', decl)
      if (decl) consider(decl)
    } else {
      consider(stmt)
    }
  }
  // What a page renders is in the browser with it when the page is an island.
  const live = route && sites.some((s) => s.name === main)
  return { sites, hooks: live ? [] : hooks }
}
