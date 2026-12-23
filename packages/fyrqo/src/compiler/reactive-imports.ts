/**
 * Whether an imported function uses reactive state. `useCart()` around `useStore` needs the browser and `useTexts()`
 * that looks up a label does not, yet a component calls both the same way. So the compiler follows the import: to the
 * declaration it leads to, to what that uses, and on through the modules. It opens no file itself: the caller finds
 * and reads them (`ModuleFiles`).
 */
import { type ImportDeclarationSpecifier, type ModuleExportName, parseSync } from 'oxc-parser'
import { type AnyNode, anyNode, asNode, asNodes, unwrapTs } from './ast.ts'
import { nameOf, patternNames, scopeNames, visit } from './routes.ts'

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
/** What else of fyrqo a hook can hand to a component. `Signal` is also a type to test for: a call makes one. */
const REACTIVE_VALUES = new Set(['preference', 'navigation'])
const usesState = (source: string, name: string, called: boolean): boolean =>
  REACTIVE_SOURCES.has(source) &&
  (REACTIVE_IMPORTS.has(name) || REACTIVE_VALUES.has(name) || (called && name === 'Signal'))

/** Whether an import is fyrqo's own: what it does is known here, so nobody reads its files. */
export const isFyrqo = (source: string): boolean => /^@?fyrqo(?:\/|$)/.test(source)

/** Whether calling `name` from `source` holds or watches reactive state: one of fyrqo's own functions. */
export const isReactiveImport = (source: string, name: string): boolean =>
  REACTIVE_SOURCES.has(source) && REACTIVE_IMPORTS.has(name)

/** `useCart`: what an app calls the functions that give a component its state. */
export const isHookName = (name: string): boolean => /^use[A-Z]/.test(name)

/** An export of another module. `*` is the whole module. */
export interface ImportedName {
  source: string
  name: string
}

/** The name an import statement asks its module for. */
export const importedName = (spec: ImportDeclarationSpecifier): string =>
  spec.type === 'ImportSpecifier'
    ? exportName(spec.imported)
    : spec.type === 'ImportDefaultSpecifier'
      ? 'default'
      : '*'

const exportName = (n: ModuleExportName): string => (n.type === 'Identifier' ? n.name : n.value)

interface Declared {
  /** The names of its module it uses: `cart`, `cart()` when it calls it, `stores.cart` of an import. */
  uses: ReadonlySet<string>
  /** A function named like a component. Mentioned (a map of blocks), it is rendered: an island of its own. */
  component: boolean
}

/** What following an import needs of a module. */
export interface ModuleOutline {
  imports: ReadonlyMap<string, ImportedName>
  declared: ReadonlyMap<string, Declared>
  /** Exported name → a name of this module, or another module's export. */
  exports: ReadonlyMap<string, string | ImportedName>
  /** `export * from`. */
  all: readonly string[]
}

/** How the caller finds and reads the app's modules. */
export interface ModuleFiles {
  /** The file `source` means in `importer`, or `undefined` when there is none. */
  resolve(source: string, importer: string): string | undefined
  /** Its outline, or `undefined` when it is no module that parses. */
  read(file: string): ModuleOutline | undefined
}

/**
 * Whether the function `importer` imports as `name` from `source` uses reactive state, itself or through what it uses.
 * `undefined`: it cannot be followed.
 */
export type ReactiveLookup = (importer: string, source: string, name: string) => boolean | undefined

/** Everything `root` uses of its module's `names`. Its own parameters and locals, types and JSX tags are left out. */
function usesOf(
  root: AnyNode,
  names: { has(name: string): boolean },
  imports: ReadonlyMap<string, ImportedName>,
): Set<string> {
  const uses = new Set<string>()
  const used = (node: AnyNode | undefined, hidden: ReadonlySet<string>): string | undefined => {
    const name = nameOf(node)
    if (name !== undefined) return names.has(name) && !hidden.has(name) ? name : undefined
    if (node?.type !== 'MemberExpression' || node.computed) return undefined
    const object = nameOf(node.object)
    if (object === undefined || !imports.has(object) || hidden.has(object)) return undefined
    return `${object}.${nameOf(node.property)}`
  }
  const follow = (node: AnyNode, outer: ReadonlySet<string>): void => {
    if (node.type.startsWith('TS')) {
      // A type does not run. `x as T` and `constructor(private x = 1)` hold an expression that does.
      const value = asNode(node.expression) ?? asNode(node.parameter)
      if (value) follow(value, outer)
      return
    }
    const use = used(node, outer)
    if (use !== undefined) {
      uses.add(use)
      return
    }
    const own = scopeNames(node).filter((n) => names.has(n) && !outer.has(n))
    const hidden = own.length > 0 ? new Set([...outer, ...own]) : outer
    const callee = asNode(node.callee)
    const called = callee && used(unwrapTs(callee), hidden)
    if (called !== undefined) uses.add(`${called}()`)
    visit(node, (child) => {
      // `cart` in `x.cart` and in `{ cart: 1 }` names a property.
      const label = child === node.property || child === node.key || child === node.label
      if (!label || node.computed) follow(child, hidden)
      return false
    })
  }
  follow(root, new Set())
  return uses
}

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

