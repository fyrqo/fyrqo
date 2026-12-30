/** What the JavaScript beside a Rust program can use, and what of a request the loaders of a route share there. */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { propertyName } from '../env.ts'
import { callOf, walkCode } from '../module-parts.ts'
import { nameOf } from '../routes.ts'
import type { Node } from './emit.ts'
import type { ModuleScan } from './module.ts'
import type { Exported } from './reexports.ts'

/** What a piece of code may use of Fyrqo: what needs no request and no running server. */
const WITHOUT_REQUEST: ReadonlyMap<string, readonly string[]> = new Map([
  ['fyrqo', ['href']],
  ['fyrqo/server', ['error', 'notFound', 'redirect', 'sleep']],
])

/** What a whole route may use: it has its request, and the program behind it. */
const WITH_REQUEST: ReadonlyMap<string, readonly string[]> = new Map([
  ['fyrqo', ['href']],
  [
    'fyrqo/server',
    [
      ...['defer', 'error', 'HttpError', 'json', 'notFound', 'redirect', 'sleep'],
      ...['endSessions', 'fetchPublic', 'revalidatePath', 'revalidateTag'],
      ...['sign', 'verifyWebhook'],
    ],
  ],
  ['fyrqo/openapi', ['file', 'paginate', 'Problem', 'problem', 'stream']],
])

export const FRAMEWORK = /^(@?fyrqo(\/|$)|rust:)/
/** A path of the app that names no module (an image, a file that isn't there), or an alias, which may name one. */
const UNKNOWN = /^([./#~$]|@\/)/

/** Why the JavaScript can't use what a name stands for, or `undefined` where it can. */
export function missing(from: Exported, route: boolean): string | undefined {
  if (from.module) {
    const code = codeOf(from.module, from.local)
    return code && hasJsx(code)
      ? `\`${from.local}\` makes HTML. Let it give the data, and make the HTML where it is used.`
      : undefined
  }
  const { source, imported } = from
  const name = `\`${imported}\` of "${source}"`
  if (FRAMEWORK.test(source)) {
    if (source === 'fyrqo/schema') return undefined
    if (route)
      return WITH_REQUEST.get(source)?.includes(imported)
        ? undefined
        : `${name} works in the program only.`
    return WITHOUT_REQUEST.get(source)?.includes(imported)
      ? undefined
      : `${name} needs the request or the server. Pass on what it gives.`
  }
  return UNKNOWN.test(source) && !/^\..*\.json$/.test(source)
    ? `${name} is no module that it can load.`
    : undefined
}

/** The code of a declaration: a function, or what a constant is made with. */
export function codeOf(scan: ModuleScan, name: string): Node | undefined {
  const decl = scan.locals.get(name)
  return decl?.fn ?? decl?.whole ?? decl?.init ?? undefined
}

export function hasJsx(code: Node): boolean {
  let found = false
  walkCode(code, (node) => {
    if (/^JSX(Element|Fragment)$/.test(node.type)) found = true
    return found ? false : undefined
  })
  return found
}

/** The object of a member: `ctx.db` of `ctx.db.query`. */
const objectOf = (node: AnyNode): AnyNode | undefined => {
  const object = node.type === 'MemberExpression' ? asNode(node.object) : undefined
  return object && unwrapTs(object)
}

/** Whether `code` begins a transaction of the program's database: `ctx.db.transaction`, `ctx.dbs.stats.transaction`. */
export function takesTransaction(code: Node): boolean {
  let found = false
  walkCode(code, (node) => {
    const store = propertyName(node) === 'transaction' ? objectOf(node) : undefined
    if (!store) return found ? false : undefined
    const owner = objectOf(store)
    if (fieldOf(store) === 'db' || (owner && fieldOf(owner) === 'dbs')) found = true
    return found ? false : undefined
  })
  return found
}

/** The name a value has: `locals` of `ctx.locals`, and of a `locals` that was taken out of it. */
const fieldOf = (node: AnyNode): string | undefined =>
  node.type === 'MemberExpression' ? propertyName(node) : nameOf(node)

/** What the loaders of a route share of its request, and each can change. */
const SHARED = ['locals', 'session', 'cookies'] as const
type Shared = (typeof SHARED)[number]
/** The methods that only read. Any other call may change what it is called on. */
const READING: Record<Shared, RegExp> = {
  locals:
    /^(at|concat|endsWith|entries|every|filter|find|findIndex|flat|flatMap|forEach|get|has|includes|indexOf|join|keys|map|reduce|slice|some|startsWith|toLowerCase|toString|toUpperCase|trim|values)$/,
  session: /^(get|has|authAge)$/,
  cookies: /^(get|getAll)$/,
}

export interface Use {
  reads: Set<Shared>
  writes: Set<Shared>
}

/**
 * What `code` does with the request. The names are enough: a value that has the name by chance stops a build that would
 * have worked, never the other way round. `ofPackage`: whether a name comes from one, which may do anything with a
 * context it is given.
 */
export function useOf(code: Node, ofPackage: (name: string) => boolean): Use {
  const use: Use = { reads: new Set(), writes: new Set() }
  const both = (name: Shared): void => {
    use.reads.add(name)
    use.writes.add(name)
  }
  const context = nameOf(asNodes(code.params)[0])
  walkCode(code, (node, _bound, parent) => {
    const name = SHARED.find((shared) => shared === fieldOf(node))
    if (name) {
      // `ctx.locals` by itself goes somewhere.
      if (parent?.type !== 'MemberExpression' || asNode(parent.object) !== node) both(name)
      else use.reads.add(name)
    }
    const changed = changedBy(node)
    const target = changed && rootOf(changed)
    if (target) both(target)
    const call = callOf(node)
    if (!call) return undefined
    const root = call.callee.type === 'MemberExpression' ? rootOf(call.callee) : undefined
    if (root && !READING[root].test(propertyName(call.callee) ?? '')) both(root)
    if (call.args.some((arg) => context !== undefined && nameOf(arg) === context)) {
      const callee = baseOf(call.callee)
      if (callee !== undefined && ofPackage(callee)) for (const shared of SHARED) both(shared)
    }
    return undefined
  })
  return use
}

/** What a statement or an operator gives another value: `a.b` of `a.b = 1`, `a.b++` and `delete a.b`. */
function changedBy(node: AnyNode): AnyNode | undefined {
  if (node.type === 'AssignmentExpression') return asNode(node.left)
  if (
    node.type === 'UpdateExpression' ||
    (node.type === 'UnaryExpression' && node.operator === 'delete')
  )
    return asNode(node.argument)
  return undefined
}

/** The part of the request that a chain of members begins with: `locals` of `ctx.locals.user.name`. */
function rootOf(node: AnyNode): Shared | undefined {
  for (let at: AnyNode | undefined = unwrapTs(node); at; at = objectOf(at)) {
    const name = SHARED.find((shared) => at && shared === fieldOf(at))
    if (name && at !== node) return name
  }
  return undefined
}

/** The name that a chain of members and calls begins with: `auth` of `auth.api.session(…)`. */
function baseOf(node: AnyNode): string | undefined {
  let at: AnyNode | undefined = node
  while (at && at.type !== 'Identifier') at = objectOf(at) ?? callOf(at)?.callee
  return at && nameOf(at)
}

/** What one loader changes and the other uses, or `undefined` where they don't meet. */
export const meet = (a: Use, b: Use): Shared | undefined =>
  SHARED.find(
    (name) =>
      (a.writes.has(name) && b.reads.has(name)) || (b.writes.has(name) && a.reads.has(name)),
  )
