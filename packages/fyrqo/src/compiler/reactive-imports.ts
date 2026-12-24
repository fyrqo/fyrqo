/**
 * Whether an imported function uses reactive state. `useCart()` around `useStore` needs the browser and `useTexts()`
 * that looks up a label does not, yet a component calls both the same way. So the compiler follows the import: to the
 * declaration it leads to, to what that uses, and on through the modules. It opens no file itself: the caller finds
 * and reads them (`ModuleFiles`).
 */
import {
  type ImportDeclarationSpecifier,
  type ModuleExportName,
  type Program,
  parseSync,
} from 'oxc-parser'
import { type AnyNode, anyNode, asNode, asNodes, jsxAttrName, jsxName, unwrapTs } from './ast.ts'
import { clientOnly, nameOf, patternNames, scopeNames, visit } from './routes.ts'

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

/** A component that another one gives its props to: `Account` of `<Account {...props} />`, or of `withAuth(Account)`. */
export interface Given {
  /** `Account`, or `account.Page` of a module. */
  name: string
  /** The function that gets the component and decides what it passes on: `withAuth`, `''` when it has no name. */
  by?: string
}

interface Declared {
  /** The names of its module it uses: `cart`, `cart()` when it calls it, `stores.cart.total` of an import. */
  uses: Set<string>
  /** A function named like a component. Mentioned (a map of blocks), it is rendered: an island of its own. */
  component: boolean
  /** What it only gives another name: `Account` after `const Page = Account`. */
  same: string | undefined
  /** The components it gives its props to. */
  gives: readonly Given[]
}

