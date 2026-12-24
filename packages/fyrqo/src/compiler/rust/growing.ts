/**
 * Text that a loop adds to: `let csv = 'id\n'; for (const row of rows) csv += line(row)`. A `fyrqo::Value` has its text
 * whole, so each line would copy all of those before it. The Rust build keeps such a variable as a `fyrqo::js::Text`,
 * which grows in place, as in a JavaScript engine.
 */
import { type AnyNode, isNode, unwrapTs } from '../ast.ts'

/** Code that runs at another time than what is around it, or keeps what it uses. */
const APART = /Function|^JSX/

const mentions = (node: unknown, name: string): boolean => {
  if (Array.isArray(node)) return node.some((n) => mentions(n, name))
  if (!isNode(node)) return false
  if (node.type === 'Identifier' && node.name === name) return true
  return Object.entries(node).some(([key, child]) => key !== 'parent' && mentions(child, name))
}

/** What gets a new value or a new name in `node` itself, or is gone through by it. */
const taken = (node: AnyNode): unknown => {
  switch (node.type) {
    case 'AssignmentExpression':
      return node.left
    case 'UpdateExpression':
      return node.argument
    case 'VariableDeclarator':
      return node.id
    case 'CatchClause':
      return node.param
    case 'ForOfStatement':
      return node.right
    default:
      return undefined
  }
}

/** Whether `code` changes the text `name` with statements `name += …` alone, one of them in a loop. */
function growsInLoop(name: string, code: readonly unknown[]): boolean {
  let grows = false
  const fits = (node: unknown, inLoop: boolean): boolean => {
    if (Array.isArray(node)) return node.every((n) => fits(n, inLoop))
    if (!isNode(node)) return true
    if (APART.test(node.type)) return !mentions(node, name)
    const e = node.type === 'ExpressionStatement' ? node.expression : undefined
    if (isNode(e) && e.type === 'AssignmentExpression' && e.operator === '+=') {
      const target = isNode(e.left) ? unwrapTs(e.left) : undefined
      if (target?.type === 'Identifier' && target.name === name) {
        grows ||= inLoop
        return fits(e.right, inLoop)
      }
    }
    if (mentions(taken(node), name)) return false
    // The only loop that portable code has.
    const inside = inLoop || node.type === 'ForOfStatement'
    return Object.entries(node).every(([key, child]) => key === 'parent' || fits(child, inside))
  }
  return code.every((n) => fits(n, false)) && grows
}

/** The declarators of the block `statements` whose variable only grows, in a loop, if it is text. */
export function growing(statements: readonly AnyNode[]): AnyNode[] {
  return statements.flatMap((s, i) => {
    if (s.type !== 'VariableDeclaration' || s.kind === 'const') return []
    const declarators = Array.isArray(s.declarations) ? s.declarations.filter(isNode) : []
    return declarators.filter((d, at) => {
      const name = isNode(d.id) && d.id.type === 'Identifier' ? d.id.name : undefined
      const after = [...declarators.slice(at + 1), ...statements.slice(i + 1)]
      return typeof name === 'string' && isNode(d.init) && growsInLoop(name, after)
    })
  })
}
