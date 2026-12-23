/**
 * A module's top level in parts: what each import, declaration and statement binds and uses, by name, nested scopes
 * respected. A build takes a piece of a module with what it needs and nothing else: the browser build a page file's
 * islands (`./server-exports.ts`), the server build the `plugins` of `fyrqo.config.ts` (`../cli/plugin-source.ts`).
 * What a part changes when it runs is in `./effects.ts`.
 */
import type { Program } from 'oxc-parser'
import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from './ast.ts'
import { propertyName } from './env.ts'
import { FUNCTIONS, nameOf, patternNames, scopeNames, varNames } from './routes.ts'

/** A piece of a module that stays or goes as a whole. */
export interface ModulePart {
  /** `export`: an export list, `export * from`, or a default export without a name. */
  kind: 'import' | 'declaration' | 'statement' | 'export'
  /** The import specifier, the declarator, the function, class or enum, or the statement itself. */
  node: AnyNode
  /** The top-level statement it is in. */
  statement: AnyNode
  /** The names it binds. */
  names: readonly string[]
  /** The names it uses that something outside it binds, and what it reads of the environment: see `ENV`. */
  uses: ReadonlySet<string>
}

/** The environment as a name others can use and change: this one for the whole, `process.env.PORT` for a variable. */
export const ENV = 'process.env'

type Names = ReadonlySet<string>
const NONE: Names = new Set()
const words = (text: string): Names => new Set(text.split(' '))

/** What only the type checker reads. */
const TYPES = words(
  'typeAnnotation typeParameters typeArguments returnType superTypeArguments implements',
)
const TYPE_STATEMENTS = words('TSInterfaceDeclaration TSTypeAliasDeclaration TSDeclareFunction')
const NAMED = words(
  'FunctionDeclaration ClassDeclaration TSEnumDeclaration TSModuleDeclaration TSImportEqualsDeclaration',
)
const ACTING = words('AssignmentExpression UpdateExpression ImportExpression')
/** A key whose identifiers are names, not references: a property's, a label's, an attribute's, an enum member's. */
const onlyName = (node: AnyNode, key: string): boolean =>
  key === 'label' ||
  (node.computed !== true && (key === 'key' || key === 'property')) ||
  (node.type === 'JSXAttribute' && key === 'name') ||
  (node.type === 'TSEnumMember' && key === 'id')

/** The code directly in `node`: no types, and no names of properties. */
export function codeIn(node: AnyNode): AnyNode[] {
  const out: AnyNode[] = []
  for (const key in node) {
    if (key === 'parent' || TYPES.has(key) || onlyName(node, key)) continue
    const value = node[key]
    if (isNode(value)) out.push(value)
    else if (Array.isArray(value)) out.push(...value.filter(isNode))
  }
  return out
}

/** Visits the code of `node`, outermost first, with the names bound around each node. `false`: not into it. */
export function walkCode(
  node: AnyNode,
  visit: (node: AnyNode, bound: Names, parent: AnyNode | undefined) => boolean | undefined,
  bound: Names = NONE,
  parent?: AnyNode,
): void {
  if (visit(node, bound, parent) === false) return
  const own = scopeNames(node)
  const inner = own.length > 0 ? new Set([...bound, ...own]) : bound
  for (const child of codeIn(node)) walkCode(child, visit, inner, node)
}

/** The name an identifier refers to: `a`, `<List>`, the `ns` of `<ns.List>`. The name of an HTML tag refers to none. */
function reference(node: AnyNode, parent: AnyNode | undefined): string | undefined {
  if (node.type !== 'JSXIdentifier') return nameOf(node)
  const name = typeof node.name === 'string' ? node.name : ''
  return parent?.type === 'JSXMemberExpression' || !/^[a-z]/.test(name) ? name : undefined
}

/** Whether `node` is the environment: `process.env`, `import.meta.env` or `Bun.env`. */
export function isEnv(node: AnyNode): boolean {
  const object = node.type === 'MemberExpression' ? asNode(node.object) : undefined
  const owner = object && unwrapTs(object)
  if (!owner || propertyName(node) !== 'env') return false
  return owner.type === 'MetaProperty' || /^(process|Bun)$/.test(nameOf(owner) ?? '')
}

/** What a node names of the environment: `process.env.PORT`, or `ENV` for all of it. */
export function variable(node: AnyNode): string | undefined {
  if (isEnv(node)) return ENV
  const object = node.type === 'MemberExpression' ? asNode(node.object) : undefined
  if (!object || !isEnv(unwrapTs(object))) return undefined
  const name = propertyName(node)
  return name ? `${ENV}.${name}` : ENV
}

/** The names `node` uses that something outside it binds, and what it reads of the environment. */
export function usedNames(node: AnyNode): Set<string> {
  const out = new Set<string>()
  walkCode(node, (n, bound, parent) => {
    const name = reference(n, parent)
    if (name && !bound.has(name)) out.add(name)
    const read = variable(n)
    if (read && !(parent && variable(parent))) out.add(read)
    return undefined
  })
  return out
}

