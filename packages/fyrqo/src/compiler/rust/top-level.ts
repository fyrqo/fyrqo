/**
 * What a module does when it is loaded, besides making the values it declares. The Rust build has no code for that
 * moment: a statement at the top level, left out, would change what the app answers. It stops the build.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { moduleParts } from '../module-parts.ts'
import { nameOf } from '../routes.ts'
import { PortableError } from './errors.ts'
import type { EmitOptions, ModuleScan } from './module.ts'
import { type Origin, printsOnly } from './reads.ts'
import { unresolved } from './unresolved.ts'

/** What no server has, whatever the global object of the process that builds the app holds. */
const BROWSER_ONLY = new Set([
  'window',
  'document',
  'customElements',
  'history',
  'matchMedia',
  'requestAnimationFrame',
])

/** Whether servers have no global `name`: the answer of `typeof window` there. The build runs on one of them. */
export const notOnServers = (name: string): boolean =>
  BROWSER_ONLY.has(name) || !(name in globalThis)

/** `import.meta.hot`: a server that is built has none, and a dev server's own code nothing to keep. */
function isHot(node: AnyNode): boolean {
  const meta = node.type === 'MemberExpression' && !node.computed ? asNode(node.object) : undefined
  return meta?.type === 'MetaProperty' && nameOf(node.property) === 'hot'
}

/** Whether only the build says what a test gives: literals, as an inlined `process.env.NODE_ENV` is one. */
function isFixed(test: AnyNode): boolean {
  const n = unwrapTs(test)
  const sides = [n.left, n.right, n.argument].map(asNode).filter((s) => s !== undefined)
  if (n.type === 'Literal') return true
  return /^(Binary|Logical|Unary)Expression$/.test(n.type) && sides.every(isFixed)
}

/** `a === b` and `a !== b` of two literals; `a == b` where both are of one kind. */
const compared = (operator: string, a: unknown, b: unknown): boolean | undefined =>
  operator.length === 3 || typeof a === typeof b
    ? (a === b) === operator.startsWith('=')
    : undefined

/** What `test` gives on a server: `typeof window !== 'undefined'`, an inlined `import.meta.env.DEV`. */
function onServer(test: unknown, declared: ReadonlySet<string>): boolean | undefined {
  const node = asNode(test)
  if (!node) return undefined
  const n = unwrapTs(node)
  const operator = String(n.operator)
  if (n.type === 'Literal') return Boolean(n.value)
  if (isHot(n)) return false
  if (n.type === 'UnaryExpression' && operator === '!') {
    const of = onServer(n.argument, declared)
    return of === undefined ? undefined : !of
  }
  if (n.type === 'LogicalExpression' && operator !== '??') {
    const left = onServer(n.left, declared)
    return left === undefined || left === (operator === '||') ? left : onServer(n.right, declared)
  }
  if (n.type !== 'BinaryExpression' || !/^[!=]==?$/.test(operator)) return undefined
  const sides = [n.left, n.right].map(asNode).map((s) => s && unwrapTs(s))
  const [left, right] = sides
  if (left?.type === 'Literal' && right?.type === 'Literal')
    return compared(operator, left.value, right.value)
  const asked = nameOf(sides.find((s) => s?.operator === 'typeof')?.argument)
  const kind = sides.find((s) => s?.type === 'Literal')?.value
  if (asked === undefined || typeof kind !== 'string') return undefined
  if (declared.has(asked) || !notOnServers(asked)) return undefined
  return (kind === 'undefined') === operator.startsWith('=')
}

/** Whether a branch does nothing on a server, or in the build that is made: `if (test) …`, `test && …`. */
const skips = (test: AnyNode, runsWhen: boolean, declared: ReadonlySet<string>, dev: boolean) => {
  const runs = onServer(test, declared)
  return runs !== undefined && (runs !== runsWhen || (dev && isFixed(test)))
}

