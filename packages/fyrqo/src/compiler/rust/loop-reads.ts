/**
 * What a loop reads again and again of a value that it does not change: `for (let i = 0; i < up; i++) sum += xs[i]`. The
 * Rust build finds out once, before the loop, whether `xs` is a list or a text (`fyrqo::js::Items`) and which number
 * `up` is. A read of an item then makes no copy, and one of a letter does not begin at the start of the text, which Rust
 * holds as UTF-8 while JavaScript counts in units of UTF-16.
 */
import { type AnyNode, asNode, unwrapTs } from '../ast.ts'
import { nameOf, patternNames, visit } from '../routes.ts'
import type { Place } from '../targets/form.ts'
import type { Binding, Node, Scope } from './emit.ts'
import { changedAt } from './later.ts'
import { isLocalized, keptOf, reading } from './names.ts'
import { namesIn } from './nodes.ts'

/** `items`: read by position or for its length. `number`: calculated with. */
export type Kept = 'items' | 'number'

/** Operators that take any value for a number, or compare it with one. */
const COUNTS = /^([-*/%]=?|[<>]=?)$/

/** Code that may run after the loop, or keeps what it uses: what it reads is its own. */
const isApart = (node: AnyNode): boolean => {
  if (node.type.startsWith('JSX')) return true
  const callee = node.type === 'CallExpression' ? asNode(node.callee) : undefined
  return !!callee && (nameOf(callee) ?? nameOf(callee.property)) === 'defer'
}

/** The names that `loop` reads in one of these ways, and that hold the same value as long as it runs. */
export function keptIn(
  loop: Node,
  scope: Scope,
): { name: string; as: Kept; of: Binding & { kind: 'value' } }[] {
  const read = { items: new Set<string>(), number: new Set<string>() }
  const changed = new Set<string>()
  /** A function of this one that the loop calls may change what it does not name. */
  let calls = false
  const note = (as: Kept, node: unknown): void => {
    const of = asNode(node)
    const name = of && nameOf(unwrapTs(of))
    if (name) read[as].add(name)
  }
  visit(loop, (node) => {
    if (isApart(node)) for (const name of namesIn(node)) changed.add(name)
    if (node.type === 'MemberExpression' && isItem(node)) note('items', node.object)
    if (/^(Binary|Assignment)Expression$/.test(node.type) && COUNTS.test(String(node.operator)))
      for (const side of [node.left, node.right]) note('number', side)
    for (const name of changedAt(node)) changed.add(name)
    if (node.type === 'CallExpression')
      calls ||= scope.get(nameOf(node.callee) ?? '')?.kind === 'closure'
    const target = asNode(node.type === 'UpdateExpression' ? node.argument : node.left)
    if (target && /^(Assignment|Update|For)/.test(node.type))
      for (const n of patternNames(unwrapTs(target), [])) changed.add(n)
    return undefined
  })
  return (['items', 'number'] as const).flatMap((as) =>
    [...read[as]].flatMap((name) => {
      const of = scope.get(name)
      if (of?.kind !== 'value' || (of.at.is !== 'variable' && of.at.is !== 'constant')) return []
      if (of.grows && calls) return []
      if (isLocalized(of.at) || (of.known && !WORTH[as].has(of.known))) return []
      return changed.has(name) || keptOf(as, name, scope) ? [] : [{ name, as, of }]
    }),
  )
}

/** What is known of a value that is worth it. Of most nothing is. */
const WORTH: Readonly<Record<Kept, ReadonlySet<string>>> = {
  items: new Set(['some', 'text', 'list']),
  number: new Set(['some', 'number']),
}

/** Whether `xs[i]` or `xs.length` is read. */
function isItem({ computed, property }: Node): boolean {
  if (computed !== true) return nameOf(property) === 'length'
  return asNode(property)?.type !== 'Literal'
}

/** The Rust that finds it out, for the variable `name`. */
export function keeping(as: Kept, name: string, at: Place): string {
  if (as === 'number') return `let ${name}: f64 = ${reading(at)}.to_number();`
  // What a constant gives is there for one statement only.
  const own = `${name}_own`
  return at.is === 'constant'
    ? `let ${own} = ${reading(at)}.clone(); let ${name} = fyrqo::js::Items::of(&${own});`
    : `let ${name} = fyrqo::js::Items::of(&${reading(at)});`
}
