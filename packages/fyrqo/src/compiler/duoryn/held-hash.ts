/**
 * A hash in a variable: `const hash = createHash('sha256')`, `hash.update(a)`, `hash.digest('hex')`. It is the same as
 * one call behind the other, `createHash('sha256').update(a).digest('hex')`, which has a form. What it gets is worked out
 * where it gets it.
 */
import { type AnyNode, asNode, asNodes, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { LOOPS, literal, namesIn } from '../rust/nodes.ts'
import { usesOf } from '../rust/uses.ts'
import { called, made, member, methodCall, NOWHERE } from '../targets/made.ts'

/** The calls of `update()` behind `node`, and what they begin with. */
function updates(node: AnyNode): { on: AnyNode; calls: AnyNode[] } {
  const calls: AnyNode[] = []
  let on = unwrapTs(node)
  for (let call = methodCall(on); call?.name === 'update'; call = methodCall(on)) {
    calls.unshift(on)
    on = unwrapTs(call.on)
  }
  return { on, calls }
}

/** `const hash = createHash('sha256')` */
function hashIn(statement: AnyNode): { name: string; init: AnyNode } | undefined {
  const [declarator, more] = asNodes(statement.declarations)
  const [id, init] = [asNode(declarator?.id), asNode(declarator?.init)]
  if (statement.type !== 'VariableDeclaration' || id?.type !== 'Identifier' || !init || more)
    return undefined
  const { on } = updates(init)
  const callee = on.type === 'CallExpression' ? asNode(on.callee) : undefined
  const maker = nameOf(callee?.type === 'MemberExpression' ? callee.property : callee)
  if (maker !== 'createHash' && maker !== 'createHmac') return undefined
  return { name: nameOf(id) ?? '', init }
}

/** The one place in `statement` that asks for the sum of `name`. */
function digestIn(statement: AnyNode, name: string): AnyNode | undefined {
  const [use, more] = usesOf(name, [statement]) ?? []
  const on = use?.at(-1)
  if (!use || !on || more) return undefined
  if (use.some(({ type }) => LOOPS.has(type) || type.includes('Function'))) return undefined
  const isAsked = use.some((node) => {
    const call = methodCall(node)
    return call?.name === 'digest' && updates(call.on).on === on
  })
  return isAsked ? on : undefined
}

/** The statements from the one that makes a hash to the one that asks for its sum. */
function oneHash(statements: readonly AnyNode[]): { steps: AnyNode[]; count: number } | undefined {
  const [first, ...others] = statements
  const hash = first && hashIn(first)
  if (!hash) return undefined
  const { name } = hash
  const steps: AnyNode[] = []
  /** What `node` is now, under a name of its own. */
  const kept = (node: AnyNode): AnyNode => {
    if (literal(unwrapTs(node))) return node
    const id = { type: 'Identifier', name: `__${name}_${steps.length}`, ...NOWHERE }
    const declarator = made(node, { type: 'VariableDeclarator', id, init: node })
    steps.push(
      made(node, { type: 'VariableDeclaration', kind: 'const', declarations: [declarator] }),
    )
    return id
  }
  const withKept = (call: AnyNode): AnyNode[] => asNodes(call.arguments).map(kept)
  const begun = updates(hash.init)
  let sum = called(begun.on, asNode(begun.on.callee) ?? begun.on, withKept(begun.on))
  const update = (calls: readonly AnyNode[]): void => {
    for (const call of calls) sum = called(call, member(call, sum, 'update'), withKept(call))
  }
  update(begun.calls)
  for (const [at, statement] of others.entries()) {
    if (!namesIn(statement).has(name)) {
      steps.push(statement)
      continue
    }
    const expression = statement.type === 'ExpressionStatement' && asNode(statement.expression)
    const { on, calls } = expression ? updates(expression) : { on: undefined, calls: [] }
    const isUpdate = nameOf(on) === name && on?.type === 'Identifier' && calls.length > 0
    if (isUpdate && usesOf(name, [statement])?.length === 1) {
      update(calls)
      continue
    }
    const digest = digestIn(statement, name)
    if (!digest || others.slice(at + 1).some((later) => namesIn(later).has(name))) return undefined
    Object.assign(digest, sum)
    return { steps: [...steps, statement], count: at + 1 }
  }
  return undefined
}

/** The statements of a block, in which each hash is made where its sum is asked for. */
export function hashed(statements: readonly AnyNode[]): AnyNode[] {
  let rest = statements
  const out: AnyNode[] = []
  while (rest.length) {
    const found = oneHash(rest)
    // Another hash may begin among the steps of this one, and end behind them.
    if (found) rest = [...found.steps, ...rest.slice(found.count + 1)]
    else {
      out.push(...rest.slice(0, 1))
      rest = rest.slice(1)
    }
  }
  return out
}
