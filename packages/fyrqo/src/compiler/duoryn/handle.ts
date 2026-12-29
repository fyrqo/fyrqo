/**
 * `handle` of `src/hooks.ts` on its way to Duoryn. It calls the rest of the app in its middle, and a compiled function
 * can't: so it becomes two, one of what stands before `await resolve(ctx)` and one of what stands behind it. What the
 * first one leaves to the second is kept in `ctx.locals`, by names that no code of the app can have.
 */

import { asNode, asNodes, some } from '../ast.ts'
import type { Node } from '../rust/emit.ts'
import type { Refusal } from '../targets/rule.ts'
import { rewritten } from './page-part.ts'
import { DUORYN } from './rules.ts'
import type { Item } from './scan.ts'

/** The mark before the name of a variable that the second function reads. */
export const KEPT = '$'

/** Says that the first function has ended with `return resolve(ctx)`: the answer goes out as it is. */
const PASSES = `${KEPT}passes`

type Refuse = (refusal: Refusal, at: number) => never

/** The two functions. `after`: none where nothing stands behind the call. */
export interface Halves {
  readonly before: Item
  readonly after: Item | undefined
}

const named = (node: unknown, name: string): boolean => {
  const of = asNode(node)
  return of?.type === 'Identifier' && of.name === name
}

const inside = (path: string, name: string): string => (path ? `${path}.${name}` : name)

/** The variables that a pattern makes. */
function namesIn(pattern: Node): Node[] {
  switch (pattern.type) {
    case 'Identifier':
      return [pattern]
    case 'ObjectPattern':
      return pattern.properties.flatMap((of: Node) => namesIn(of.value ?? of.argument))
    case 'ArrayPattern':
      return pattern.elements.flatMap((of: Node | null) => (of ? namesIn(of) : []))
    case 'AssignmentPattern':
      return namesIn(pattern.left)
    case 'RestElement':
      return namesIn(pattern.argument)
    default:
      return []
  }
}

/** `ctx.locals.of`, as if it stood at `where`. */
function local(ctx: Node, of: string, where: Node): Node {
  const place = { start: where.start, end: where.end }
  const word = (name: string): Node => ({ type: 'Identifier', name, ...place })
  const member = (object: Node, name: string): Node => ({
    type: 'MemberExpression',
    object,
    property: word(name),
    computed: false,
    ...place,
  })
  return member(member(word(ctx.name), 'locals'), of)
}

/** `ctx.locals.of = right` */
function keeps(ctx: Node, of: string, right: Node): Node {
  const place = { start: right.start, end: right.end }
  const left = local(ctx, of, right)
  const expression = { type: 'AssignmentExpression', operator: '=', left, right, ...place }
  return { type: 'ExpressionStatement', expression, ...place }
}

/**
 * The variables of the steps `first` that `rest` reads: the steps that keep them, and those that make them again. What
 * only names a part of the request is taken from the context once more.
 */
function carried(
  ctx: Node,
  first: readonly Node[],
  rest: readonly Node[],
): { kept: Node[]; again: Node[] } {
  /** What names stand for of the context: `url` in `const { url } = ctx`. */
  const behind = new Map([[ctx.name, '']])
  /** Whether the second half finds the same in the context: what the hooks add to `ctx.locals` comes later. */
  const isSame = (pattern: Node, path: string): boolean => {
    if (pattern.type === 'AssignmentPattern') return isSame(pattern.left, path)
    if (pattern.type === 'Identifier') {
      behind.set(pattern.name, path)
      return !path.startsWith('locals.')
    }
    if (pattern.type !== 'ObjectPattern') return false
    const all: Node[] = pattern.properties
    return all.every(
      ({ computed, key, value }) => !computed && value && isSame(value, inside(path, key.name)),
    )
  }
  const pathOf = (of: Node): string | undefined => {
    if (of.type === 'Identifier') return behind.get(of.name)
    if (of.type !== 'MemberExpression' || of.computed) return undefined
    const path = pathOf(of.object)
    return path === undefined ? undefined : inside(path, of.property.name)
  }
  const isWanted = ({ name }: Node): boolean =>
    rest.some((step) => some(step, (of) => named(of, name)))
  const kept: Node[] = []
  const again: Node[] = []
  const keep = (kind: string, name: Node): void => {
    const place = { start: name.start, end: name.end }
    const init = local(ctx, KEPT + name.name, name)
    const declarations = [{ type: 'VariableDeclarator', id: name, init, ...place }]
    kept.push(keeps(ctx, KEPT + name.name, name))
    again.push({ type: 'VariableDeclaration', kind, declarations, ...place })
  }
  for (const step of first) {
    if (step.type === 'FunctionDeclaration' && isWanted(step.id)) keep('const', step.id)
    if (step.type !== 'VariableDeclaration') continue
    for (const one of step.declarations) {
      const wanted = namesIn(one.id).filter(isWanted)
      const path = step.kind === 'const' && one.init ? pathOf(one.init) : undefined
      // Followed for each, as a later one may take more out of it.
      const same = path !== undefined && isSame(one.id, path)
      if (same) again.push({ ...step, declarations: [one] })
      else for (const name of wanted) keep(step.kind, name)
    }
  }
  return { kept, again }
}

