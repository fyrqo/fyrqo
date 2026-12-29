/**
 * Lists that grow in place: `const out: string[] = []; for (const row of rows) out.push(line(row))`. A target whose
 * lists are values gives a copy where JavaScript gives the list itself, and a later `push` would show in one of the two.
 * So a list may grow as long as nobody but its own variable has it.
 */
import { type AnyNode, asNode, isNode, unwrapTs } from '../ast.ts'
import { nameOf, scopeNames } from '../routes.ts'
import { isMethod } from '../targets/methods.ts'
import { inModule, refused } from '../targets/rule.ts'
import { LOOPS } from './nodes.ts'

/** What adds to a list, and where. */
export const GROWS: ReadonlySet<string> = new Set(['push', 'unshift'])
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

/** Whether nothing takes the value of the node at `at`: a statement, or all of what `forEach` calls. */
function isStatement(path: Path, at: number): boolean {
  const [around, above] = [path[at - 1], path[at - 2]]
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
  const during = (node: AnyNode): boolean => grown.some((one) => holds(node, one))
  const called = methodOn(path)
  if (called) return !CHANGES.has(called.method) && !during(called.call)
  switch (parent.type) {
    case 'MemberExpression':
    case 'SpreadElement':
    case 'TemplateLiteral':
    case 'UnaryExpression':
      return true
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

/** Whether a function ends with the use at the end of `path`, so that nothing changes the list after it. */
function ends(path: Path): boolean {
  return (
    path.some(({ type }) => type === 'ReturnStatement') &&
    !path.some(
      ({ type, finalizer }) => /Function/.test(type) || (type === 'TryStatement' && finalizer),
    )
  )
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

/** Whether only its own variable has the list `name` while it grows in `code`, and whether it does. */
function growsAlone(name: string, code: readonly AnyNode[]): boolean {
  const uses = usesOf(name, code)
  if (!uses) return false
  const grown: AnyNode[] = []
  const others: Path[] = []
  for (const path of uses) {
    const called = methodOn(path)
    if (!called || !GROWS.has(called.method)) {
      others.push(path)
      continue
    }
    const away = path.some(
      (node, i) => /Function/.test(node.type) && calledFor(path[i - 1]) !== 'forEach',
    )
    if (away || !isStatement(path, called.at)) return false
    grown.push(called.call)
  }
  const last = Math.max(...grown.map(({ end }) => end))
  return (
    grown.length > 0 &&
    others.every((path) => {
      if (isSet(path)) return false
      if (reads(path, grown) || ends(path)) return true
      const use = path.at(-1)
      const again = path.some((node) => runsAgain(node) && grown.some((one) => holds(node, one)))
      return !again && !!use && use.start > last
    })
  )
}

/** The declarators of the block `statements` whose list grows and nobody else has meanwhile. */
export function listsAlone(statements: readonly AnyNode[]): AnyNode[] {
  return statements.flatMap((s, i) => {
    if (s.type !== 'VariableDeclaration' || !Array.isArray(s.declarations)) return []
    const declarators = s.declarations.filter(isNode)
    return declarators.filter((d, at) => {
      const name = isNode(d.id) && d.id.type === 'Identifier' ? nameOf(d.id) : undefined
      const after = [...declarators.slice(at + 1), ...statements.slice(i + 1)]
      return name !== undefined && isNode(d.init) && growsAlone(name, after)
    })
  })
}