/** Reads what following an import needs of a module. `undefined` when it does not parse. */
export function moduleOutline(file: string, source: string): ModuleOutline | undefined {
  const { program, errors } = parseSync(file, source)
  if (errors.some((e) => e.severity === 'Error')) return undefined
  const imports = new Map<string, ImportedName>()
  const exports = new Map<string, string | ImportedName>()
  const all: string[] = []
  const nodes = new Map<string, AnyNode | undefined>()
  const declare = (stmt: AnyNode): string[] => {
    if (stmt.type === 'VariableDeclaration')
      return asNodes(stmt.declarations).flatMap((d) => {
        const names = patternNames(d.id, [])
        for (const name of names) nodes.set(name, asNode(d.init))
        return names
      })
    const named = stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration'
    const name = named ? nameOf(stmt.id) : undefined
    if (name === undefined) return []
    nodes.set(name, stmt)
    return [name]
  }
  for (const stmt of program.body) {
    if (stmt.type === 'ImportDeclaration') {
      for (const spec of stmt.specifiers)
        imports.set(spec.local.name, { source: stmt.source.value, name: importedName(spec) })
    } else if (stmt.type === 'ExportAllDeclaration') {
      if (stmt.exportKind === 'type') continue
      if (stmt.exported)
        exports.set(exportName(stmt.exported), { source: stmt.source.value, name: '*' })
      else all.push(stmt.source.value)
    } else if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.exportKind === 'type') continue
      if (stmt.declaration)
        for (const name of declare(anyNode(stmt.declaration))) exports.set(name, name)
      for (const spec of stmt.specifiers) {
        if (spec.exportKind === 'type') continue
        const name = exportName(spec.local)
        const from = stmt.source?.value
        exports.set(exportName(spec.exported), from === undefined ? name : { source: from, name })
      }
    } else if (stmt.type === 'ExportDefaultDeclaration') {
      const value = anyNode(stmt.declaration)
      const [name] = declare(value)
      if (name === undefined) nodes.set('default', value)
      exports.set('default', name ?? 'default')
    } else declare(anyNode(stmt))
  }
  const names = { has: (name: string) => nodes.has(name) || imports.has(name) }
  const declared = new Map<string, Declared>()
  for (const [name, node] of nodes)
    declared.set(name, {
      uses: node ? usesOf(node, names, imports) : new Set(),
      component: /^[A-Z]/.test(name) && !!node && FUNCTIONS.has(unwrapTs(node).type),
    })
  return { imports, declared, exports, all }
}

/** Where a name leads: something of fyrqo's, or a name of an app module (`*`: the module itself). */
type Target =
  | { fyrqo: string; name: string }
  | { fyrqo?: never; file: string; outline: ModuleOutline; name: string }

/** Follows imports through `files`, with one answer for each import. */
export function reactiveImports(files: ModuleFiles): ReactiveLookup {
  const answers = new Map<string, boolean | undefined>()

  /** The export `name` of the module that `importer` calls `source`. `trail`: what was looked at on the way. */
  const find = (
    importer: string,
    { source, name }: ImportedName,
    trail: Set<string>,
  ): Target | undefined => {
    if (isFyrqo(source)) return { fyrqo: source, name }
    const file = files.resolve(source, importer)
    const outline = file === undefined ? undefined : files.read(file)
    if (file === undefined || !outline) return undefined
    return exported({ file, outline, name: '*' }, name, trail)
  }
  const exported = (of: Target, name: string, trail: Set<string>): Target | undefined => {
    if (of.fyrqo !== undefined) return { fyrqo: of.fyrqo, name }
    const { file, outline } = of
    if (name === '*') return of
    const at = `${file}\n${name}`
    if (trail.has(at)) return undefined
    trail.add(at)
    const own = outline.exports.get(name)
    if (own !== undefined)
      return typeof own === 'string' ? named(file, outline, own, trail) : find(file, own, trail)
    if (name === 'default') return undefined
    let last: Target | undefined
    for (const source of outline.all) {
      const found = find(file, { source, name }, trail)
      if (found && (found.fyrqo === undefined || usesState(found.fyrqo, name, true))) return found
      // Nobody read fyrqo's module, so another one may be where this name comes from.
      last ??= found
    }
    return last
  }
  /** What `use` (`cart`, `stores.cart`) means inside a module. */
  const named = (
    file: string,
    outline: ModuleOutline,
    use: string,
    trail = new Set<string>(),
  ): Target | undefined => {
    const [name = use, member] = use.split('.')
    const from = outline.imports.get(name)
    if (!from) return outline.declared.has(name) ? { file, outline, name } : undefined
    const target = find(file, from, trail)
    return target?.name === '*' && member !== undefined ? exported(target, member, trail) : target
  }

  const follow = (first: Target): boolean | undefined => {
    let lost = false
    const seen = new Set<Declared>()
    const queue = [{ target: first, called: true }]
    // The loop also visits what it adds.
    for (const { target, called } of queue) {
      if (target.fyrqo !== undefined) {
        if (usesState(target.fyrqo, target.name, called)) return true
        continue
      }
      const declared = target.outline.declared.get(target.name)
      if (!declared || seen.has(declared) || (declared.component && !called)) continue
      seen.add(declared)
      for (const use of declared.uses) {
        const call = use.endsWith('()')
        const name = call ? use.slice(0, -2) : use
        const next = named(target.file, target.outline, name)
        if (next) queue.push({ target: next, called: call })
        else lost ||= isHookName(name.slice(name.indexOf('.') + 1))
      }
    }
    return lost ? undefined : false
  }

  return (importer, source, name) => {
    const key = [importer, source, name].join('\n')
    if (!answers.has(key)) {
      const target = find(importer, { source, name }, new Set())
      answers.set(key, target && follow(target))
    }
    return answers.get(key)
  }
}
