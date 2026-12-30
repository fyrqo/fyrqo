/**
 * Lists and objects that change in place: `const out: string[] = []; for (const row of rows) out.push(line(row))`, and
 * `sums[row.kind] = …`. A target whose lists are values gives a copy where JavaScript gives the list itself, and a later
 * `push` would show in one of the two. So one may change as long as nobody but its own variable has it.
 */
import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf, scopeNames } from '../routes.ts'
import { DATE_SETS } from '../targets/dates.ts'
import { isMethod } from '../targets/methods.ts'
import { inModule, refused } from '../targets/rule.ts'
import { madeBy } from './collections.ts'
import { CHANGING } from './later.ts'
import { isClone, LOOPS } from './nodes.ts'

/** What adds to a list, and where. */
export const GROWS: ReadonlySet<string> = new Set(['push', 'unshift'])
/** What puts the items of a list in another order. */
export const ORDERS: ReadonlySet<string> = new Set(['reverse', 'sort'])
/** What takes items out of a list. */
export const TAKES: ReadonlySet<string> = new Set(['pop', 'shift', 'splice'])
/** What changes a list in another way. */
const CHANGES: ReadonlySet<string> = new Set([
  'copyWithin',
  'fill',
  'pop',
  'reverse',
  'shift',
  'sort',
  'splice',
])

export const GROWING = refused(
  '`.push()` on a list that something else has too',
  inModule(
    'export function f(xs: number[]) {\n  const a = [1]\n  const b = a\n  a.push(...xs)\n  return a.length + b.length\n}',
  ),
  (name: string, method: string) =>
    `\`${name}.${method}()\` changes the list for everybody who has it, and here each one has a copy. It works on a list that is made in the same block, as in \`const ${name}: string[] = []\`, as a statement of its own, and before the list is given to something else.`,
)

export const ENTERING = refused(
  'changing a `Map` or a `Set` that something else has too',
  inModule(
    'export function f(xs: number[]) {\n  const a = new Set(xs)\n  const b = a\n  a.add(1)\n  return a.size + b.size\n}',
  ),
  (name: string, method: string) =>
    `\`${name}.${method}()\` changes what is in it for everybody who has it, and here each one has a copy. It works on one that is made in the same block with \`new\`, as a statement of its own, and before it is given to something else.`,
)

/** The nodes around a use of a name, the outermost first, and the use as the last one. */
type Path = readonly AnyNode[]

/** What TypeScript puts around an expression, and parentheses, say nothing of its use. */
const isWrapper = (node: AnyNode): boolean => unwrapTs(node) !== node

/** Where `name` stands in `code` as a value, or `undefined` when something in it has a variable of this name too. */
function usesOf(name: string, code: readonly AnyNode[]): Path[] | undefined {
  const uses: Path[] = []
  let shadowed = false
  const visit = (node: AnyNode, path: Path): void => {
    if (node.type === 'Identifier') {
      if (node.name === name) uses.push([...path, node])
      return
    }
    if (scopeNames(node).includes(name)) shadowed = true
    const inside = [...path, node]
    for (const [key, child] of Object.entries(node)) {
      if (key === 'parent') continue
      const isName = (key === 'property' || key === 'key') && node.computed !== true
      if (isName && node.shorthand !== true) continue
      for (const one of [child].flat()) if (isNode(one)) visit(one, inside)
    }
  }
  for (const node of code) visit(node, [])
  return shadowed ? undefined : uses
}

const holds = (outer: AnyNode, inner: AnyNode): boolean =>
  outer.start <= inner.start && inner.end <= outer.end

/** Whether `code` runs once each time that what is around it runs. */
const runsAgain = (node: AnyNode): boolean => LOOPS.has(node.type) || /Function/.test(node.type)

/** The method that is called on the use at the end of `path`, and the call. */
function methodOn(path: Path): { method: string; call: AnyNode; at: number } | undefined {
  const outer = path.slice(0, -1).filter((node) => !isWrapper(node))
  const [call, member] = outer.slice(-2)
  const method = member?.type === 'MemberExpression' && !member.computed && nameOf(member.property)
  if (!method || call?.type !== 'CallExpression' || asNode(call.callee) !== member) return undefined
  return { method, call, at: path.indexOf(call) }
}

/** Something that becomes a part of a list or an object, by the name `part` where that is written. */
interface Given {
  readonly part: string | undefined
  readonly value: AnyNode
}

