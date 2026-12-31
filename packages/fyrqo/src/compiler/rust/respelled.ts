/** Other ways to write statements of an app before they become Rust, as its files are read as they are. */
import { type AnyNode, asNode, asNodes, isNode } from '../ast.ts'
import { type Comparisons, comparedInPlace, comparesByName } from '../targets/comparisons.ts'
import { decidedInPlace, decides } from '../targets/decided.ts'
import { sortedInPlace } from '../targets/directions.ts'
import { entered, isEntered } from '../targets/entering.ts'
import { gathered, gatheredList } from '../targets/gathered.ts'
import { made, methodCall } from '../targets/made.ts'
import { regrouped } from '../targets/regroup.ts'
import { keysOver, swapped, takenOut } from '../targets/ways.ts'

/** Whether a statement in `code` is one that `respelled` writes another way. */
function isOther(code: unknown): boolean {
  if (Array.isArray(code)) return code.some(isOther)
  if (!isNode(code)) return false
  if (code.type === 'ForInStatement' || swapped(code) || sortedInPlace(code)) return true
  if (gathered(code) || gatheredList(code)) return true
  if (code.type === 'VariableDeclaration') {
    const init = asNode(asNodes(code.declarations)[0]?.init)
    // `const rows = by.get(kind) ?? []`
    const call = methodCall(asNode(init?.left) ?? init)
    if (call && /^(get|pop|push|shift|splice|unshift)$/.test(call.name)) return true
  }
  return Object.entries(code).some(([key, part]) => key !== 'parent' && isOther(part))
}

function rewrite(code: unknown): void {
  if (Array.isArray(code)) {
    for (const one of code) rewrite(one)
    if (code.some((one) => isNode(one) && one.type === 'VariableDeclaration') && code.every(isNode))
      code.splice(
        0,
        code.length,
        ...regrouped(
          code.flatMap((one) => gathered(one) ?? takenOut(one)),
          false,
        ),
      )
    return
  }
  if (!isNode(code)) return
  for (const [key, part] of Object.entries(code)) if (key !== 'parent') rewrite(part)
  if (code.type === 'ForInStatement') {
    // Without a type, what is gone through may be missing: then there is nothing to go through.
    const over = asNode(code.right)
    const none = over && made(over, { type: 'ObjectExpression', properties: [] })
    if (over)
      code.right = made(over, {
        type: 'LogicalExpression',
        operator: '??',
        left: over,
        right: none,
      })
    keysOver(code)
  }
  const list = gatheredList(code)
  if (list) {
    for (const key of Object.keys(list.at)) Reflect.deleteProperty(list.at, key)
    Object.assign(list.at, list.other)
  }
  const other = swapped(code) ?? sortedInPlace(code)
  if (!other) return
  for (const key of Object.keys(code)) Reflect.deleteProperty(code, key)
  Object.assign(code, other)
}

/** The statements with other ways to write some of them, for a target whose files are read as they are. */
export function respelled(
  statements: AnyNode[],
  comparisons?: (at: AnyNode) => Comparisons | undefined,
): AnyNode[] {
  const enters = isEntered(statements, 'rust')
  const known = statements[0] && comparisons?.(statements[0])
  const compares = known && comparesByName(statements, known) ? known : undefined
  const chooses = decides(statements)
  if (!enters && !compares && !chooses && !isOther(statements)) return statements
  const own = structuredClone(statements)
  if (compares) comparedInPlace(own, compares, false)
  // Calls out of a table are choices as well.
  if (chooses || compares) decidedInPlace(own)
  // What `delete()` gives has a form here.
  if (enters) entered(own, 'rust')
  rewrite(own)
  return own
}

/**
 * `e`, the whole body of a function or a constant, with the functions in place that it takes out of a table or a list. It
 * becomes a block when it needs functions of its own.
 */
export function placed(
  e: AnyNode,
  comparisons?: (at: AnyNode) => Comparisons | undefined,
): AnyNode {
  const known = comparisons?.(e)
  const compares = known && comparesByName(e, known) ? known : undefined
  if (!compares && !decides(e)) return e
  const tree = [made(e, { type: 'ReturnStatement', argument: structuredClone(e) })]
  if (compares) comparedInPlace(tree, compares, false)
  decidedInPlace(tree)
  rewrite(tree)
  const [first, more] = tree
  const alone = !more && asNode(first?.argument)
  if (alone) return alone
  return made(e, { type: 'BlockStatement', body: tree })
}
