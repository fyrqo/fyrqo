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

/** A text that the path is compared with, and how. */
export interface Compared {
  text: string
  how: Comparison
}

/**
 * Whether something has several addresses of which only some pass a comparison with `text`. `beside`: the other texts that
 * count like it, as in a list (`['/admin', '/v1/admin'].includes(path)`) or in `path === '/admin' || path === '/v1/admin'`.
 */
export type HasOthers = (text: string, how: Comparison, beside: readonly Compared[]) => boolean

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
  /** For a comparison that stands beside others: what those compare the path with. */
  beside: Map<AnyNode, Compared[]>
  /** For a function that gets each item of a list, `LIST.some((p) => …)`: the list. */
  items: Map<AnyNode, AnyNode>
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
/** Methods that ask a function about each item of a list. */
const OF_LIST = new Set(['every', 'filter', 'find', 'some'])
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

/** `section` of `section + '/'` and of `${section}/`, which stands for what is below it. */
function withoutSlash(e: AnyNode | undefined): AnyNode | undefined {
  if (e?.type === 'BinaryExpression')
    return e.operator === '+' && plain(e.right)?.value === '/' ? plain(e.left) : e
  const [of, more] = e?.type === 'TemplateLiteral' ? asNodes(e.expressions) : []
  const around = asNodes(e?.quasis).map((q) => Reflect.get(Object(q.value), 'cooked'))
  return of && !more && around.join('') === '/' && around[1] === '/' ? plain(of) : e
}

/** The entries of `['/a', '/b']` and of `new Set(['/a', '/b'])`. */
function entriesOf(e: AnyNode | undefined): AnyNode[] {
  const isSet = e?.type === 'NewExpression' && nameOf(e.callee) === 'Set'
  const list = isSet ? plain(asNodes(e.arguments)[0]) : e
  return list?.type === 'ArrayExpression' ? asNodes(list.elements) : []
}

/** The source of a regular expression. */
function patternOf(e: AnyNode | undefined): string | undefined {
  const source: unknown =
    typeof e?.regex === 'object' && e.regex ? Reflect.get(e.regex, 'pattern') : undefined
  return typeof source === 'string' ? source : undefined
}

/** The texts in what a path is compared with: its own, or those of a list. */
function textsIn(value: unknown, how: Comparison): Compared[] {
  const e = plain(value)
  const pattern = patternOf(e)
  if (pattern !== undefined) return [{ text: pattern, how: 'pattern' }]
  if (typeof e?.value === 'string') return [{ text: e.value, how }]
  return entriesOf(e).flatMap((entry) => textsIn(entry, how))
}

/** What stands for one of `values`: the texts of all others. */
const others = (values: readonly unknown[], one: unknown, how: Comparison): Compared[] =>
  values.flatMap((v) => (v === one ? [] : textsIn(v, how)))

/**
 * Whether what a path is compared with can name a page: `'/admin'`, a list that has it, or a variable, not `'/'`,
 * `'.png'`, `'/_x'`, or an address that is the only one. A constant names what it holds.
 */