/** What is in an object literal, or what gives it. */
function partsOf(init: AnyNode): Given[] {
  const object = unwrapTs(init)
  if (object.type === 'NewExpression' && asNodes(object.arguments).length === 0) return []
  if (object.type !== 'ObjectExpression' || !Array.isArray(object.properties))
    return [{ part: undefined, value: object }]
  return object.properties.filter(isNode).map((one) => ({
    part: one.computed === true ? undefined : partName(one.key),
    value: asNode(one.value) ?? one,
  }))
}

const partName = (key: unknown): string | undefined => {
  const node = asNode(key)
  return node?.type === 'Literal' ? String(node.value) : nameOf(node)
}

/** The name in `sums.all`, or `undefined` for one that is worked out. */
const partIn = (member: AnyNode): string | undefined =>
  member.computed === true && asNode(member.property)?.type !== 'Literal'
    ? undefined
    : partName(member.property)

/** Whether two names may be the same. */
const mayBe = (a: string | undefined, b: string | undefined): boolean =>
  a === undefined || b === undefined || a === b

/** What a use changes in a list or an object. */
interface Change {
  readonly node: AnyNode
  readonly at: number
  /** The name of the part that it changes, where that is written. */
  readonly part?: string | undefined
  /** It changes a list that is in it, which must be there alone as well. */
  readonly inside?: boolean
  /** What becomes a part of it. */
  readonly gives?: AnyNode | undefined
  /** It gives the list as well, which the function ends with: `return rows.sort(newest)`. */
  readonly last?: boolean
}

/** `sums[kind] = 1`, `sums.all += 1`, `(byKind[kind] ??= []).push(row)` and `byKind[kind].push(row)`. */
function partSet(path: Path): Change | undefined {
  const outer = path
    .slice(0, -1)
    .filter((node) => !isWrapper(node) && node.type !== 'ChainExpression')
  const [part, parent] = [outer.at(-1), outer.at(-2)]
  if (part?.type !== 'MemberExpression' || !parent) return undefined
  const isPart = (node: unknown): boolean => {
    const of = asNode(node)
    return !!of && unwrapTs(of) === part
  }
  const use = path.at(-1)
  const object = asNode(part.object)
  if (!object || unwrapTs(object) !== use) return undefined
  const sets = parent.type === 'AssignmentExpression' && isPart(parent.left)
  const node =
    sets || (parent.type === 'UpdateExpression' && isPart(parent.argument)) ? parent : undefined
  const gives = sets ? asNode(parent.right) : undefined
  // The list in it that grows, behind what may have made it.
  const [member, call] = node ? outer.slice(-4, -2).reverse() : outer.slice(-3, -1).reverse()
  const grows =
    member?.type === 'MemberExpression' &&
    !member.computed &&
    GROWS.has(nameOf(member.property) ?? '')
  if (grows && call?.type === 'CallExpression' && asNode(call.callee) === member)
    return { node: call, at: path.indexOf(call), part: partIn(part), inside: true, gives }
  return node && { node, at: path.indexOf(node), part: partIn(part), gives }
}

/** `byKind.get(kind)!.push(row)`: a list in a `Map` that grows. */
function groupSet(path: Path): Change | undefined {
  const got = methodOn(path)
  if (got?.method !== 'get') return undefined
  const [call, member] = path
    .slice(0, got.at)
    .filter((node) => !isWrapper(node) && node.type !== 'ChainExpression')
    .slice(-2)
  const isPush = member?.type === 'MemberExpression' && nameOf(member.property) === 'push'
  if (!isPush || member.computed || call?.type !== 'CallExpression') return undefined
  if (asNode(call.callee) !== member) return undefined
  return { node: call, at: path.indexOf(call), part: keyOf(got.call), inside: true }
}

/** The key in `byKind.get('a')`, where it is written. */
const keyOf = (call: AnyNode): string | undefined => {
  const [key] = Array.isArray(call.arguments) ? call.arguments : []
  return asNode(key)?.type === 'Literal' ? partName(key) : undefined
}

