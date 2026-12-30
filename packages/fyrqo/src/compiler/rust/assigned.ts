/**
 * An assignment whose value something takes: `return (seed = next(seed))`, `while ((row = read()) !== null)`, `i++` as
 * an argument. The value is worked out once and kept, then the variable gets it, then the expression goes on with it.
 *
 * JavaScript reads the parts of an expression from left to right, so in `a + (a = 1)` the first `a` is the old one. The
 * Rust build may borrow a variable while it works out such a sum, and what is borrowed can't change. So an assignment is
 * only portable here where nothing beside it in the expression reads the variable.
 */
import { type AnyNode, asNode, isNode, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { held, type Place, type Step, type Value } from '../targets/form.ts'
import type { Node, Scope } from './emit.ts'

/** The parts of a node that are code: the name in `a.name` and in `{ name: a }` is none. */
export const partsOf = (node: AnyNode): AnyNode[] =>
  Object.entries(node).flatMap(([key, child]) =>
    key === 'parent' || (/^(key|property)$/.test(key) && node.computed === false)
      ? []
      : [child].flat().filter(isNode),
  )

const reads = (node: AnyNode, name: string): boolean =>
  (node.type === 'Identifier' && node.name === name) ||
  partsOf(node).some((child) => reads(child, name))

/** Whether what is in a node of this type runs step by step. */
const isStep = (type: string): boolean =>
  /Function|(Statement|Declaration|Declarator|Clause|SwitchCase)$/.test(type)

/** Whether the parts of a node run one after the other, each with nothing of the others in its hands. */
const inTurn = ({ type, operator }: AnyNode): boolean =>
  type === 'LogicalExpression' ||
  type === 'ConditionalExpression' ||
  // `x = …` reads nothing of `x` while the right side runs.
  (type === 'AssignmentExpression' && operator === '=') ||
  isStep(type)

/**
 * Notes for each assignment and call in `statements` what else is worked out in the same expression. A block in an
 * expression has what is around that too, so what is noted stays. `around`: what else is worked out with all of it.
 */
export function besideIn(
  statements: readonly AnyNode[],
  found: Map<AnyNode, readonly AnyNode[]>,
  around: readonly AnyNode[] = [],
): void {
  const visit = (node: AnyNode, beside: readonly AnyNode[]): void => {
    if (isStep(node.type) || /^(Assignment|Update|Call)Expression$/.test(node.type))
      found.set(node, beside)
    const parts = partsOf(node)
    for (const part of parts)
      visit(part, inTurn(node) ? beside : [...beside, ...parts.filter((other) => other !== part)])
  }
  for (const statement of statements) if (!found.has(statement)) visit(statement, around)
}

/** What asks for the parts of an expression around a node. */
interface Around {
  readonly beside: ReadonlyMap<AnyNode, readonly AnyNode[]>
}

/** Whether nothing that is worked out together with `node` reads the variable `name`. */
export const isAlone = ({ beside }: Around, node: Node, name: string): boolean =>
  beside.get(node)?.every((other) => !reads(other, name)) ?? false

interface AssignEmitter extends Around {
  uid(prefix: string): string
  value(e: Node, scope: Scope): Value
  /** Where the target is, when it is a variable of the function. */
  changed(target: Node, scope: Scope): Place | undefined
}

/** The value of the assignment `e`, or nothing when it is not alone or its target is no variable of the function. */
export function assigned(em: AssignEmitter, e: Node, scope: Scope): Value | undefined {
  const update = e.type === 'UpdateExpression'
  const target = unwrapTs(asNode(update ? e.argument : e.left) ?? e)
  const place = em.changed(target, scope)
  if (!place || !isAlone(em, e, nameOf(target) ?? '')) return undefined
  const { start, end } = e
  const [label, name] = [em.uid('__set'), em.uid('__now')]
  const set = (value: Value, operator?: '++' | '-'): Step => ({
    op: 'set',
    place,
    operator,
    value,
    at: start,
  })
  const run = (...steps: Step[]): Value => ({
    op: 'body',
    label,
    steps: [...steps, { op: 'return', value: held(name), ending: { from: 'body', label } }],
  })
  if (update) {
    const count = set({ op: 'number', value: 1 }, e.operator === '++' ? '++' : '-')
    // `x++` gives what was there as a number, also for a text.
    const now: Value = { op: 'unary', operator: '+', value: em.value(target, scope), at: start }
    if (!e.prefix) return run({ op: 'keep', name, value: now }, count)
    return run(count, { op: 'keep', name, value: em.value(target, scope) })
  }
  const operator = String(e.operator).slice(0, -1)
  const says = target.start
  const store = (value: Value): Value => run({ op: 'keep', name, value, says }, set(held(name)))
  if (operator === '') return store(em.value(e.right, scope))
  if (operator === '&&' || operator === '||' || operator === '??') {
    // Only the way that gets there sets it.
    const [left, right] = [em.value(target, scope), store(em.value(e.right, scope))]
    return { op: 'logical', operator, left, right, name: em.uid('__l') }
  }
  const type = 'BinaryExpression'
  return store(em.value({ type, operator, left: target, right: e.right, start, end }, scope))
}
