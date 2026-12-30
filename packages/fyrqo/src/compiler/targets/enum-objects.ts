/**
 * `enum Level { Low, High = 'high' }` as the object that JavaScript makes of it, `const Level = { 0: 'Low', Low: 0,
 * High: 'high' }`. The syntax of a file is changed here once, and `checker.ts` gives the object the same fields.
 */

import { type AnyNode, asNode, asNodes, isNode, unwrapTs } from '../ast.ts'
import { nameOf } from '../routes.ts'
import { literal } from '../rust/nodes.ts'
import { nameByNumber } from './enums.ts'
import { made, named } from './made.ts'

type Member = readonly [name: string, value: string | number]

type Value = string | number | undefined

const ON_NUMBERS: Readonly<Record<string, (a: number, b: number) => number>> = {
  '|': (a, b) => a | b,
  '&': (a, b) => a & b,
  '^': (a, b) => a ^ b,
  '<<': (a, b) => a << b,
  '>>': (a, b) => a >> b,
  '+': (a, b) => a + b,
  '-': (a, b) => a - b,
  '*': (a, b) => a * b,
}

/** The value of `1 << 2` or `Read | Write`, where the members above are `known`. */
function numberIn(init: AnyNode, known: readonly Member[], self: string | undefined): Value {
  const node = unwrapTs(init)
  const value: unknown = literal(node)?.value
  if (typeof value === 'string' || typeof value === 'number') return value
  const ofItself =
    node.type === 'MemberExpression' && !node.computed && nameOf(node.object) === self
  const name = ofItself ? nameOf(node.property) : nameOf(node)
  if (name !== undefined) return known.find(([one]) => one === name)?.[1]
  const [left, right] = [asNode(node.left), asNode(node.right)]
  const way = node.type === 'BinaryExpression' ? String(node.operator) : ''
  if (!left || !right || !Object.hasOwn(ON_NUMBERS, way)) return undefined
  const [a, b] = [numberIn(left, known, self), numberIn(right, known, self)]
  return typeof a === 'number' && typeof b === 'number' ? ON_NUMBERS[way]?.(a, b) : undefined
}

/** The members with their values, unless code has to run for one. */
function membersOf(node: AnyNode): Member[] | undefined {
  const all: Member[] = []
  let next: number | undefined = 0
  for (const member of asNodes(asNode(node.body)?.members ?? node.members)) {
    const [id, init] = [asNode(member.id), asNode(member.initializer)]
    const name = id?.type === 'Identifier' ? nameOf(id) : id && literal(id)?.value
    const value: Value = init ? numberIn(init, all, nameOf(node.id)) : next
    if (typeof name !== 'string' || value === undefined) return undefined
    all.push([name, value])
    next = typeof value === 'number' ? value + 1 : undefined
  }
  return all
}

function asConstant(node: AnyNode): AnyNode | undefined {
  const id = asNode(node.id)
  const members = node.type === 'TSEnumDeclaration' && !node.declare ? membersOf(node) : undefined
  const names = members && nameByNumber(members)
  if (!id || !members || !names) return undefined
  const property = (name: string, value: string | number): AnyNode =>
    made(node, {
      type: 'Property',
      kind: 'init',
      key: named(node, name),
      value: made(node, { type: 'Literal', value }),
      computed: false,
    })
  const properties = [...names, ...members].map(([name, value]) => property(name, value))
  const init = made(node, { type: 'ObjectExpression', properties })
  const declarator = made(node, { type: 'VariableDeclarator', id, init })
  return made(node, { type: 'VariableDeclaration', kind: 'const', declarations: [declarator] })
}

/** Changes the enums at the top of a file. */
export function respellEnums(program: { readonly body?: unknown }): void {
  if (!Array.isArray(program.body)) return
  const body = asNodes(program.body).map((node) => {
    const declared = asNode(node.declaration)
    const inside = declared && isNode(declared) ? asConstant(declared) : undefined
    return inside ? { ...node, declaration: inside } : (asConstant(node) ?? node)
  })
  program.body.splice(0, program.body.length, ...body)
}