/** What the use at the end of `path` changes in what it names. */
function changeOf(path: Path, isKeyed: boolean): Change | undefined {
  const called = methodOn(path)
  if (called && isKeyed && called.method === 'set') {
    const [, gives] = asNodes(called.call.arguments)
    return { node: called.call, at: called.at, part: keyOf(called.call), gives }
  }
  if (called && (isKeyed ? CHANGING : GROWS).has(called.method))
    return { node: called.call, at: called.at }
  if (called && !isKeyed && (TAKES.has(called.method) || DATE_SETS.has(called.method)))
    return { node: called.call, at: called.at }
  if (called && !isKeyed && ORDERS.has(called.method))
    return { node: called.call, at: called.at, last: ends(path) }
  return isKeyed ? groupSet(path) : partSet(path)
}

/** Whether nothing takes the value of the node at `at`: a statement, or all of what `forEach` calls. */
function isStatement(path: Path, at: number): boolean {
  const outer = path.slice(0, at).filter(({ type }) => type !== 'ChainExpression')
  const [around, above] = [outer.at(-1), outer.at(-2)]
  if (around?.type === 'ExpressionStatement') return true
  return around?.type === 'ArrowFunctionExpression' && calledFor(above) === 'forEach'
}

const calledFor = (call: AnyNode | undefined): string | undefined =>
  call?.type === 'CallExpression'
    ? nameOf(asNode(unwrapTs(asNode(call.callee) ?? call).property))
    : undefined

/** Whether the function around the use, if there is one, runs right where it is: `rows.map((row) => list.length)`. */
const runsHere = (path: Path): boolean =>
  path.every((node, i) => {
    const called = /Function/.test(node.type) ? calledFor(path[i - 1]) : undefined
    return (
      !/Function/.test(node.type) ||
      called === 'forEach' ||
      called === 'sort' ||
      (!!called && isMethod(called))
    )
  })

/** Whether the use only reads the list and leaves it where it is. */
function reads(path: Path, grown: readonly AnyNode[]): boolean {
  const use = path.at(-1)
  const outer = path.slice(0, -1).filter((node) => !isWrapper(node))
  const parent = outer.at(-1)
  if (!use || !parent || !runsHere(path)) return false
  // What `respell` adds behind a statement stands at its end.
  const during = (node: AnyNode): boolean =>
    grown.some((one) => holds(node, one) && one.start < node.end)
  const called = methodOn(path)
  if (called) return !CHANGES.has(called.method) && !during(called.call)
  switch (parent.type) {
    case 'MemberExpression':
    case 'SpreadElement':
    case 'TemplateLiteral':
    case 'UnaryExpression':
      return true
    // It has a copy of what is in the other one.
    case 'NewExpression':
      return madeBy(parent, { get: () => undefined }) !== undefined && !during(parent)
    case 'CallExpression':
      return calledFor(parent) === 'from' && !during(parent)
    case 'BinaryExpression':
      return parent.operator !== '===' && parent.operator !== '!=='
    case 'IfStatement':
      return true
    case 'ForOfStatement':
      return !during(parent)
    default:
      return false
  }
}

/** Whether the use of a `Map` whose lists grow takes none of them out. */
function leavesGroups(path: Path, grown: readonly AnyNode[]): boolean {
  const called = methodOn(path)
  if (called?.method === 'get') return reads(path.slice(0, called.at + 1), grown)
  if (called) return called.method === 'has' || called.method === 'keys'
  const [member] = path
    .slice(0, -1)
    .filter((node) => !isWrapper(node))
    .slice(-1)
  return member?.type === 'MemberExpression' && partIn(member) === 'size'
}

/** Whether a function ends with the use at the end of `path`, so that nothing changes the list after it. */
function ends(path: Path): boolean {
  return (
    path.some(({ type }) => type === 'ReturnStatement') &&
    !path.some(
      ({ type, finalizer }) => /Function/.test(type) || (type === 'TryStatement' && finalizer),
    )
  )
}

/** Whether it asks only how long the list is. */
function isLength(path: Path): boolean {
  const [member] = path
    .slice(0, -1)
    .filter((node) => !isWrapper(node))
    .slice(-1)
  return member?.type === 'MemberExpression' && partIn(member) === 'length'
}

/** Whether something changes the variable itself, or an item. */
function isSet(path: Path): boolean {
  const use = path.at(-1)
  return path.some((node) => {
    if (!/^(Assignment|Update)Expression$/.test(node.type)) return false
    const target = asNode(node.left) ?? asNode(node.argument)
    return !!target && !!use && holds(target, use)
  })
}

