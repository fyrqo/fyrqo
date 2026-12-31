import type { Program } from 'oxc-parser'
import { type AnyNode, anyNode, asNode, asNodes, isNode, jsxName, some, unwrapTs } from './ast.ts'
import { usedNames } from './module-parts.ts'
import {
  givesProps,
  type ImportedName,
  importedName,
  isFyrqo,
  isHookName,
  isReactiveImport,
  moduleNames,
  type ReactiveLookup,
  renamed,
} from './reactive-imports.ts'
import { isRouteModule, nameOf, visit } from './routes.ts'

/** What makes a component an island, as its source says it (`onClick`, `signal()`), and where that stands. */
export interface Cause {
  by: string
  at: number
}

export type IslandSite = { name: string; cause: Cause } & (
  | { kind: 'declaration'; end: number }
  | { kind: 'initializer'; initStart: number; initEnd: number }
)

/** A component that calls an imported hook, where only that call says whether it needs the browser. */
export interface HookCall {
  /** Its name, or `default` for a default export that has none. */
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
  /** Components that only an imported hook makes an island, or would. */
  hooks?: HookCall[]
  /** The default export of this route file is a component of another file, or gives its props to other components. */
  passesOn?: true
}

const UNREAD: ReactiveLookup = () => undefined

const isComponentIdent = (name: string): boolean => /^[A-Z]/.test(name)

/** Where a directive stands at the top of a file or a function. */
function directiveOf(body: AnyNode | undefined, directive: string): Cause | undefined {
  if (
    !body ||
    (body.type !== 'FunctionBody' && body.type !== 'BlockStatement' && body.type !== 'Program')
  )
    return undefined
  for (const stmt of (body.body as AnyNode[]) ?? []) {
    if (stmt.type !== 'ExpressionStatement') return undefined
    if ((stmt as { directive?: string }).directive === directive)
      return { by: `'${directive}'`, at: stmt.start }
  }
  return undefined
}

/** What `nameDefault` calls a component that has no name. */
const UNNAMED = /^DefaultIsland_*$/

/** The name of a component as its module exports it: `default` when it has none of its own. */
export const ownName = (component: string): string =>
  UNNAMED.test(component) ? 'default' : component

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

const isElement = (n: AnyNode): boolean => n.type === 'JSXElement'
const isFunction = (n: AnyNode): boolean =>
  n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression'
/** `rows.map((row) => <Row />)`: a list, not a component. */
const ITERATES = /^(?:map|flatMap|filter|from|reduce)$/

/** The function in a value that is a component without a declaration: `memo(() => …)`, or one of two arrows. */
function wrapped(value: AnyNode): AnyNode | undefined {
  const n = unwrapTs(value)
  if (isFunction(n)) return n
  const first = (parts: unknown): AnyNode | undefined => {
    for (const part of asNodes(parts)) {
      const found = wrapped(part)
      if (found) return found
    }
    return undefined
  }
  switch (n.type) {
    case 'ConditionalExpression':
      return first([n.consequent, n.alternate])
    case 'LogicalExpression':
      return first([n.left, n.right])
    case 'CallExpression': {
      const callee = asNode(n.callee)
      const method = callee?.type === 'MemberExpression' ? nameOf(callee.property) : undefined
      return method && ITERATES.test(method) ? undefined : first(n.arguments)
    }
    default:
      return undefined
  }
}

/** The constants of a statement, with their values. */
const constants = (stmt: AnyNode): (readonly [string, AnyNode])[] =>
  (stmt.type === 'VariableDeclaration' ? asNodes(stmt.declarations) : []).flatMap((decl) => {
    const name = nameOf(decl.id)
    return name && isNode(decl.init) ? [[name, unwrapTs(decl.init)] as const] : []
  })

