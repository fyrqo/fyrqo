/**
 * Lists and objects that change in place: `const out: string[] = []; for (const row of rows) out.push(line(row))`, and
 * `sums[row.kind] = …`. A target whose lists are values gives a copy where JavaScript gives the list itself, and a later
 * `push` would show in one of the two. So one may change as long as nobody but its own variable has it.
 */
import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { DATE_SETS } from '../targets/dates.ts'
import { isMethod } from '../targets/methods.ts'
import { inModule, refused } from '../targets/rule.ts'
import { madeBy } from './collections.ts'
import { CHANGING } from './later.ts'
import { isNewAt } from './new-parts.ts'
import { LOOPS } from './nodes.ts'
import {
  holds,
  isIn,
  isWrapper,
  keyOf,
  meet,
  methodOn,
  type Names,
  outerOf,
  type Part,
  type Path,
  partName,
  partOf,
  usesOf,
} from './uses.ts'
import { isEntering, isNewPairs } from './web-objects.ts'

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
    DATE_SETS.has(method)
      ? `\`${name}.${method}()\` changes the date for everybody who has it, and here each one has a copy. It works on a date that is made in the same block, as in \`const ${name} = new Date()\`, as a statement of its own, and before the date is given to something else.`
      : `\`${name}.${method}()\` changes the list for everybody who has it, and here each one has a copy. It works on a list that is made in the same block, as in \`const ${name}: string[] = []\`, as a statement of its own, and before the list is given to something else.`,
)

export const ENTERING = refused(
  'changing a `Map` or a `Set` that something else has too',
  inModule(
    'export function f(xs: number[]) {\n  const a = new Set(xs)\n  const b = a\n  a.add(1)\n  return a.size + b.size\n}',
  ),
  (name: string, method: string) =>
    `\`${name}.${method}()\` changes what is in it for everybody who has it, and here each one has a copy. It works on one that is made in the same block with \`new\`, as a statement of its own, and before it is given to something else.`,
)

/** Whether a method of this name changes what it is called on. */
export const isChanging = (name: string | undefined): boolean =>
  name !== undefined &&
  (name === 'append' || [GROWS, CHANGES, CHANGING, DATE_SETS].some((ways) => ways.has(name)))

type Functions = ReadonlySet<AnyNode>

/** Whether `code` runs once each time that what is around it runs. */
const runsAgain = (node: AnyNode): boolean => LOOPS.has(node.type) || /Function/.test(node.type)

/** Something that becomes a part of a list or an object, and where. */
interface Given {
  readonly to: Names
  readonly value: AnyNode
}

/** What a use changes in a list or an object. */
interface Change {
  readonly node: AnyNode
  /** Where the node stands in the path of the use. */
  readonly at: number
  /** What leads to the list or the object that changes. */
  readonly on: Names
  /** The part of it that gets another value, or `undefined` when that may be any. */
  readonly part: string | undefined
  /** What becomes a part of it. */
  readonly gives: readonly Given[]
  /** It gives the list as well, which the function ends with: `return rows.sort(newest)`. */
  readonly last?: boolean
}

/** What an assignment, or `++`, changes: `sums[kind] = 1`, `order.address.city += '!'`. */
function assigned(path: Path, { names, at }: Part): Change | undefined {
  const outer = outerOf(path, at)
  const [node, on] = [path[outer], path[at]]
  if (!node || !on || names.length === 0) return undefined
  const sets = node.type === 'AssignmentExpression' && isIn(node, 'left', on)
  const isOne =
    node.type === 'UpdateExpression' ||
    (node.type === 'UnaryExpression' && node.operator === 'delete')
  if (!sets && !(isOne && isIn(node, 'argument', on))) return undefined
  const right = sets ? asNode(node.right) : undefined
  const gives = right ? [{ to: names, value: right }] : []
  // `(byKind[kind] ??= []).push(row)`: the list grows behind what may have made it.
  const grows = methodOn(path, outer)
  if (grows && GROWS.has(grows.method)) {
    const items = asNodes(grows.call.arguments).map((value) => ({
      to: [...names, undefined],
      value,
    }))
    return {
      node: grows.call,
      at: grows.at,
      on: names,
      part: undefined,
      gives: [...gives, ...items],
    }
  }
  return { node, at: outer, on: names.slice(0, -1), part: names.at(-1), gives }
}