/** A call: `f(a)`, `new F(a)` or a tagged template. */
export function callOf(node: AnyNode): { callee: AnyNode; args: AnyNode[] } | undefined {
  if (node.type === 'TaggedTemplateExpression') {
    const tag = asNode(node.tag)
    return tag && { callee: unwrapTs(tag), args: asNodes(asNode(node.quasi)?.expressions) }
  }
  const callee = /^(Call|New)Expression$/.test(node.type) ? asNode(node.callee) : undefined
  return callee && { callee: unwrapTs(callee), args: asNodes(node.arguments) }
}

/** The top level of a module. Types are left out: nothing needs them when the code runs. */
export function moduleParts(program: Program): ModulePart[] {
  const parts: ModulePart[] = []
  for (const statement of asNodes(program.body)) {
    const add = (kind: ModulePart['kind'], node: AnyNode, names: readonly string[]): void => {
      parts.push({ kind, node, statement, names, uses: kind === 'import' ? NONE : usedNames(node) })
    }
    if (statement.type === 'ImportDeclaration') {
      if (statement.importKind === 'type') continue
      for (const s of asNodes(statement.specifiers))
        if (s.importKind !== 'type') add('import', s, [nameOf(s.local) ?? ''])
      continue
    }
    const exported = statement.type.startsWith('Export')
    const node = (exported && asNode(statement.declaration)) || statement
    if (TYPE_STATEMENTS.has(node.type) || node.declare === true) continue
    const name = NAMED.has(node.type) ? nameOf(node.id) : undefined
    if (name) add('declaration', node, [name])
    else if (node.type === 'VariableDeclaration')
      for (const d of asNodes(node.declarations)) add('declaration', d, patternNames(d.id, []))
    else if (exported) add('export', statement, [])
    else add('statement', statement, varNames(statement, []))
  }
  return parts
}

/** Whether `node` itself assigns, loads a module or takes a field away. */
export const isActing = (node: AnyNode): boolean =>
  ACTING.has(node.type) || node.operator === 'delete'

/** Whether running `node` does more than make a value: it calls something, or assigns. */
export function acts(node: AnyNode): boolean {
  let found = false
  walkCode(node, (n) => {
    // What a function does happens when it is called.
    if (found || FUNCTIONS.has(n.type)) return false
    found = callOf(n) !== undefined || isActing(n)
    return undefined
  })
  return found
}

/** Why a part goes along: `name`, which `by` uses (none: the caller asked for it). `changes`: the part changes it. */
export interface Reason {
  name: string
  by: ModulePart | undefined
  changes: boolean
}

/** What wakes a part that touches a thing: that thing, and for the environment also its whole or any variable. */
function* wakes(thing: string): Generator<string> {
  yield thing
  if (thing === ENV) yield `${ENV}.*`
  else if (thing.startsWith(`${ENV}.`)) yield ENV
}

/**
 * The parts that code using the names `roots` needs: what binds them, and what these use in turn. `brings` is the
 * caller's rule for what nothing names, such as a statement: a part goes along when one of these things is needed.
 * `behind`: the things a needed name leads to, in other files.
 */
export function neededParts(
  parts: readonly ModulePart[],
  roots: Iterable<string>,
  brings: (part: ModulePart) => Iterable<string> = () => NONE,
  behind: (name: string) => Iterable<string> = (name) => [name],
): Map<ModulePart, Reason> {
  const kept = new Map<ModulePart, Reason>()
  const waiting = new Map<string, { part: ModulePart; changes: boolean }[]>()
  const wait = (name: string, part: ModulePart, changes: boolean): void => {
    const all = waiting.get(name)
    if (all) all.push({ part, changes })
    else waiting.set(name, [{ part, changes }])
  }
  for (const part of parts) {
    for (const name of part.names) wait(name, part, false)
    for (const thing of brings(part)) for (const name of wakes(thing)) wait(name, part, true)
  }
  const asked = [...roots].map((name): Omit<Reason, 'changes'> => ({ name, by: undefined }))
  const seen = new Set<string>()
  // Grows while it is walked.
  for (const { name, by } of asked) {
    if (seen.has(name)) continue
    seen.add(name)
    const things = new Set([name, ...behind(name)])
    if ([...things].some((thing) => thing.startsWith(`${ENV}.`))) things.add(`${ENV}.*`)
    for (const thing of things)
      for (const { part, changes } of waiting.get(thing) ?? []) {
        const known = kept.get(part)
        // That other code uses its name says more than that it changes something.
        if (known && !changes && by !== part) known.changes = false
        if (known) continue
        kept.set(part, { name: thing, by, changes })
        for (const next of [...part.names, ...part.uses]) asked.push({ name: next, by: part })
      }
  }
  return kept
}