/** Whether a statement does nothing on a server: a branch for browsers, or a line for the log. */
function isIdle(
  node: AnyNode,
  declared: ReadonlySet<string>,
  origin: (name: string) => Origin,
  dev: boolean,
): boolean {
  if (node.type === 'IfStatement') {
    const test = asNode(node.test)
    return !node.alternate && !!test && skips(test, true, declared, dev)
  }
  const given = node.type === 'ExpressionStatement' ? asNode(node.expression) : undefined
  if (!given) return false
  const e = unwrapTs(given)
  // `import.meta.hot?.accept()`
  if (e.type === 'ChainExpression') return hotChain(asNode(e.expression))
  const left = e.type === 'LogicalExpression' ? asNode(e.left) : undefined
  if (left && e.operator !== '??') return skips(left, e.operator === '&&', declared, dev)
  return printsOnly(e, origin)
}

/** Whether a chain starts at `import.meta.hot?.`, so nothing in it runs. */
function hotChain(node: AnyNode | undefined): boolean {
  if (!node) return false
  const next = asNode(node.callee) ?? asNode(node.object)
  return (node.optional === true && !!next && isHot(unwrapTs(next))) || hotChain(next)
}

const TYPES = new Set([
  'TSDeclareFunction',
  'TSInterfaceDeclaration',
  'TSNamespaceExportDeclaration',
  'TSTypeAliasDeclaration',
])

/** Whether only the type checker reads a statement. */
const isType = (node: AnyNode): boolean =>
  TYPES.has(node.type) ||
  node.declare === true ||
  node.importKind === 'type' ||
  node.exportKind === 'type' ||
  (node.type === 'TSModuleDeclaration' &&
    asNodes(asNode(node.body)?.body).every((s) => isType(asNode(s.declaration) ?? s)))

const DECLARATIONS = new Set([
  'ClassDeclaration',
  'EmptyStatement',
  'ExportNamedDeclaration',
  'FunctionDeclaration',
  'TSEnumDeclaration',
])

/** Whether a statement only declares or exports something, or does nothing. */
const declares = (node: AnyNode): boolean =>
  DECLARATIONS.has(node.type) ||
  typeof node.directive === 'string' ||
  (node.type === 'VariableDeclaration' && /^(const|let|var)$/.test(String(node.kind)))

/** `text` that names a module of the app, Fyrqo or a crate: portable code reads what these export. */
const isPortable = (source: string): boolean => /^(\.|\/|rust:|@?fyrqo(\/|$))/.test(source)

const importsNothing = (node: AnyNode): boolean =>
  asNodes(node.specifiers).length === 0 && node.importKind !== 'type'

/** A style sheet: the page gets it from the build of the browser's files. */
export const isStyle = (source: string): boolean => /\.(css|scss|sass|less)(\?.*)?$/.test(source)

/** Whether only browsers need a module's top-level code: it has islands, or is a page they render. */
const forBrowsers = (scan: ModuleScan): boolean => scan.islands.length > 0 || scan.clientOnly

/**
 * The modules whose code at the top level only browsers need: those with islands, client-only pages, and those that
 * only such modules import. An island may keep the setup of its packages in a file of its own.
 */
export function browserModules(
  modules: Iterable<ModuleScan>,
  resolve: EmitOptions['resolve'],
): ReadonlySet<ModuleScan> {
  const all = [...modules]
  const importers = new Map<ModuleScan, ModuleScan[]>()
  for (const from of all)
    for (const { source } of from.imports) {
      const to = resolve(from, source)
      if (to) importers.set(to, [...(importers.get(to) ?? []), from])
    }
  const browser = new Set(
    all.filter((m) => forBrowsers(m) || (m.kind === 'module' && importers.has(m))),
  )
  // A module that a server module imports goes, and what it imports with it.
  for (let size = -1; size !== browser.size; ) {
    size = browser.size
    for (const m of browser)
      if (!forBrowsers(m) && importers.get(m)?.some((from) => !browser.has(from))) browser.delete(m)
  }
  return browser
}