/** What the use at the end of `path` changes in what it names. */
function changeOf(path: Path, isKeyed: boolean): Change | undefined {
  const part = partOf(path, isKeyed)
  const { names: on, at } = part
  const called = methodOn(path, at)
  if (!called) return assigned(path, part)
  const { method, call } = called
  const values = asNodes(call.arguments)
  const change = { node: call, at: called.at, on, part: undefined, gives: [] }
  if (isKeyed && on.length === 0) {
    if (!CHANGING.has(method) && method !== 'append') return undefined
    const [, value] = values
    const key = keyOf(call)
    return value ? { ...change, part: key, gives: [{ to: [key], value }] } : change
  }
  // `next.searchParams.set('page', '2')` changes the address, and `answer.headers.set('x-total', '2')` the answer.
  const isInside = on[0] === 'searchParams' || on[0] === 'headers'
  if (on.length === 1 && isInside && isEntering(method)) return { ...change, on: [], part: on[0] }
  if (ORDERS.has(method)) return { ...change, last: ends(path) }
  if (!GROWS.has(method) && !TAKES.has(method) && !DATE_SETS.has(method)) return undefined
  const items = method === 'splice' ? values.slice(2) : GROWS.has(method) ? values : []
  return { ...change, gives: items.map((value) => ({ to: [...on, undefined], value })) }
}

/** Whether nothing takes the value of the node at `at`: a statement, or all of what `forEach` calls. */
function isStatement(path: Path, at: number): boolean {
  const outer = path.slice(0, at).filter((node) => !isWrapper(node))
  const [around, above] = [outer.at(-1), outer.at(-2)]
  if (around?.type === 'ExpressionStatement') return true
  return around?.type === 'ArrowFunctionExpression' && calledFor(above) === 'forEach'
}

const calledFor = (call: AnyNode | undefined): string | undefined =>
  call?.type === 'CallExpression'
    ? nameOf(asNode(unwrapTs(asNode(call.callee) ?? call).property))
    : undefined

/**
 * Whether the function around the use, if there is one, runs right where it is: `rows.map((row) => list.length)`, or is
 * one of `inPlace`, which are written where they are called.
 */
const runsHere = (path: Path, inPlace: Functions): boolean =>
  path.every((node, i) => {
    const called = /Function/.test(node.type) ? calledFor(path[i - 1]) : undefined
    return (
      !/Function/.test(node.type) ||
      inPlace.has(node) ||
      called === 'forEach' ||
      called === 'sort' ||
      (!!called && isMethod(called))
    )
  })

const isNewKeyed = (node: AnyNode): boolean =>
  madeBy(node, { get: () => undefined }) !== undefined || isNewPairs(node)

/** The functions that give a copy of what they are given, or a text of it. */
const COPIES =
  /^(String|structuredClone|JSON\.stringify|Object\.keys|console\.(log|info|debug|warn|error))$/

/** `JSON.stringify` of `JSON.stringify(order)`. */
function calledBy(call: AnyNode): string {
  const callee = asNode(call.callee)
  const [on, name] = [nameOf(callee?.object), nameOf(callee?.property)]
  return nameOf(callee) ?? (on && name && callee?.computed !== true ? `${on}.${name}` : '')
}

/** The methods that give nothing of what is in a list. */
const TELLS = /^(join|includes|indexOf|lastIndexOf|some|every|findIndex)$/

/**
 * Whether the use only reads the part at `at`, and leaves it where it is. `deep`: something in a part of it changes too,
 * so that nothing of it may be taken out either.
 */