/**
 * Whether only its own variable, which gets `init` first, has the list or the object `name` while it changes in `code`,
 * and what does.
 */
function growsAlone(
  name: string,
  init: AnyNode,
  code: readonly AnyNode[],
): readonly Change[] | undefined {
  const uses = usesOf(name, code)
  if (!uses) return undefined
  const grown: AnyNode[] = []
  const others: Path[] = []
  const changes: Change[] = []
  const isKeyed = madeBy(init, { get: () => undefined }) !== undefined
  for (const path of uses) {
    const change = changeOf(path, isKeyed)
    if (!change) {
      others.push(path)
      continue
    }
    changes.push(change)
    const away = path.some(
      (node, i) => /Function/.test(node.type) && calledFor(path[i - 1]) !== 'forEach',
    )
    // Nothing else in what it returns may see the list.
    const left = change.last ? path.find(({ type }) => type === 'ReturnStatement') : undefined
    const isOnly = left && uses.every((one) => one === path || !one.includes(left) || isLength(one))
    if (away || !(isOnly || isStatement(path, change.at))) return undefined
    grown.push(change.node)
  }
  const last = Math.max(...grown.map(({ end }) => end))
  // A list in it that grows may be nowhere else either: each is made where it is set, and nothing takes one before.
  const inside = changes.filter((change) => change.inside)
  const given = [
    ...changes.flatMap(({ part, gives }) => (gives ? [{ part, value: gives }] : [])),
    ...partsOf(init),
  ]
  const isInside = (part: string | undefined): boolean =>
    inside.some((one) => mayBe(one.part, part))
  const isNew = (value: AnyNode): boolean =>
    unwrapTs(value).type === 'ArrayExpression' || isClone(value)
  if (given.some(({ part, value }) => isInside(part) && !isNew(value))) return undefined
  /** Whether the use takes nothing out of it that a later line changes. */
  const leaves = (path: Path): boolean => {
    if (!reads(path, grown)) return false
    const part = path
      .slice(0, -1)
      .filter((node) => !isWrapper(node))
      .at(-1)
    if (!inside.length || !part) return true
    if (isKeyed) return leavesGroups(path, grown)
    if (part.type !== 'MemberExpression') return false
    return !isInside(partIn(part)) || reads(path.slice(0, path.indexOf(part) + 1), grown)
  }
  const isAlone =
    grown.length > 0 &&
    others.every((path) => {
      if (isSet(path)) return false
      if (leaves(path) || ends(path)) return true
      const use = path.at(-1)
      const again = path.some((node) => runsAgain(node) && grown.some((one) => holds(node, one)))
      return !again && !!use && use.start > last
    })
  return isAlone ? changes : undefined
}

/** A variable whose list or object changes and nobody else has meanwhile. */
interface Alone {
  readonly declarator: AnyNode
  /** The places that change it. */
  readonly changes: readonly Change[]
}

function aloneIn(statements: readonly AnyNode[]): Alone[] {
  return statements.flatMap((s, i) => {
    if (s.type !== 'VariableDeclaration' || !Array.isArray(s.declarations)) return []
    const declarators = s.declarations.filter(isNode)
    return declarators.flatMap((declarator, at) => {
      const { id, init } = declarator
      const name = isNode(id) && id.type === 'Identifier' ? nameOf(id) : undefined
      if (name === undefined || !isNode(init)) return []
      const after = [...declarators.slice(at + 1), ...statements.slice(i + 1)]
      const changes = growsAlone(name, init, after)
      return changes ? [{ declarator, changes }] : []
    })
  })
}

/** The declarators of the block `statements` whose list or object changes and nobody else has meanwhile. */
export const listsAlone = (statements: readonly AnyNode[]): AnyNode[] =>
  aloneIn(statements).map(({ declarator }) => declarator)

/** The calls in the block `statements` that order such a list and give it, as the last that is done with it. */
export const orderedAlone = (statements: readonly AnyNode[]): AnyNode[] =>
  aloneIn(statements).flatMap(({ changes }) =>
    changes.flatMap(({ last, node }) => (last ? [node] : [])),
  )

/** The calls in the block `statements` that change a list in such an object, which nobody else has either. */
export const insideAlone = (statements: readonly AnyNode[]): AnyNode[] =>
  aloneIn(statements).flatMap(({ changes }) =>
    changes.flatMap(({ inside, node }) => (inside ? [node] : [])),
  )