/** What following an import needs of a module. */
export interface ModuleOutline {
  imports: ReadonlyMap<string, ImportedName>
  declared: ReadonlyMap<string, Declared>
  /** Exported name → a name of this module, or another module's export. */
  exports: ReadonlyMap<string, string | ImportedName>
  /** `export * from`. */
  all: readonly string[]
  /** `export const ssr = false`: a page that asks for the browser itself. */
  clientOnly: boolean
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

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

/** What `node` reads its member from: `cart` of `cart.total`. Not for `cart[id]`, which can read any member. */
const readFrom = (node: AnyNode | undefined): AnyNode | undefined => {
  const from = node?.type === 'MemberExpression' && !node.computed ? asNode(node.object) : undefined
  return from && unwrapTs(from)
}

/** `cart`, `stores.cart.total`: a name with the members read from it. */
function pathOf(node: AnyNode): string | undefined {
  const from = readFrom(node)
  const path = from && pathOf(from)
  return from ? path && `${path}.${nameOf(node.property)}` : nameOf(node)
}

/** What a value only gives another name: `Account` of `const Page = Account`, `account.Page` of a module. */
export const renamed = (value: AnyNode | undefined): string | undefined =>
  value && pathOf(unwrapTs(value))

/**
 * The components that get all props of the component `value`: those it renders with `{...props}`, and those it gives a
 * function that makes a component of them. A `data` after the spread takes the place of the loader's.
 */
export function givesProps(value: AnyNode | undefined, by?: string): Given[] {
  const node = value && unwrapTs(value)
  if (node?.type === 'CallExpression') {
    const callee = asNode(node.callee)
    const maker = by ?? (callee && pathOf(unwrapTs(callee))) ?? ''
    return asNodes(node.arguments).flatMap((arg) => {
      const name = renamed(arg)
      return name === undefined ? givesProps(arg, maker) : [{ name, by: maker }]
    })
  }
  if (!node || !FUNCTIONS.has(node.type)) return []
  const props = nameOf(asNodes(node.params)[0])
  const found: Given[] = []
  const look = (n: AnyNode): void => {
    if (n !== node && props !== undefined && scopeNames(n).includes(props)) return
    if (n.type === 'JSXOpeningElement') {
      const attrs = asNodes(n.attributes)
      const spreads = attrs.map(
        (a) => a.type === 'JSXSpreadAttribute' && nameOf(a.argument) === props,
      )
      const all = spreads.lastIndexOf(true)
      const name = jsxName(n.name)
      const own = attrs.slice(all + 1).some((a) => jsxAttrName(a) === 'data')
      if (all >= 0 && !own && /^[A-Z]|\./.test(name))
        found.push(by === undefined ? { name } : { name, by })
    }
    visit(n, (child) => {
      look(child)
      return false
    })
  }
  if (props !== undefined) look(node)
  return found
}

/** The names a declaration gives a value, each with what it takes: `cart.total` for the `total` of `{ total } = cart`. */
function taken(
  pattern: unknown,
  value: AnyNode | undefined,
): [names: string[], value: AnyNode | undefined][] {
  const to = asNode(pattern)
  if (to?.type !== 'ObjectPattern') return [[patternNames(to, []), value]]
  return asNodes(to.properties).flatMap((p) => {
    if (p.type === 'RestElement') return taken(p, value)
    const { start, end, key: property } = p
    const computed = p.computed === true || nameOf(property) === undefined
    const type = 'MemberExpression'
    return taken(p.value, { type, start, end, object: value, property, computed })
  })
}

/** The names an assignment gives a value: `stores` in `stores.cart = cart`. */
function assigned(left: unknown): string[] {
  const node = asNode(left)
  const to = node && unwrapTs(node)
  return to?.type === 'MemberExpression' ? assigned(to.object) : patternNames(to, [])
}

/**
 * Adds to `into` what `root` uses of its module: what it `declared` and its `imports`. The parameters and locals of
 * `root`, types and JSX tags are left out. What it gives a name of the module (`cart = open()`), that name uses too.
 */
function readUses(
  root: AnyNode,
  into: readonly Set<string>[],
  declared: ReadonlyMap<string, Declared>,
  imports: ReadonlyMap<string, ImportedName>,
): void {
  const used = (node: AnyNode, hidden: ReadonlySet<string>): string | undefined => {
    let root = node
    for (let from = readFrom(node); from; from = readFrom(from)) root = from
    const name = nameOf(root)
    if (name === undefined || hidden.has(name)) return undefined
    // Only an import can be a module, whose members are followed one by one.
    if (imports.has(name)) return pathOf(node)
    return root === node && declared.has(name) ? name : undefined
  }
  const follow = (
    node: AnyNode,
    outer: ReadonlySet<string>,
    into: readonly Set<string>[],
  ): void => {
    if (node.type.startsWith('TS')) {
      // A type does not run. `x as T` and `constructor(private x = 1)` hold an expression that does.
      const value = asNode(node.expression) ?? asNode(node.parameter)
      if (value) follow(value, outer, into)
      return
    }
    const use = used(node, outer)
    if (use !== undefined) {
      for (const uses of into) uses.add(use)
      return
    }
    const own = scopeNames(node).filter((n) => (declared.has(n) || imports.has(n)) && !outer.has(n))
    const hidden = own.length > 0 ? new Set([...outer, ...own]) : outer
    const callee = asNode(node.callee)
    const called = callee && used(unwrapTs(callee), hidden)
    if (called !== undefined) for (const uses of into) uses.add(`${called}()`)
    let given = into
    if (node.type === 'AssignmentExpression') {
      const names = assigned(node.left).filter((n) => !hidden.has(n))
      given = [...into, ...names.flatMap((n) => declared.get(n)?.uses ?? [])]
    }
    visit(node, (child) => {
      // `cart` in `x.cart` and in `{ cart: 1 }` names a property.
      const label = child === node.property || child === node.key || child === node.label
      if (label && !node.computed) return false
      if (node.type === 'VariableDeclarator' && used(unwrapTs(child), hidden) !== undefined) {
        // `const { total } = cart` takes one member of a module, not all of it.
        for (const [, value] of taken(node.id, child)) if (value) follow(value, hidden, into)
      } else follow(child, hidden, child === node.right ? given : into)
      return false
    })
  }
  follow(root, new Set(), into)
}

/** What a module imports, exports and declares, before anybody asks what that uses. */
export function moduleNames(program: Program): Omit<ModuleOutline, 'declared' | 'clientOnly'> & {
  /** The value or the declaration of each name. `default`: a default export that has no name. */
  nodes: ReadonlyMap<string, AnyNode | undefined>
} {
  const imports = new Map<string, ImportedName>()
  const exports = new Map<string, string | ImportedName>()
  const all: string[] = []
  const nodes = new Map<string, AnyNode | undefined>()
  const declare = (stmt: AnyNode): string[] => {
    if (stmt.type === 'VariableDeclaration')
      return asNodes(stmt.declarations).flatMap((d) =>
        taken(d.id, asNode(d.init)).flatMap(([names, value]) => {
          for (const name of names) nodes.set(name, value)
          return names
        }),
      )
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
      const value = unwrapTs(anyNode(stmt.declaration))
      const [name] = declare(value)
      if (name === undefined) nodes.set('default', value)
      exports.set('default', name ?? 'default')
    } else declare(anyNode(stmt))
  }
  // `export default cart` exports `cart`, like `export { cart as default }`.
  const alias = nameOf(nodes.get('default'))
  if (alias !== undefined && (nodes.has(alias) || imports.has(alias))) {
    exports.set('default', alias)
    nodes.delete('default')
  }
  return { imports, exports, all, nodes }
}

