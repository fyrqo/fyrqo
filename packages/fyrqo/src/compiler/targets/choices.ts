/** What code picks out of a table, `ways[by] ?? ways.name`, as a choice between all that it may be. */
import { type AnyNode, asNode, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { isSame, isStill } from './directions.ts'
import { made } from './made.ts'

export interface Choice<T> {
  readonly test: AnyNode
  readonly yes: Picked<T>
  readonly no: Picked<T>
}
export type Picked<T> = T | Choice<T>

/** Where code may pick something. */
export interface Source<T> {
  /** What an expression is that picks nothing: a function, or the name of one. */
  readonly one: (e: AnyNode) => T | undefined
  readonly table: (name: string) => ReadonlyMap<string, T> | undefined
  /** `const way = ways[by]`: what else has a name and leads to a table. */
  readonly picked: ReadonlyMap<string, AnyNode>
  /** What it is for a name that is not in the table. */
  readonly none: (table: ReadonlyMap<string, T>) => T
}

/** What `code` picks. `undefined`: nobody can tell. `otherwise`: what stands behind a `??` for it. */
export function pickedBy<T>(
  code: AnyNode | undefined,
  from: Source<T>,
  otherwise?: Picked<T>,
): Picked<T> | undefined {
  const e = code && unwrapTs(code)
  if (!e) return undefined
  const one = from.one(e)
  if (one !== undefined) return one
  if (e.type === 'Identifier') return pickedBy(from.picked.get(nameOf(e) ?? ''), from, otherwise)
  const [left, right, test] = [asNode(e.left), asNode(e.right), asNode(e.test)]
  if (e.type === 'LogicalExpression' && (e.operator === '??' || e.operator === '||')) {
    const last = pickedBy(right, from, otherwise)
    return last && pickedBy(left, from, last)
  }
  if (e.type === 'ConditionalExpression' && test && isStill(test, new Set())) {
    const yes = pickedBy(asNode(e.consequent), from, otherwise)
    const no = pickedBy(asNode(e.alternate), from, otherwise)
    return yes && no && { test, yes, no }
  }
  const table = e.type === 'MemberExpression' ? from.table(nameOf(e.object) ?? '') : undefined
  const by = asNode(e.property)
  if (!table || !by || e.optional === true) return undefined
  const last = otherwise ?? from.none(table)
  const fixed = e.computed ? (by.type === 'Literal' ? by.value : undefined) : nameOf(by)
  if (typeof fixed === 'string') return table.get(fixed) ?? last
  if (!isSame(by)) return undefined
  return [...table].reduceRight<Picked<T>>((no, [name, yes]) => {
    const is = made(by, { type: 'Literal', value: name, raw: JSON.stringify(name) })
    const asks = made(by, { type: 'BinaryExpression', operator: '===', left: by, right: is })
    return { test: asks, yes, no }
  }, last)
}
