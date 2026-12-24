/**
 * Finds the code that compares the request's path: `ctx.url.pathname.startsWith('/admin')`, `PRIVATE.has(path)`. A
 * page of a translated app has several addresses, as has an endpoint of an API whose version a header may name, and such
 * code sees only the one it names. The build warns when the app's hooks do it (`cli/path-checks.ts`). Code that only reads the path, for a log line say, is not found.
 */
import { parseSync } from 'oxc-parser'
import { type AnyNode, anyNode, asNode, asNodes, unwrapTs, walk } from './ast.ts'
import { nameOf, scopeNames } from './routes.ts'

export interface SourceFile {
  file: string
  source: string
}

export interface PathCheck {
  file: string
  line: number
}

/**
 * How a comparison uses a text: the path is it, starts with it, has it somewhere, or matches it (the source of a regular
 * expression). `constant`: the text has a name, which any comparison may use.
 */
export type Comparison = 'whole' | 'start' | 'part' | 'pattern' | 'constant'

/** Whether something has several addresses of which only some pass a comparison with `text`. */
export type HasOthers = (text: string, how: Comparison) => boolean

/** What a value holds: the request's URL, its path (or a part of the path), or anything else. */
type Kind = 'url' | 'path' | undefined

interface Scope {
  names: Map<string, Kind>
  /** The constants among them that hold no page's address. */
  others: Set<string>
  /** Those that are a table by address. */
  tables: Set<string>
  outer?: Scope
}

interface File {
  hasOthers: HasOthers
  /** What the app's functions get, in every file: their arguments by the function's name. */
  args: Map<string, Kind[]>
  /** Local name → the name its module exports. */
  imports: Map<string, string>
  /** Functions written as `const name = () => {}`. */
  named: Map<AnyNode, string>
  found: AnyNode[]
}

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])
const EQUALITY = new Set(['===', '!==', '==', '!='])
/** Methods that give another part or spelling of a path. */
const PARTS = new Set(
  'at concat filter join normalize pop replace replaceAll shift slice split substring toLowerCase toString trim'.split(
    ' ',
  ),
)
const DECODERS = new Set(['decodeURI', 'decodeURIComponent', 'String'])
/** `path.startsWith(x)`, and `x.test(path)`. */
const ON_PATH = new Set(['endsWith', 'includes', 'indexOf', 'match', 'search', 'startsWith'])
const WITH_PATH = new Set(['exec', 'has', 'includes', 'indexOf', 'test'])
/** What asks a table for an address: `RULES.get(path)`, `ADMIN.test(ctx.url)`. */
const IN_TABLE = new Set(['exec', 'get', 'has', 'test'])

/** An expression without its TypeScript wrappers and `?.` chain. */
function plain(value: unknown): AnyNode | undefined {
  const node = asNode(value)
  if (!node) return undefined
  const e = unwrapTs(node)
  return e.type === 'ChainExpression' ? plain(e.expression) : e
}

const property = (member: AnyNode): string | undefined =>
  member.computed ? undefined : nameOf(member.property)

function scopeOf(name: string, scope: Scope): Scope | undefined {
  for (let s: Scope | undefined = scope; s; s = s.outer) if (s.names.has(name)) return s
  return undefined
}

function kindOf(value: unknown, scope: Scope): Kind {
  const e = plain(value)
  const kind = (v: unknown): Kind => kindOf(v, scope)
  switch (e?.type) {
    case 'Identifier': {
      const name = nameOf(e) ?? ''
      const own = scopeOf(name, scope)
      return own ? own.names.get(name) : name === 'url' ? 'url' : undefined
    }
    case 'MemberExpression': {
      const of = kind(e.object)
      if (of === 'path') return e.computed ? 'path' : undefined
      const name = property(e)
      if (name === 'url' || (of === 'url' && name === 'href')) return 'url'
      return of === 'url' && name === 'pathname' ? 'path' : undefined
    }
    case 'NewExpression':
      return nameOf(e.callee) === 'URL' ? kind(asNodes(e.arguments)[0]) : undefined
    case 'CallExpression': {
      const callee = plain(e.callee)
      if (callee?.type === 'MemberExpression')
        return PARTS.has(property(callee) ?? '') && kind(callee.object) === 'path'
          ? 'path'
          : undefined
      // What the app's own function makes of a path is its own: it may well take the locale off.
      return DECODERS.has(nameOf(callee) ?? '') ? kind(asNodes(e.arguments)[0]) : undefined
    }
    case 'TemplateLiteral':
      return asNodes(e.expressions).some((x) => kind(x) === 'path') ? 'path' : undefined
    case 'BinaryExpression':
      return e.operator === '+' && (kind(e.left) === 'path' || kind(e.right) === 'path')
        ? 'path'
        : undefined
    case 'LogicalExpression':
      return kind(e.left) ?? kind(e.right)
    case 'ConditionalExpression':
      return kind(e.consequent) ?? kind(e.alternate)
    default:
      return undefined
  }
}