function namesPage(
  value: unknown,
  scope: Scope,
  file: File,
  how: Comparison,
  beside: readonly Compared[] = [],
): boolean {
  const e = plain(value)
  const name = nameOf(withoutSlash(e))
  if (name) return name !== 'undefined' && !scopeOf(name, scope)?.others.has(name)
  const entries = entriesOf(e)
  // An empty list is filled later, with who knows what.
  if (entries.length)
    return entries.some((entry) =>
      isPage(entry, scope, file, how, [...beside, ...others(entries, entry, how)]),
    )
  if (e?.type !== 'Literal') return e !== undefined
  const pattern = patternOf(e)
  if (pattern !== undefined)
    return (
      !pattern.startsWith('\\.') &&
      /[a-z]/i.test(pattern.replace(/\\./g, '')) &&
      file.hasOthers(pattern, 'pattern', beside)
    )
  return (
    typeof e.value === 'string' &&
    /^\/*[\p{L}\p{N}]/u.test(e.value) &&
    file.hasOthers(e.value, how, beside)
  )
}

/** The same for a whole address. `'/'` is one, and the home page has others too: `/es`. */
const isPage = (
  value: unknown,
  scope: Scope,
  file: File,
  how: Comparison = 'whole',
  beside: readonly Compared[] = [],
): boolean =>
  plain(value)?.value === '/'
    ? file.hasOthers('/', 'whole', beside)
    : namesPage(value, scope, file, how, beside)

/** Whether one of `values`, which count alike, is the address of a page. */
const somePage = (values: readonly unknown[], scope: Scope, file: File): boolean =>
  values.some((v) => isPage(v, scope, file, 'whole', others(values, v, 'whole')))

/** `{ '/admin': … }`, `new Map([['/admin', …]])`, a `URLPattern`, or a constant that is one. */
function isTable(value: unknown, scope: Scope, file: File): boolean {
  const e = plain(value)
  const name = nameOf(e)
  if (name) return scopeOf(name, scope)?.tables.has(name) ?? false
  if (e?.type === 'ObjectExpression')
    return somePage(
      asNodes(e.properties)
        .filter(({ key, computed }) => computed || asNode(key)?.type === 'Literal')
        .map(({ key }) => key),
      scope,
      file,
    )
  const made = e?.type === 'NewExpression' ? nameOf(e.callee) : undefined
  if (made !== 'Map') return made === 'URLPattern'
  const entries = asNodes(plain(asNodes(e?.arguments)[0])?.elements)
  return somePage(
    entries.map((entry) => asNodes(entry.elements)[0]),
    scope,
    file,
  )
}

/** The path compared with a value: `path === '/admin'`, `path.startsWith('/admin')`, `PRIVATE.includes(path)`. */
function comparison(
  node: AnyNode,
  scope: Scope,
): { value: unknown; how: Comparison; whole?: true } | undefined {
  const isPath = (v: unknown): boolean => kindOf(v, scope) === 'path'
  if (node.type === 'BinaryExpression') {
    if (!EQUALITY.has(String(node.operator)) || isPath(node.left) === isPath(node.right))
      return undefined
    return { value: isPath(node.left) ? node.right : node.left, how: 'whole', whole: true }
  }
  const callee = node.type === 'CallExpression' ? plain(node.callee) : undefined
  if (callee?.type !== 'MemberExpression') return undefined
  const method = property(callee) ?? ''
  const [first] = asNodes(node.arguments)
  const on = kindOf(callee.object, scope)
  if (on) {
    const text = plain(first)?.value
    // `url.href.includes('/admin')`: the only string that a URL gives as it is.
    const reads = on === 'path' || (typeof text === 'string' && text[0] === '/')
    return reads && ON_PATH.has(method)
      ? { value: first, how: method === 'startsWith' ? 'start' : 'part' }
      : undefined
  }
  return WITH_PATH.has(method) && isPath(first) ? { value: callee.object, how: 'whole' } : undefined
}

/** `node` without the `!` before it, and whether it asks for a path that is not the one compared. */
function asked(value: unknown): { node: AnyNode | undefined; not: boolean } {
  const node = plain(value)
  if (node?.type === 'UnaryExpression' && node.operator === '!') {
    const inner = asked(node.argument)
    return { node: inner.node, not: !inner.not }
  }
  return { node, not: node?.type === 'BinaryExpression' && String(node.operator)[0] === '!' }
}

/** Notes the comparisons of `a || b || c`, one of which is enough, and those of `!a && !b`, which is the same. */
function compareTogether(node: AnyNode, scope: Scope, file: File): void {
  const parts = (value: unknown): unknown[] => {
    const e = plain(value)
    return e?.type === 'LogicalExpression' && e.operator === node.operator
      ? [...parts(e.left), ...parts(e.right)]
      : [value]
  }
  const together = parts(node).flatMap((part) => {
    const { node: at, not } = asked(part)
    const with_ = at && not === (node.operator === '&&') ? comparison(at, scope) : undefined
    return at && with_ ? [{ at, texts: textsIn(with_.value, with_.how) }] : []
  })
  // An inner part of the chain has been noted with all of it.
  for (const one of together)
    if (!file.beside.has(one.at))
      file.beside.set(
        one.at,
        together.flatMap((other) => (other === one ? [] : other.texts)),
      )
}

function isCheck(node: AnyNode, scope: Scope, file: File): boolean {
  const isPath = (v: unknown): boolean => kindOf(v, scope) === 'path'
  if (node.type === 'MemberExpression')
    return node.computed === true && isPath(node.property) && isTable(node.object, scope, file)
  if (node.type === 'SwitchStatement')
    return (
      isPath(node.discriminant) &&
      somePage(
        asNodes(node.cases).map((c) => c.test),
        scope,
        file,
      )
    )
  if (node.type === 'BinaryExpression' && node.operator === 'in') return isPath(node.left)
  const compared = comparison(node, scope)
  if (compared) {
    const names = compared.whole ? isPage : namesPage
    if (names(compared.value, scope, file, compared.how, file.beside.get(node))) return true
  }
  const callee = node.type === 'CallExpression' ? plain(node.callee) : undefined
  if (callee?.type !== 'MemberExpression') return false
  if (kindOf(callee.object, scope) || !IN_TABLE.has(property(callee) ?? '')) return false
  const [first] = asNodes(node.arguments)
  return (
    isTable(callee.object, scope, file) &&
    [first, ...asNodes(plain(first)?.properties).map((p) => p.value)].some((v) => kindOf(v, scope))
  )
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
    const callee = plain(node.callee)
    const each = asNodes(node.arguments)[0]
    const list = asNode(callee?.object)
    if (each && list && FUNCTIONS.has(each.type) && OF_LIST.has(property(callee ?? each) ?? ''))
      file.items.set(each, list)
    const local = nameOf(callee)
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
  const list = file.items.get(node)
  const item = nameOf(asNodes(node.params)[0])
  if (list && item && !namesPage(list, outer, file, 'constant')) scope.others.add(item)
  return scope
}

function read(node: AnyNode, outer: Scope, file: File): void {
  const scope = enter(node, outer, file)
  learn(node, scope, file)
  if (node.type === 'LogicalExpression') compareTogether(node, scope, file)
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
      const notes = { named: new Map(), beside: new Map(), items: new Map() }
      read(program, scope, { hasOthers, args, imports, ...notes, found })
      for (const { start } of found) {
        const line = source.slice(0, start).split('\n').length
        checks.set(`${file}:${line}`, { file, line })
      }
    }
    if (args.size === known) return [...checks.values()]
  }
}