/** What to write instead of a statement. */
function hint(node: AnyNode): string {
  const e = node.type === 'ExpressionStatement' ? asNode(node.expression) : undefined
  const call = e?.type === 'AwaitExpression' ? asNode(e.argument) : e
  if (call?.type === 'CallExpression' && asNode(call.callee)?.type === 'Identifier')
    return 'Call it in `onStart` of src/hooks.ts, or where its result is used.'
  if (/^(Throw|Try)Statement$/.test(node.type))
    return 'Check it in `onStart` of src/hooks.ts, or in a function.'
  return 'Give a constant its whole value where it is declared, `const PLANS = ALL.filter(…).map(…)` or `const PLANS = makePlans()`. Work to do once goes into `onStart` of src/hooks.ts, browser code into `onMount`.'
}

/**
 * Stops the build on what a module runs when it is loaded: a statement at its top level, or a module it imports only
 * for what that does. Two kinds may stay, because no answer depends on them: what a server never runs, and in a
 * module with islands what only packages for the browser see (`Chart.register(BarController)`).
 */
export function checkTopLevel(scan: ModuleScan, options: EmitOptions): void {
  const fail = (at: AnyNode, message: string): never => {
    throw new PortableError(message, scan.file, scan.source, at.start)
  }
  const browser = options.browser?.has(scan) ?? forBrowsers(scan)
  const parts = moduleParts(scan.program)
  const declared = new Set(parts.flatMap((p) => p.names))
  const portable = new Set(
    parts.flatMap((p) => {
      const from = asNode(p.statement.source)?.value
      return p.kind === 'import' && !isPortable(String(from)) ? [] : p.names
    }),
  )
  const origin = (name: string): Origin =>
    portable.has(name) ? 'app' : declared.has(name) ? 'package' : undefined
  const uses = new Map(parts.map((p) => [p.node, p.uses]))
  for (const statement of asNodes(scan.program.body)) {
    if (statement.type === 'ImportDeclaration') {
      const from = String(asNode(statement.source)?.value)
      // A module of the app is compiled too, and its own top level checked.
      const read = isStyle(from) || options.isStyle?.(scan, from) || options.resolve(scan, from)
      if (importsNothing(statement) && !read)
        sideEffect(from, browser, (why) => fail(statement, unresolved(scan.file, from) ?? why))
      continue
    }
    // Its value may be an expression: `scanModule` has read it, or refused it.
    if (statement.type === 'ExportDefaultDeclaration') continue
    const node = asNode(statement.declaration) ?? statement
    if (isType(node) || declares(node)) continue
    if (isIdle(node, declared, origin, options.dev === true)) continue
    if (browser && ![...(uses.get(node) ?? portable)].some((name) => portable.has(name))) continue
    fail(
      node,
      `Only imports, exports, types and declarations are portable at the top level of a module: this would run when the module is loaded, which the Rust build has no code for. ${hint(node)}`,
    )
  }
}

/** `import './setup.ts'`: nothing of the module is used, so it is there for what it does. */
function sideEffect(from: string, browser: boolean, fail: (message: string) => never): void {
  if (/^@?fyrqo(\/|$)/.test(from)) return
  if (isPortable(from))
    fail(
      `\`import '${from}'\` is there for what the module does when it is loaded, which the Rust build has no code for. Export a function from it, and call that in \`onStart\` of src/hooks.ts or where it is needed. If it defines a custom element, name the tag in \`elements\` (fyrqo.config.ts).`,
    )
  if (!browser)
    fail(
      `\`import '${from}'\` is there for what the package does when it is loaded, which the Rust build does not have. If the browser needs it, import it in an island, or name its tag in \`elements\` (fyrqo.config.ts). For a server, do its work in a \`rust:\` function, or set \`portable: false\` (TS runtime only).`,
    )
}