function reads(
  path: Path,
  at: number,
  { grown, deep, inPlace }: { grown: readonly AnyNode[]; deep: boolean; inPlace: Functions },
): boolean {
  const [use, parent] = [path[at], path[outerOf(path, at)]]
  if (!use || !parent || !runsHere(path, inPlace)) return false
  // What `respell` adds behind a statement stands at its end.
  const during = (node: AnyNode): boolean =>
    grown.some((one) => holds(node, one) && one.start < node.end)
  const called = methodOn(path, at)
  if (called) {
    const { method, call } = called
    const isPlain = !asNodes(call.arguments).some(({ body }) => asNode(body)?.body)
    if (deep && !(method === 'has' || method === 'keys' || (TELLS.test(method) && isPlain)))
      return false
    return !CHANGES.has(method) && !during(call)
  }
  switch (parent.type) {
    case 'UnaryExpression':
    case 'IfStatement':
      return true
    case 'MemberExpression':
    case 'SpreadElement':
    case 'TemplateLiteral':
      return !deep
    // It has a copy of what is in the other one.
    case 'NewExpression':
      return !deep && (isNewKeyed(parent) || calledBy(parent) === 'Date') && !during(parent)
    case 'CallExpression':
      if (COPIES.test(calledBy(parent))) return !during(parent)
      return !deep && calledFor(parent) === 'from' && !during(parent)
    case 'BinaryExpression':
      return parent.operator !== '===' && parent.operator !== '!=='
    case 'ForOfStatement':
      return !deep && !during(parent)
    default:
      return false
  }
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
function isLength(path: Path, isKeyed: boolean): boolean {
  const { names } = partOf(path, isKeyed)
  return names.length === 1 && names[0] === 'length'
}

/** Whether an assignment that is no change of a part, such as `[rows] = …`, has the use in its target. */
function isSet(path: Path): boolean {
  const use = path.at(-1)
  return path.some((node) => {
    if (!/^(Assignment|Update)Expression$/.test(node.type)) return false
    const target = asNode(node.left) ?? asNode(node.argument)
    if (!target || !use || !holds(target, use)) return false
    // `sums[rows.length] = 1` only reads the list.
    let on = unwrapTs(target)
    const isPart = on.type === 'MemberExpression'
    while (on.type === 'MemberExpression') on = unwrapTs(asNode(on.object) ?? use)
    return !isPart || holds(on, use)
  })
}

/** The names that `const { id, lines } = order` takes out of the node at `at`. */
function takenFrom(path: Path, at: number): readonly string[] | undefined {
  const [on, declarator] = [path[at], path[outerOf(path, at)]]
  const pattern = asNode(declarator?.id)
  if (declarator?.type !== 'VariableDeclarator' || pattern?.type !== 'ObjectPattern' || !on)
    return undefined
  const names = asNodes(pattern.properties).map((one) =>
    one.type === 'Property' && one.computed !== true ? partName(one.key) : undefined,
  )
  const known = names.filter((name) => name !== undefined)
  return isIn(declarator, 'init', on) && known.length === names.length ? known : undefined
}

/** Another name for a part: `const row = rows[i]`, `for (const line of order.lines)`, `rows.forEach((row) => …)`. */
interface View {
  /** The declarator, the loop or the call that gives it the name. */
  readonly node: AnyNode
  readonly name: string
  /** What the name means in the object that it is a part of. */
  readonly of: Names
  /** Where the name is used, and what is around that. */
  readonly code: readonly AnyNode[]
  readonly outer: Path
  readonly loops: boolean
}

/** A use of the variable, or of another name for a part of it. */
interface Use {
  readonly path: Path
  /** The statements among which the path begins. */
  readonly code: readonly AnyNode[]
  /** What the name that is used means. */
  readonly of: Names
  readonly isKeyed: boolean
  /** The names for parts that it goes through. */
  readonly through: readonly View[]
}

const identifier = (node: unknown): string | undefined => nameOf(asNode(node))

/** The name that the use at the end of `path` gives to what it means. */
function viewOf({ path, code: within, of, isKeyed }: Use): View | undefined {
  const { names, at, loose } = partOf(path, isKeyed)
  const [on, outer] = [path[at], outerOf(path, at)]
  const around = path[outer]
  // What is in a `Map` has no places.
  if (loose || !on || !around || (isKeyed && names.length === 0)) return undefined
  const part = [...of, ...names]
  if (around.type === 'ForOfStatement' && isIn(around, 'right', on)) {
    const [declarator] = asNodes(asNode(around.left)?.declarations)
    const [name, body] = [identifier(declarator?.id), asNode(around.body)]
    if (!name || !body || around.await === true) return undefined
    const code = { code: [body], outer: path.slice(0, outer + 1) }
    return { node: around, name, of: [...part, undefined], ...code, loops: true }
  }
  const called = methodOn(path, at)
  if (called?.method === 'forEach' && isStatement(path, called.at)) {
    const [callback] = asNodes(called.call.arguments)
    const [first, , more] = asNodes(callback?.params)
    const [name, body] = [identifier(first), asNode(callback?.body)]
    if (!name || !body || more || callback?.type !== 'ArrowFunctionExpression') return undefined
    const code = { code: [body], outer: [...path.slice(0, called.at + 1), callback] }
    return { node: called.call, name, of: [...part, undefined], ...code, loops: true }
  }
  if (around.type !== 'VariableDeclarator' || !isIn(around, 'init', on)) return undefined
  const [declaration, block] = [path[outer - 1], path[outer - 2]]
  const name = identifier(around.id)
  const statements = block && !within.includes(declaration ?? block) ? asNodes(block.body) : within
  if (!declaration || declaration.kind !== 'const' || !name || names.length === 0) return undefined
  const here = statements.indexOf(declaration)
  if (here < 0) return undefined
  const beside = asNodes(declaration.declarations)
  const code = [...beside.slice(beside.indexOf(around) + 1), ...statements.slice(here + 1)]
  return { node: around, name, of: part, code, outer: path.slice(0, outer - 1), loops: false }
}

/** All uses of `name` in `code`, also by other names for a part of what it holds, and these names. */
function usesIn(name: string, code: readonly AnyNode[], isKeyed: boolean) {
  const own = usesOf(name, code)
  if (!own) return undefined
  const uses: Use[] = own.map((path) => ({ path, code, of: [], isKeyed, through: [] }))
  const views: { view: View; use: Use }[] = []
  // The list grows while it is gone through.
  for (const use of uses) {
    const view = viewOf(use)
    const inside = view && usesOf(view.name, view.code)
    if (!inside) continue
    views.push({ view, use })
    const through = [...use.through, view]
    for (const path of inside)
      uses.push({
        path: [...view.outer, ...path],
        code: view.code,
        of: view.of,
        isKeyed: false,
        through,
      })
  }
  return { uses, views }
}

/** A change, by what leads there from the variable. */
interface Made extends Change {
  readonly use: Use
  /** Where it happens: at the change itself, or at each call of the function in this one that it is in. */
  readonly runs: readonly AnyNode[]
}

/** The methods that call their function with one item after the other, right where they stand. */
const IN_TURN = /^(forEach|map|flatMap|filter|find|findIndex|some|every|reduce)$/
const isInTurn = (path: Path, at: number): boolean => IN_TURN.test(calledFor(path[at - 1]) ?? '')

/** The one function around the end of `path` that is no callback of a list's method, when `code` does nothing but call it. */
function calledIn(
  path: Path,
  code: readonly AnyNode[],
): { fn: AnyNode; calls: AnyNode[] } | undefined {
  const around = path.flatMap((node, at) =>
    /Function/.test(node.type) && !isInTurn(path, at) ? [at] : [],
  )
  const [at, more] = around
  const fn = at === undefined ? undefined : path[at]
  if (at === undefined || !fn || more !== undefined || fn.async || fn.generator) return undefined
  const holder = path[outerOf(path, at)]
  const isConst = holder?.type === 'VariableDeclarator' && path[at - 2]?.kind === 'const'
  const name = nameOf(fn.type === 'FunctionDeclaration' ? fn.id : isConst ? holder.id : undefined)
  const uses = name === undefined ? undefined : usesOf(name, code)
  if (!uses) return undefined
  const calls = uses.flatMap((use) => {
    const call = use.at(-2)
    // Where it gets its name.
    if (call && (call === fn || call === holder) && call.id === use.at(-1)) return []
    const isCall =
      call?.type === 'CallExpression' && unwrapTs(asNode(call.callee) ?? fn) === use.at(-1)
    const isHere = use.every((node, i) => !/Function/.test(node.type) || isInTurn(use, i))
    return [isCall && isHere ? call : undefined]
  })
  const known = calls.filter((call) => call !== undefined)
  return known.length === calls.length ? { fn, calls: known } : undefined
}

/** Whether the change is one of what `names` lead to, or of something in it. */
const isWithin = (change: Change, names: Names): boolean =>
  change.on.length >= names.length && meet(names, change.on)

/** Whether the change may put something else in the place that `names` lead through. */
const isMoved = (change: Change, names: Names): boolean =>
  change.on.length < names.length && meet([...change.on, change.part], names)

/** Whether the variable has the list alone while `use`, which changes nothing, is there. */
function staysAlone(
  { path, of, isKeyed, through }: Use,
  changes: readonly Made[],
  inPlace: Functions,
): boolean {
  if (isSet(path)) return false
  const { names, at } = partOf(path, isKeyed)
  const all = [...of, ...names]
  const within = changes.filter((change) => isWithin(change, all))
  const grown = within.flatMap(({ runs }) => runs)
  if (within.length === 0 && runsHere(path, inPlace)) return true
  const taken = runsHere(path, inPlace) ? takenFrom(path, at) : undefined
  if (taken?.every((name) => !changes.some((change) => isWithin(change, [...all, name]))))
    return true
  const deep = within.some(({ on }) => on.length > all.length)
  if (within.length > 0 && reads(path, at, { grown, deep, inPlace })) return true
  if (ends(path)) return true
  const counted = within.length > 0 ? within : changes
  // Each turn of its own loop has another item, and only the turn itself changes that one.
  const isOwnLoop = (node: AnyNode): boolean =>
    through.some(
      (view) =>
        view.loops && view.node === node && counted.every((one) => one.use.through.includes(view)),
    )
  const inCallback = (node: AnyNode, i: number): boolean =>
    /Function/.test(node.type) && !!path[i - 1] && isOwnLoop(path[i - 1] ?? node)
  const again = path.some(
    (node, i) =>
      runsAgain(node) &&
      !isOwnLoop(node) &&
      !inCallback(node, i) &&
      counted.some(({ runs }) => runs.some((run) => holds(node, run))),
  )
  const use = path.at(-1)
  return !again && !!use && counted.every(({ runs }) => runs.every((run) => use.start > run.end))
}

/** A list or an object that nobody else has while it changes. */
interface Found {
  readonly changes: readonly Change[]
  /** What gives a name to a part of it that changes. */
  readonly views: readonly AnyNode[]
}

/**
 * Whether only its own variable, which gets `init` first, has the list or the object `name` while it changes in `code`,
 * and what does.
 */
function growsAlone(name: string, init: AnyNode, code: readonly AnyNode[]): Found | undefined {
  const found = usesIn(name, code, isNewKeyed(init))
  if (!found) return undefined
  const { uses, views } = found
  const others: Use[] = []
  const changes: Made[] = []
  const inPlace = new Set<AnyNode>()
  for (const use of uses) {
    const { path, of } = use
    const change = changeOf(path, use.isKeyed)
    if (!change) {
      others.push(use)
      continue
    }
    const isAway = path.some((node, i) => /Function/.test(node.type) && !isInTurn(path, i))
    const inner = isAway ? calledIn(path, code) : undefined
    const runs = isAway ? inner?.calls : [change.node]
    if (inner) inPlace.add(inner.fn)
    // Nothing else in what it returns may see the list.
    const left = change.last ? path.find(({ type }) => type === 'ReturnStatement') : undefined
    const isOnly =
      left &&
      uses.every(
        (one) => one === use || !one.path.includes(left) || isLength(one.path, one.isKeyed),
      )
    if (!runs || (isAway && change.last) || !(isOnly || isStatement(path, change.at)))
      return undefined
    const gives = change.gives.map(({ to, value }) => ({ to: [...of, ...to], value }))
    changes.push({ ...change, on: [...of, ...change.on], gives, use, runs })
  }
  if (changes.length === 0) return undefined
  // What changes in it may be nowhere else either: it is made where it is set.
  const given = [{ to: [], value: init }, ...changes.flatMap(({ gives }) => gives)]
  const isShared = changes.some(({ on }) =>
    given.some(
      ({ to, value }) =>
        to.length <= on.length &&
        on.length > 0 &&
        meet(to, on) &&
        !isNewAt(value, on.slice(to.length)),
    ),
  )
  if (isShared) return undefined
  const changed = views.filter(({ view }) => changes.some((one) => isWithin(one, view.of)))
  // The name stays with the object, and the place gets another one.
  const isLost = views.some(({ view }) => {
    if (!view.loops && !changed.some((one) => one.view === view)) return false
    const isIn = ({ use, runs }: Made): boolean =>
      use.path.some((node) => view.code.includes(node)) ||
      runs.some((run) => run !== use.path.at(-1) && view.code.some((node) => holds(node, run)))
    return changes.some((one) => isMoved(one, view.of) && isIn(one))
  })
  if (isLost) return undefined
  const isView = new Set(changed.map(({ use }) => use))
  if (!others.every((use) => isView.has(use) || staysAlone(use, changes, inPlace))) return undefined
  return { changes, views: changed.map(({ view }) => view.node) }
}

/** A variable whose list or object changes and nobody else has meanwhile. */
export interface Alone extends Found {
  readonly declarator: AnyNode
}

/** Whether nobody else has the parameter `name` of a function with the block `statements` while it changes there. */
export const isAloneIn = (name: string, statements: readonly AnyNode[], node: AnyNode): boolean =>
  growsAlone(name, node, statements) !== undefined

/** The variables of the block `statements` whose list or object changes and nobody else has meanwhile. */
export function aloneIn(statements: readonly AnyNode[]): Alone[] {
  return statements.flatMap((s, i) => {
    if (s.type !== 'VariableDeclaration' || !Array.isArray(s.declarations)) return []
    const declarators = s.declarations.filter(isNode)
    return declarators.flatMap((declarator, at) => {
      const { id, init } = declarator
      const name = isNode(id) && id.type === 'Identifier' ? nameOf(id) : undefined
      if (name === undefined || !isNode(init)) return []
      const after = [...declarators.slice(at + 1), ...statements.slice(i + 1)]
      const found = growsAlone(name, init, after)
      return found ? [{ declarator, ...found }] : []
    })
  })
}

/** The calls that order such a list and give it, as the last that is done with it. */
export const orderedIn = (alone: readonly Alone[]): AnyNode[] =>
  alone.flatMap(({ changes }) => changes.flatMap(({ last, node }) => (last ? [node] : [])))

/** The members in the block `statements` whose object is in such an object, and which nobody else has either. */
export const insideAlone = (statements: readonly AnyNode[]): AnyNode[] =>
  aloneIn(statements).flatMap(({ changes }) =>
    changes.flatMap(({ on, node }) => {
      const target = asNode(node.callee) ?? asNode(node.left) ?? asNode(node.argument)
      return on.length > 0 && target ? [unwrapTs(target)] : []
    }),
  )