/**
 * Reads what following an import needs of a module. `undefined` when it does not parse, or holds an expression too deep
 * to walk (thousands of strings joined with `+`).
 */
export function moduleOutline(file: string, source: string): ModuleOutline | undefined {
  try {
    const { program, errors } = parseSync(file, source)
    if (errors.some((e) => e.severity === 'Error')) return undefined
    const { imports, exports, all, nodes } = moduleNames(program)
    const declared = new Map<string, Declared>()
    const outline = { imports, declared, exports, all, clientOnly: clientOnly(program) }
    // Nobody can ask for a name of a module that exports none, such as a CommonJS bundle.
    if (exports.size === 0 && all.length === 0) return outline
    for (const [name, node] of nodes)
      declared.set(name, {
        uses: new Set(),
        component: /^[A-Z]/.test(name) && !!node && FUNCTIONS.has(unwrapTs(node).type),
        same: renamed(node),
        gives: givesProps(node),
      })
    for (const [name, { uses }] of declared) {
      const node = nodes.get(name)
      if (node) readUses(node, [uses], declared, imports)
    }
    // A statement is nobody's value, but it can give a name one: `stores.cart = cart`.
    for (const stmt of program.body)
      if (stmt.type.endsWith('Statement')) readUses(anyNode(stmt), [], declared, imports)
    return outline
  } catch (e) {
    if (e instanceof RangeError) return undefined
    throw e
  }
}

/** Where a name leads: something of fyrqo's, or a name of an app module (`*`: the module itself). */
type Target =
  | { fyrqo: string; name: string }
  | { fyrqo?: never; file: string; outline: ModuleOutline; name: string }

/** Follows names through the modules of `files`, over imports and re-exports. */
function finder(files: ModuleFiles) {
  /** What each barrel passes on (`export *`). It is asked for every name the app imports through it. */
  const stars = new Map<string, (Target | undefined)[]>()

  const moduleAt = (importer: string, source: string): Target | undefined => {
    if (isFyrqo(source)) return { fyrqo: source, name: '*' }
    const file = files.resolve(source, importer)
    const outline = file === undefined ? undefined : files.read(file)
    return file === undefined || !outline ? undefined : { file, outline, name: '*' }
  }
  /** The export `name` of the module that `importer` calls `source`. `trail`: what was looked at on the way. */
  const find = (
    importer: string,
    { source, name }: ImportedName,
    trail: Set<string>,
  ): Target | undefined => {
    const of = moduleAt(importer, source)
    return of && exported(of, name, trail)
  }
  const exported = (of: Target, name: string, trail: Set<string>): Target | undefined => {
    if (of.fyrqo !== undefined) return { fyrqo: of.fyrqo, name }
    const { file, outline } = of
    if (name === '*') return of
    const own = outline.exports.get(name)
    if (own === undefined && (name === 'default' || outline.all.length === 0)) return undefined
    const at = `${file}\n${name}`
    if (trail.has(at)) return undefined
    trail.add(at)
    if (own !== undefined)
      return typeof own === 'string' ? named(file, outline, own, trail) : find(file, own, trail)
    const passed = stars.get(file) ?? []
    stars.set(file, passed)
    let last: Target | undefined
    for (const [i, source] of outline.all.entries()) {
      const star = passed[i] ?? moduleAt(file, source)
      passed[i] = star
      const found = star && exported(star, name, trail)
      if (found && (found.fyrqo === undefined || usesState(found.fyrqo, name, true))) return found
      // Nobody read fyrqo's module, so another one may be where this name comes from.
      last ??= found
    }
    return last
  }
  /** What `use` (`cart`, `stores.cart.total`) means inside a module: the members of a module, not those of a value. */
  const named = (
    file: string,
    outline: ModuleOutline,
    use: string,
    trail = new Set<string>(),
  ): Target | undefined => {
    const [name = use, ...members] = use.split('.')
    const from = outline.imports.get(name)
    let target: Target | undefined
    if (from) target = find(file, from, trail)
    else if (outline.declared.has(name)) target = { file, outline, name }
    for (const member of members) {
      if (target?.name !== '*') break
      target = exported(target, member, new Set())
    }
    return target
  }
  /** Everything a module has for whoever gets it as a value. */
  const parts = (file: string, outline: ModuleOutline): (Target | undefined)[] => {
    const of = { file, outline, name: '*' }
    return [
      ...[...outline.exports.keys()].map((name) => exported(of, name, new Set())),
      ...outline.all.map((source) => moduleAt(file, source)),
    ]
  }
  return { find, exported, named, parts }
}

