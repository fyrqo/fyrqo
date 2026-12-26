/**
 * Texts that a loop reads letter by letter: `for (let i = 0; i < text.length; i++) if (text[i] === ',') n++`. JavaScript
 * counts a text in units of UTF-16, and Rust holds it as UTF-8: each read would go through the whole text. The Rust build
 * keeps what it finds out the first time in a `fyrqo::js::Letters` beside the loop, as long as the text stays the same.
 */
import { asNode, unwrapTs } from '../ast.ts'
import { nameOf, patternNames, visit } from '../routes.ts'
import type { Binding, Node, Scope } from './emit.ts'
import { lettersOf } from './names.ts'

/** The names that `loop` reads the length or an item of, which may be texts and never change in it. */
export function lettersIn(loop: Node, scope: Scope): { name: string; of: Binding }[] {
  const read = new Set<string>()
  const changed = new Set<string>()
  visit(loop, (node) => {
    const of = asNode(node.object)
    const name = of && nameOf(unwrapTs(of))
    if (name && node.type === 'MemberExpression' && isLetter(node)) read.add(name)
    const target = asNode(node.type === 'UpdateExpression' ? node.argument : node.left)
    if (target && /^(Assignment|Update|For)/.test(node.type))
      for (const n of patternNames(unwrapTs(target), [])) changed.add(n)
    return undefined
  })
  return [...read].flatMap((name) => {
    const of = scope.get(name)
    if (of?.kind !== 'value' || (of.at.is !== 'variable' && of.at.is !== 'constant')) return []
    if (of.known && of.known !== 'some' && of.known !== 'text') return []
    return changed.has(name) || lettersOf(name, scope) ? [] : [{ name, of }]
  })
}

/** Whether `text[i]` or `text.length` is read. */
function isLetter({ computed, property }: Node): boolean {
  if (computed !== true) return nameOf(property) === 'length'
  return asNode(property)?.type !== 'Literal'
}