/** Gives the names of a pattern what they hold: `path`, `{ pathname }`, `{ url: { pathname } }`, `[, section]`. */
function bind(pattern: unknown, kind: Kind, scope: Scope): void {
  const p = asNode(pattern)
  const name = nameOf(p)
  if (name) (scopeOf(name, scope) ?? scope).names.set(name, kind)
  else if (p?.type === 'AssignmentPattern') bind(p.left, kind, scope)
  else if (p?.type === 'ArrayPattern') for (const e of asNodes(p.elements)) bind(e, kind, scope)
  else if (p?.type === 'ObjectPattern')
    for (const prop of asNodes(p.properties)) {
      const key = nameOf(prop.key)
      const path = kind === 'url' && key === 'pathname' ? 'path' : undefined
      bind(prop.value, key === 'url' ? 'url' : path, scope)
    }
}

/**
 * Whether what a path is compared with can name a page: `'/admin'`, a list that has it, or a variable, not `'/'`,
 * `'.png'`, `'/_x'`, or an address that is the only one. A constant names what it holds.
 */
function namesPage(value: unknown, scope: Scope, file: File, how: Comparison): boolean {
  const e = plain(value)
  const name = nameOf(e)
  if (name) return name !== 'undefined' && !scopeOf(name, scope)?.others.has(name)
  const isSet = e?.type === 'NewExpression' && nameOf(e.callee) === 'Set'
  const list = isSet ? plain(asNodes(e.arguments)[0]) : e
  const entries = list?.type === 'ArrayExpression' ? asNodes(list.elements) : []
  // An empty list is filled later, with who knows what.
  if (entries.length) return entries.some((entry) => isPage(entry, scope, file, how))
  if (e?.type !== 'Literal') return e !== undefined
  const pattern: unknown = typeof e.regex === 'object' && e.regex && Reflect.get(e.regex, 'pattern')
  if (typeof pattern === 'string')
    return (
      !pattern.startsWith('\\.') &&
      /[a-z]/i.test(pattern.replace(/\\./g, '')) &&
      file.hasOthers(pattern, 'pattern')
    )
  return (
    typeof e.value === 'string' && /^\/*[\p{L}\p{N}]/u.test(e.value) && file.hasOthers(e.value, how)
  )
}

/** The same for a whole address. `'/'` is one, and the home page has others too: `/es`. */
const isPage = (value: unknown, scope: Scope, file: File, how: Comparison = 'whole'): boolean =>
  plain(value)?.value === '/' ? file.hasOthers('/', 'whole') : namesPage(value, scope, file, how)

/** `{ '/admin': … }`, `new Map([['/admin', …]])`, a `URLPattern`, or a constant that is one. */
function isTable(value: unknown, scope: Scope, file: File): boolean {
  const e = plain(value)
  const name = nameOf(e)
  if (name) return scopeOf(name, scope)?.tables.has(name) ?? false
  if (e?.type === 'ObjectExpression')
    return asNodes(e.properties).some(
      ({ key, computed }) =>
        (computed || asNode(key)?.type === 'Literal') && isPage(key, scope, file),
    )
  const made = e?.type === 'NewExpression' ? nameOf(e.callee) : undefined
  if (made !== 'Map') return made === 'URLPattern'
  return asNodes(plain(asNodes(e?.arguments)[0])?.elements).some((entry) =>
    isPage(asNodes(entry.elements)[0], scope, file),
  )
}

function isCheck(node: AnyNode, scope: Scope, file: File): boolean {
  const isPath = (v: unknown): boolean => kindOf(v, scope) === 'path'
  if (node.type === 'MemberExpression')
    return node.computed === true && isPath(node.property) && isTable(node.object, scope, file)
  if (node.type === 'SwitchStatement')
    return isPath(node.discriminant) && asNodes(node.cases).some((c) => isPage(c.test, scope, file))
  if (node.type === 'BinaryExpression') {
    if (node.operator === 'in') return isPath(node.left)
    if (!EQUALITY.has(String(node.operator)) || isPath(node.left) === isPath(node.right))
      return false
    return isPage(isPath(node.left) ? node.right : node.left, scope, file)
  }
  const callee = node.type === 'CallExpression' ? plain(node.callee) : undefined
  if (callee?.type !== 'MemberExpression') return false
  const method = property(callee) ?? ''
  const [first] = asNodes(node.arguments)
  const text = plain(first)?.value
  // `url.href.includes('/admin')`: the only string that a URL gives as it is.
  if (kindOf(callee.object, scope) === 'url' && !(typeof text === 'string' && text[0] === '/'))
    return false
  if (kindOf(callee.object, scope))
    return (
      ON_PATH.has(method) &&
      namesPage(first, scope, file, method === 'startsWith' ? 'start' : 'part')
    )
  if (IN_TABLE.has(method) && isTable(callee.object, scope, file))
    return [first, ...asNodes(plain(first)?.properties).map((p) => p.value)].some((v) =>
      kindOf(v, scope),
    )
  return WITH_PATH.has(method) && isPath(first) && namesPage(callee.object, scope, file, 'whole')
}

/** Notes what a node gives to names and to the app's functions, before its children are read. */
function learn(node: AnyNode, scope: Scope, file: File): void {
  if (node.type === 'VariableDeclaration') {
    for (const { id, init: value } of asNodes(node.declarations)) {
      const init = plain(value)
      const name = nameOf(id)
      bind(id, kindOf(init, scope), scope)
      if (!init || !name) continue
      if (FUNCTIONS.has(init.type)) file.named.set(init, name)
      else if (node.kind === 'const') {
        const own = scopeOf(name, scope) ?? scope
        if (!isPage(init, scope, file, 'constant')) own.others.add(name)
        if (isTable(init, scope, file)) own.tables.add(name)
      }
    }
  } else if (node.type === 'AssignmentExpression') {
    const kind = kindOf(node.right, scope)
    if (kind) bind(node.left, kind, scope)
  } else if (node.type === 'CallExpression') {
    const local = nameOf(plain(node.callee))
    if (!local) return
    const name = file.imports.get(local) ?? local
    const known = file.args.get(name) ?? []
    const kinds = asNodes(node.arguments).map((arg, i) => kindOf(arg, scope) ?? known[i])
    if (kinds.some(Boolean)) file.args.set(name, kinds)
  }
}

/** The scope a node opens: a function's parameters hold what its callers pass. */
function enter(node: AnyNode, outer: Scope, file: File): Scope {
  const names = scopeNames(node)
  if (!names.length) return outer
  const known = new Map(names.map((name): [string, Kind] => [name, undefined]))
  const scope: Scope = { names: known, others: new Set(), tables: new Set(), outer }
  if (!FUNCTIONS.has(node.type)) return scope
  const kinds = file.args.get(file.named.get(node) ?? nameOf(node.id) ?? '')
  for (const [i, param] of asNodes(node.params).entries())
    bind(param, kinds?.[i] ?? (nameOf(param) === 'url' ? 'url' : undefined), scope)
  return scope
}

function read(node: AnyNode, outer: Scope, file: File): void {
  const scope = enter(node, outer, file)
  learn(node, scope, file)
  if (isCheck(node, scope, file)) file.found.push(node)
  walk(node, (child) => {
    read(child, scope, file)
    return false
  })
}

/** Local name → exported name of a module's imports. */
function importedNames(program: AnyNode): Map<string, string> {
  const names = new Map<string, string>()
  for (const stmt of asNodes(program.body))
    if (stmt.type === 'ImportDeclaration')
      for (const spec of asNodes(stmt.specifiers)) {
        const local = nameOf(spec.local)
        const imported = nameOf(spec.imported)
        if (local && imported) names.set(local, imported)
      }
  return names
}

/**
 * The comparisons of the request's path in `files`, the modules of one app that import each other. `hasOthers` leaves out
 * those with a text that decides alike for every address of a page. What is compared may be known only when the app runs:
 * such a comparison counts.
 */
export function pathChecks(files: SourceFile[], hasOthers: HasOthers = () => true): PathCheck[] {
  const args = new Map<string, Kind[]>()
  const programs = new Map<string, AnyNode>()
  /** Most modules never see the path: they neither read it nor hold a function that gets it. */
  const sees = (source: string): boolean =>
    /pathname|href|URLPattern/.test(source) ||
    [...args.keys()].some((name) => source.includes(name))
  // A function gets the path from a caller that may stand in a later file: read again until nothing new is known.
  for (;;) {
    const known = args.size
    const checks = new Map<string, PathCheck>()
    for (const { file, source } of files) {
      if (!sees(source)) continue
      const program = programs.get(file) ?? anyNode(parseSync(file, source).program)
      programs.set(file, program)
      const found: AnyNode[] = []
      const imports = importedNames(program)
      const scope: Scope = { names: new Map(), others: new Set(), tables: new Set() }
      read(program, scope, { hasOthers, args, imports, named: new Map(), found })
      for (const { start } of found) {
        const line = source.slice(0, start).split('\n').length
        checks.set(`${file}:${line}`, { file, line })
      }
    }
    if (args.size === known) return [...checks.values()]
  }
}