/** Both halves of the function `item`, or the line of what they can't have. */
export function halvesOf({ name, node, at }: Item, refuse: Refuse): Halves {
  const refused = (of: Node): never => refuse(DUORYN.handleForm(), of.start)
  const [given, more] = node.params
  if (more || given?.type !== 'ObjectPattern') return refused(given ?? node)
  const taken = new Map<string, Node>()
  for (const { computed, key, value } of given.properties)
    if (!computed && value?.type === 'Identifier') taken.set(key.name, value)
  const [ctx, resolve] = [taken.get('ctx'), taken.get('resolve')]
  if (!ctx || !resolve || taken.size < given.properties.length) return refused(given)

  /** `resolve(ctx)`, and with `await` before it. */
  const calls = (of: Node | null | undefined): boolean => {
    const call = of?.type === 'AwaitExpression' ? of.argument : of
    const [first, second] = asNodes(call?.arguments)
    return (
      call?.type === 'CallExpression' &&
      named(call.callee, resolve.name) &&
      named(first, ctx.name) &&
      !second
    )
  }
  const passes = (of: Node): boolean => of.type === 'ReturnStatement' && calls(of.argument)
  const { body } = node
  const span = { start: body.start, end: body.end }
  const steps: Node[] = /^(BlockStatement|FunctionBody)$/.test(body.type)
    ? body.body
    : [{ type: 'ReturnStatement', argument: body, ...span }]

  const answered = (of: Node): Node | undefined => {
    if (of.type !== 'VariableDeclaration' || of.declarations.length !== 1) return undefined
    const { id, init }: { id: Node; init: Node | null } = of.declarations[0]
    return id.type === 'Identifier' && init?.type === 'AwaitExpression' && calls(init)
      ? id
      : undefined
  }
  const middle = steps.findIndex((step) => passes(step) || answered(step))
  const [call, rest] = [steps[middle], steps.slice(middle + 1)]
  if (!call) return refused(node)
  const response = answered(call)

  const says = (value: boolean, { start, end }: Node): Node =>
    keeps(ctx, PASSES, { type: 'Literal', value, raw: String(value), start, end })
  const early = (of: Node): Node | undefined => {
    // What a function in it returns ends that one.
    if (/Function/.test(of.type)) return of
    if (!passes(of)) return undefined
    const { start, end } = of
    const ends = { type: 'ReturnStatement', argument: null, start, end }
    if (!response) return ends
    return { type: 'BlockStatement', body: [says(true, of), ends], start, end }
  }
  const first = steps.slice(0, middle).map((step) => rewritten(step, early))
  // Whoever calls it elsewhere, or gives it away, waits for the rest of the app in a place that has no end here.
  for (const step of [...first, ...rest])
    if (some(step, (of) => named(of, resolve.name))) return refused(step)

  const half = (params: Node[], all: Node[]): Item => ({
    name,
    at,
    node: { ...node, params, body: { type: 'BlockStatement', body: all, ...span } },
  })
  if (!response) return { before: half([ctx], first), after: undefined }

  const { kept, again } = carried(ctx, first, rest)
  const place = { start: call.start, end: call.end }
  const test = local(ctx, PASSES, call)
  const out = { type: 'ReturnStatement', argument: response, ...place }
  const skips = { type: 'IfStatement', test, consequent: out, alternate: null, ...place }
  const hasEarly = first.some((step) => some(step, (of) => named(of, PASSES)))
  const property = (key: string, value: Node): Node => ({
    type: 'Property',
    computed: false,
    key: { ...value, name: key },
    value,
    start: value.start,
    end: value.end,
  })
  const pattern = {
    type: 'ObjectPattern',
    properties: [property('ctx', ctx), property('response', response)],
    start: given.start,
    end: given.end,
  }
  return {
    before: half([ctx], [...first, ...(hasEarly ? [says(false, call)] : []), ...kept]),
    after: half([pattern], [...(hasEarly ? [skips] : []), ...again, ...rest]),
  }
}
