/**
 * Choices whose value nobody takes: `open ? add(row) : skip(row)`, `row.open && out.push(row)`. Each is the `if` that it
 * stands for, also as the body of `rows.forEach((row) => row.open && out.push(row))`.
 */
import { type AnyNode, asNode, unwrapTs } from '../ast.ts'
import { FUNCTIONS } from '../rust/answers.ts'
import { made, methodCall } from './made.ts'
import { each } from './walk.ts'

/** Whether the expression only stands there: `null` in `open ? add(row) : null`. */
const isIdle = (e: AnyNode): boolean => e.type === 'Literal' || e.type === 'Identifier'

const block = (at: AnyNode, body: readonly AnyNode[]): AnyNode =>
  made(at, { type: 'BlockStatement', body })

/** What `code` does as statements. */
function done(code: AnyNode): AnyNode[] {
  const e = unwrapTs(code)
  if (isIdle(e)) return []
  return [decided(e) ?? made(e, { type: 'ExpressionStatement', expression: e })]
}

/** The `if` for a choice between things to do. */
function decided(code: AnyNode | undefined): AnyNode | undefined {
  const e = code && unwrapTs(code)
  const [test, yes, no] = [asNode(e?.test), asNode(e?.consequent), asNode(e?.alternate)]
  if (e?.type === 'ConditionalExpression' && test && yes && no) {
    const other = done(no)
    const alternate = other.length ? block(no, other) : undefined
    return made(e, { type: 'IfStatement', test, consequent: block(yes, done(yes)), alternate })
  }
  const [left, right] = [asNode(e?.left), asNode(e?.right)]
  if (e?.type !== 'LogicalExpression' || !left || !right) return undefined
  const none = made(left, { type: 'Literal', value: null, raw: 'null' })
  const when =
    e.operator === '&&'
      ? left
      : e.operator === '||'
        ? made(left, { type: 'UnaryExpression', operator: '!', prefix: true, argument: left })
        : made(left, { type: 'BinaryExpression', operator: '==', left, right: none })
  return made(e, { type: 'IfStatement', test: when, consequent: block(right, done(right)) })
}

/** The statement for `node`, or the callback that has one. */
function other(node: AnyNode): AnyNode | undefined {
  if (node.type === 'ExpressionStatement') return decided(asNode(node.expression))
  const call = methodCall(node)
  const callback = call?.name === 'forEach' ? call.args[0] : undefined
  const body = callback && FUNCTIONS.has(callback.type) ? asNode(callback.body) : undefined
  const own = decided(body)
  return callback && body && own
    ? { ...node, arguments: [{ ...callback, body: block(body, [own]), expression: false }] }
    : undefined
}

/** Whether `code` has a choice that `decidedInPlace` writes another way. */
export function decides(code: unknown): boolean {
  let found = false
  each(code, (one) => {
    if (!found && other(one)) found = true
  })
  return found
}

export function decidedInPlace(code: unknown): void {
  each(code, (one) => {
    const own = other(one)
    if (!own) return
    for (const key of Object.keys(one)) Reflect.deleteProperty(one, key)
    Object.assign(one, own)
  })
}