/**
 * Where the export `name` of `file` is declared, whatever it is called on the way: that file, and its name there
 * (`default` when it has none). `undefined` when there is no such export, or nobody can read it.
 */
export function findExport(
  files: ModuleFiles,
  file: string,
  name: string,
): { file: string; name: string } | undefined {
  const { exported, named } = finder(files)
  const outline = files.read(file)
  return settled(outline && exported({ file, outline, name: '*' }, name, new Set()), named)
}

type Own = Exclude<Target, { fyrqo: string }>

/** What `target` is when it is only another name for something. */
function settled(
  first: Target | undefined,
  named: ReturnType<typeof finder>['named'],
): Own | undefined {
  let target = first
  let found: Own | undefined
  const seen = new Set<string>()
  while (target && target.fyrqo === undefined && !seen.has(`${target.file}\n${target.name}`)) {
    seen.add(`${target.file}\n${target.name}`)
    found = target
    const same = target.outline.declared.get(target.name)?.same
    target = same === undefined ? undefined : named(target.file, target.outline, same)
  }
  return found
}

/** A component that gets the props of a route file's default export. */
export interface Receiver {
  file: string
  name: string
  /** How it gets them: it is the default export, that renders it with all props, or gives it to the function `by`. */
  how: 'same' | 'props' | 'call'
  by?: string
}

/**
 * The islands that get the props of the default export of `file`: that component itself, or those it gives them to, on
 * through the modules. What an island renders is in the browser with it, so nobody looks further there.
 */
export function receivers(
  files: ModuleFiles,
  file: string,
  isIsland: (file: string, name: string) => boolean,
): Receiver[] {
  const { exported, named } = finder(files)
  const outline = files.read(file)
  const first = outline && exported({ file, outline, name: '*' }, 'default', new Set())
  const queue: { to: Target | undefined; how: Receiver['how']; by?: string }[] = [
    { to: first, how: 'same' },
  ]
  const seen = new Set<string>()
  const found: Receiver[] = []
  // The loop also visits what it adds.
  for (const { to, how, by } of queue) {
    const at = settled(to, named)
    if (!at || seen.has(`${at.file}\n${at.name}`)) continue
    seen.add(`${at.file}\n${at.name}`)
    if (isIsland(at.file, at.name)) {
      found.push({ file: at.file, name: at.name, how, ...(by === undefined ? {} : { by }) })
      continue
    }
    for (const given of at.outline.declared.get(at.name)?.gives ?? []) {
      const maker = by ?? given.by
      queue.push({
        to: named(at.file, at.outline, given.name),
        ...(maker === undefined ? { how: 'props' } : { how: 'call', by: maker }),
      })
    }
  }
  return found
}

/** Follows imports through `files`, with one answer for each export. */
export function reactiveImports(files: ModuleFiles): ReactiveLookup {
  const { find, named, parts } = finder(files)
  const answers = new Map<string, boolean | undefined>()

  const follow = (first: Target): boolean | undefined => {
    let lost = false
    const seen = new Set<string>()
    const queue = [{ target: first, called: true }]
    // The loop also visits what it adds.
    for (const { target, called } of queue) {
      if (target.fyrqo !== undefined) {
        if (usesState(target.fyrqo, target.name, called)) return true
        continue
      }
      const { file, outline, name } = target
      const declared = outline.declared.get(name)
      const at = `${file}\n${name}`
      if (seen.has(at) || (declared?.component && !called)) continue
      seen.add(at)
      if (name === '*')
        for (const part of parts(file, outline))
          if (part) queue.push({ target: part, called: false })
      for (const use of declared?.uses ?? []) {
        const call = use.endsWith('()')
        const path = call ? use.slice(0, -2) : use
        const next = named(file, outline, path)
        if (next) queue.push({ target: next, called: call })
        else lost ||= path.split('.').some(isHookName)
      }
    }
    return lost ? undefined : false
  }

  return (importer, source, name) => {
    // Every module that imports a hook, and by whatever path, gets the one answer.
    const key = `${isFyrqo(source) ? source : files.resolve(source, importer)}\n${name}`
    if (!answers.has(key)) {
      const target = find(importer, { source, name }, new Set())
      answers.set(key, target && follow(target))
    }
    return answers.get(key)
  }
}