/** Whether a module's own JSX names a component `Menu` or `Menu.Item`. Its tags are read once, when somebody asks. */
function tagsOf(program: Program): (name: string) => boolean {
  let tags: Set<string> | undefined
  return (name) => {
    if (!tags) {
      const found = new Set<string>()
      visit(anyNode(program), (n) => {
        if (n.type === 'JSXOpeningElement') found.add(jsxName(n.name))
        return undefined
      })
      tags = found
    }
    return tags.has(name)
  }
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

/** The imported hook that a call of `callee` runs, and how it is written: `useCart`, or `cart.useCart`. */
function hookOf(
  callee: AnyNode,
  hooks: ReadonlyMap<string, ImportedName>,
): [hook: string, from: ImportedName] | undefined {
  const member = callee.type === 'MemberExpression' && !callee.computed
  const local = nameOf(member ? callee.object : callee)
  const from = local === undefined ? undefined : hooks.get(local)
  if (local === undefined || !from) return undefined
  if (from.name !== '*') return member ? undefined : [local, from]
  const name = member ? nameOf(callee.property) : undefined
  return name !== undefined && isHookName(name)
    ? [`${local}.${name}`, { source: from.source, name }]
    : undefined
}

/** The imported hooks that a component calls, as they are written, with the place of the call. */
type CalledHooks = Map<string, ImportedName & { at: number }>

/** Where code binds an event or a ref, or calls a reactive function. Notes the imported hooks that it calls. */
function actionIn(
  code: AnyNode,
  imported: ReturnType<typeof reactiveNames>,
  called?: CalledHooks,
): Cause | undefined {
  const found: Cause[] = []
  some(code, (n) => {
    if (n.type === 'JSXAttribute') {
      const by = jsxName(n.name)
      return (by === 'ref' || /^on[A-Z:]/.test(by)) && found.push({ by, at: n.start }) > 0
    }
    const callee = n.type === 'CallExpression' ? asNode(n.callee) : undefined
    const hook = callee && hookOf(callee, imported.hooks)
    if (hook) called?.set(hook[0], { ...hook[1], at: n.start })
    const name = nameOf(callee)
    if (name === undefined || !imported.direct.has(name)) return false
    return found.push({ by: `${name}()`, at: n.start }) > 0
  })
  return found[0]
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
  const fileWide = directiveOf(asNode(program), 'use island')
  const imported = reactiveNames(program)
  const hooks: HookCall[] = []

  /** Constants with interactive JSX, such as the cells of a table's columns: what shows them needs the browser. */
  const interactive = new Set<string>()
  const shows = (code: AnyNode): Cause | undefined => {
    const by = interactive.size > 0 && [...usedNames(code)].find((name) => interactive.has(name))
    return by ? { by, at: code.start } : undefined
  }
  const acts = (code: AnyNode, called?: CalledHooks) => actionIn(code, imported, called)
  const needsClient = (component: string, fn: AnyNode): Cause | undefined => {
    const said = directiveOf(asNode(fn.body), 'use island') ?? fileWide
    if (said) return said
    const called: CalledHooks = new Map()
    const cause = acts(fn, called) ?? shows(fn)
    if (cause) return cause
    const calls = [...called].map(([hook, from]) => ({
      hook,
      at: from.at,
      reactive: reactive(file, from.source, from.name),
    }))
    const call = calls.find((c) => c.reactive) ?? calls.find((c) => c.reactive === undefined)
    if (!call) return undefined
    const uses = call.reactive === true
    const island = uses && !route
    hooks.push({ component: ownName(component), hook: call.hook, reactive: uses, island })
    return island ? { by: `${call.hook}()`, at: call.at } : undefined
  }

  const isTag = tagsOf(program)
  /** Stops at a component that needs the browser and that only a call or an object makes. */
  const refuse = (name: string, value: AnyNode, shown = name): void => {
    const found = wrapped(value)
    if (found && some(found, isElement) && needsClient(name, found))
      throw new Error(
        `${file}:${source.slice(0, found.start).split('\n').length}: ${shown} needs the browser, but it is not a function of its own. Declare interactive components as named top-level functions or arrows so they can load as islands.`,
      )
  }
  /** Refuses the components in a constant: itself, or members of its object. */
  const refuseParts = (name: string, value: AnyNode): void => {
    // `COLUMNS`, `STEPS`: the usual name of data.
    const component = /[a-z]/.test(name)
    if (component || isTag(name)) refuse(name, value)
    for (const member of value.type === 'ObjectExpression' ? asNodes(value.properties) : []) {
      const key = nameOf(member.key)
      if (!key || !isNode(member.value)) continue
      if ((component && isComponentIdent(key)) || isTag(`${name}.${key}`))
        refuse(name, member.value, `${name}.${key}`)
    }
  }
  /** A constant that no function declares: components, or data that has JSX in it (always, as `columns`). */
  const constant = (name: string, value: AnyNode): void => {
    if (isComponentIdent(name)) refuseParts(name, value)
    if (shows(value) || (some(value, isElement) && acts(value))) interactive.add(name)
  }
  const sites: IslandSite[] = []
  const consider = (stmt: AnyNode): void => {
    if (stmt.type === 'FunctionDeclaration') {
      const name = nameOf(stmt.id)
      const cause = name && isComponentIdent(name) ? needsClient(name, stmt) : undefined
      if (name && cause) sites.push({ kind: 'declaration', name, cause, end: stmt.end })
      return
    }
    for (const [name, init] of constants(stmt)) {
      const cause = isComponentIdent(name) && isFunction(init) ? needsClient(name, init) : undefined
      if (cause)
        sites.push({ kind: 'initializer', name, cause, initStart: init.start, initEnd: init.end })
    }
  }

  for (const stmt of asNodes(program.body))
    for (const [name, value] of constants(asNode(stmt.declaration) ?? stmt))
      if (!isFunction(value)) constant(name, value)
  for (const stmt of asNodes(program.body)) {
    if (stmt.type === 'ExportNamedDeclaration' || stmt.type === 'ExportDefaultDeclaration') {
      const decl = asNode(stmt.declaration)
      // `export const ssr = false`: the whole page renders in the browser, as one island.
      if (options.clientPage && stmt.type === 'ExportDefaultDeclaration') {
        const name = nameOf(decl?.id)
        if (decl?.type !== 'FunctionDeclaration' || !name || !isComponentIdent(name))
          throw new Error(
            'A page with `export const ssr = false` needs a named default export: `export default function Page() {...}`',
          )
        const cause = { by: 'ssr = false', at: decl.start }
        sites.push({ kind: 'declaration', name, cause, end: decl.end })
        continue
      }
      if (stmt.type === 'ExportDefaultDeclaration' && decl?.type === 'CallExpression')
        refuse('default', decl, 'The default export')
      if (decl) consider(decl)
    } else {
      consider(stmt)
    }
  }
  const names = route ? moduleNames(program) : undefined
  const main = names?.exports.get('default')
  // What a page renders is in the browser with it when the page is an island.
  const live = sites.some((s) => s.name === main)
  const page = typeof main === 'string' ? names?.nodes.get(main) : undefined
  const passesOn =
    main !== undefined && (!page || renamed(page) !== undefined || givesProps(page).length > 0)
  return {
    sites,
    ...(hooks.length > 0 && !live ? { hooks } : {}),
    ...(passesOn ? { passesOn } : {}),
  }
}
